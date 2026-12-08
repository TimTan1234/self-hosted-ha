"""GET /api/devices/{alias}/entities: other HA entities on the same HA device as a hub device (registry
``device_id``; disabled / hidden / stateless entities left out; Feyree devices answer empty without HA calls).
REST through httpx ASGITransport against the fake HA. Every await has a timeout."""

from __future__ import annotations

import asyncio
from pathlib import Path

import httpx
import pytest
import pytest_asyncio

from app.main import create_app
from fake_ha import FakeHA, _device
from support import PHONE_TOKEN, make_settings, write_config
from test_device_room import running
from test_discovery import registry_entity

TIMEOUT = 3.0
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}
ENT_LIST = "config/entity_registry/list"
DEV_LIST = "config/device_registry/list"
STATES = "get_states"
HUB = "living_room.hub"
HUB_ENT = "light.hub_main"
HUB_DEVICE = "dev_hub"
FEYREE = "garage.charger"

ENT_YAML = """\
rooms:
  - id: living_room
    name: Living room
    order: 1
devices:
  living_room.hub:
    entity: light.hub_main
    name: Hub light
    room: living_room
    type: light
  living_room.hub_plug:
    entity: switch.hub_plug
    name: Hub plug
    room: living_room
    type: switch
  garage.charger:
    entity: ev_charger.feyree
    name: Charger
    type: ev_charger
    source: feyree
"""


@pytest.fixture
def ent_config(tmp_path: Path) -> Path:
    cfg = write_config(tmp_path)
    (cfg / "devices.yaml").write_text(ENT_YAML, encoding="utf-8")
    return cfg


@pytest_asyncio.fixture(loop_scope="function")
async def api(fake_ha: FakeHA, ent_config: Path):
    """App running; one HA device ``dev_hub`` whose own entity is ``light.hub_main`` (with state)."""
    fake_ha.registry[DEV_LIST].append(_device(HUB_DEVICE, "living_room", "Hub"))
    fake_ha.registry[ENT_LIST].append(registry_entity(HUB_ENT, device_id=HUB_DEVICE))
    await asyncio.wait_for(fake_ha.set_state(HUB_ENT, "on", {"friendly_name": "Hub light"}), TIMEOUT)
    app = create_app(make_settings(ent_config, fake_ha.http_url))
    async with running(app) as env:
        yield env


async def sibling(fake: FakeHA, entity_id: str, state: str | None = "off", attrs: dict | None = None, *,
                  device_id: str | None = HUB_DEVICE, **fields) -> None:
    """Registry row on ``device_id`` (fields override the defaults); a state only when ``state`` is not None."""
    row = registry_entity(entity_id, device_id=device_id)
    row.update(fields)
    fake.registry[ENT_LIST].append(row)
    if state is not None:
        await asyncio.wait_for(fake.set_state(entity_id, state, attrs or {}), TIMEOUT)


def own_row(fake: FakeHA) -> dict:
    return next(r for r in fake.registry[ENT_LIST] if r["entity_id"] == HUB_ENT)


async def get_entities(api, alias: str) -> httpx.Response:
    return await asyncio.wait_for(api.http.get(f"/api/devices/{alias}/entities", headers=AUTH), TIMEOUT)


async def entity_ids(api, alias: str = HUB) -> set[str]:
    r = await get_entities(api, alias)
    assert r.status_code == 200, r.text
    return {e["entity_id"] for e in r.json()["entities"]}


async def test_unknown_alias_is_404(api):
    r = await get_entities(api, "living_room.nope")
    assert r.status_code == 404, r.text


async def test_feyree_device_answers_empty_without_ha_calls(api, fake_ha: FakeHA):
    await entity_ids(api, HUB)  # sanity: an HA device does call HA, so the recorder below is meaningful
    assert fake_ha.received_messages(ENT_LIST)
    fake_ha.clear_received()
    r = await get_entities(api, FEYREE)
    assert r.status_code == 200, r.text
    assert r.json() == {"alias": FEYREE, "device_id": None, "entities": []}
    assert fake_ha.received_messages(ENT_LIST) == []
    assert fake_ha.received_messages(STATES) == []


@pytest.mark.parametrize("command", [ENT_LIST, STATES])
async def test_ha_error_is_502(api, fake_ha: FakeHA, command: str):
    fake_ha.fail_command(command)
    r = await get_entities(api, HUB)
    assert r.status_code == 502, r.text


@pytest.mark.parametrize("how", ["no_row", "no_device_id"])
async def test_own_entity_without_device_gives_null_and_empty(api, fake_ha: FakeHA, how: str):
    if how == "no_row":
        fake_ha.registry[ENT_LIST].remove(own_row(fake_ha))
    else:
        own_row(fake_ha)["device_id"] = None
    await sibling(fake_ha, "sensor.hub_power", "12")  # on the hub device id: still not listed
    r = await get_entities(api, HUB)
    assert r.status_code == 200, r.text
    assert r.json() == {"alias": HUB, "device_id": None, "entities": []}


async def test_siblings_are_same_device_only_and_response_shape(api, fake_ha: FakeHA):
    await sibling(fake_ha, "sensor.hub_power", "12")
    await sibling(fake_ha, "switch.hub_plug", "on")
    await sibling(fake_ha, "sensor.elsewhere", "3", device_id="dev_other")
    await sibling(fake_ha, "sensor.loose", "4", device_id=None)
    r = await get_entities(api, HUB)
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body) == {"alias", "device_id", "entities"}
    assert body["alias"] == HUB and body["device_id"] == HUB_DEVICE
    assert {e["entity_id"] for e in body["entities"]} == {"sensor.hub_power", "switch.hub_plug"}


async def test_any_domain_and_diagnostic_config_categories_included(api, fake_ha: FakeHA):
    await sibling(fake_ha, "automation.hub_rule", "on")
    await sibling(fake_ha, "sensor.hub_battery", "90", entity_category="diagnostic")
    await sibling(fake_ha, "switch.hub_config", "off", entity_category="config")
    await sibling(fake_ha, "update.hub_firmware", "off")
    r = await get_entities(api, HUB)
    assert r.status_code == 200, r.text
    got = {e["entity_id"]: e["entity_category"] for e in r.json()["entities"]}
    assert got == {
        "automation.hub_rule": None,
        "sensor.hub_battery": "diagnostic",
        "switch.hub_config": "config",
        "update.hub_firmware": None,
    }


async def test_own_disabled_hidden_and_stateless_entities_excluded(api, fake_ha: FakeHA):
    await sibling(fake_ha, "light.hub_disabled", "on", disabled_by="user")
    await sibling(fake_ha, "light.hub_hidden", "on", hidden_by="user")
    await sibling(fake_ha, "light.hub_stateless", None)
    await sibling(fake_ha, "light.hub_ok", "on")
    assert await entity_ids(api, HUB) == {"light.hub_ok"}


@pytest.mark.parametrize("name, friendly, original, expected", [
    ("Reg name", "Friendly", "Orig", "Reg name"),
    (None, "Friendly", "Orig", "Friendly"),
    (None, None, "Orig", "Orig"),
    (None, None, None, "sensor.hub_bare"),
])
async def test_name_precedence(api, fake_ha: FakeHA, name, friendly, original, expected):
    attrs = {"friendly_name": friendly} if friendly else {}
    await sibling(fake_ha, "sensor.hub_bare", "1", attrs, name=name, original_name=original)
    r = await get_entities(api, HUB)
    assert r.status_code == 200, r.text
    (entry,) = [e for e in r.json()["entities"] if e["entity_id"] == "sensor.hub_bare"]
    assert entry["name"] == expected


async def test_entry_fields(api, fake_ha: FakeHA):
    await sibling(fake_ha, "sensor.hub_power", "12.5",
                  {"friendly_name": "Hub power", "unit_of_measurement": "W", "device_class": "power"},
                  name="Power meter")
    r = await get_entities(api, HUB)
    assert r.status_code == 200, r.text
    (entry,) = r.json()["entities"]
    assert entry == {
        "entity_id": "sensor.hub_power",
        "domain": "sensor",
        "name": "Power meter",
        "state": "12.5",
        "unit": "W",
        "device_class": "power",
        "entity_category": None,
        "last_changed": fake_ha.state_of("sensor.hub_power")["last_changed"],
        "alias": None,
    }


@pytest.mark.parametrize("attr_dc, reg_dc, orig_dc, expected", [
    ("power", "energy", None, "power"),
    (None, "humidity", "temperature", "humidity"),
    (None, None, "temperature", "temperature"),
    (None, None, None, None),
])
async def test_device_class_precedence(api, fake_ha: FakeHA, attr_dc, reg_dc, orig_dc, expected):
    attrs = {"device_class": attr_dc} if attr_dc else {}
    await sibling(fake_ha, "sensor.hub_dc", "1", attrs, device_class=reg_dc, original_device_class=orig_dc)
    r = await get_entities(api, HUB)
    assert r.status_code == 200, r.text
    (entry,) = r.json()["entities"]
    assert entry["unit"] is None
    assert entry["device_class"] == expected


async def test_alias_mapping(api, fake_ha: FakeHA):
    await sibling(fake_ha, "switch.hub_plug", "on")
    await sibling(fake_ha, "sensor.hub_power", "12")
    by_id = {e["entity_id"]: e["alias"] for e in (await get_entities(api, HUB)).json()["entities"]}
    assert by_id == {"switch.hub_plug": "living_room.hub_plug", "sensor.hub_power": None}


async def test_sort_null_category_first_then_name_then_entity_id(api, fake_ha: FakeHA):
    await sibling(fake_ha, "switch.c_name", "on", name="Zulu")
    await sibling(fake_ha, "light.b_same", "on", name="Same")
    await sibling(fake_ha, "light.a_same", "on", name="Same")
    await sibling(fake_ha, "update.e_cfg", "off", name="Beta", entity_category="config")
    await sibling(fake_ha, "sensor.d_diag", "1", name="Aardvark", entity_category="diagnostic")
    r = await get_entities(api, HUB)
    assert r.status_code == 200, r.text
    assert [e["entity_id"] for e in r.json()["entities"]] == [
        "light.a_same", "light.b_same", "switch.c_name", "sensor.d_diag", "update.e_cfg",
    ]


async def test_malformed_registry_rows_are_skipped(api, fake_ha: FakeHA):
    fake_ha.registry[ENT_LIST].extend(["junk", None, {"device_id": HUB_DEVICE}, {"entity_id": 42, "device_id": HUB_DEVICE}])
    await sibling(fake_ha, "sensor.hub_ok", "1")
    r = await get_entities(api, HUB)
    assert r.status_code == 200, r.text
    assert [e["entity_id"] for e in r.json()["entities"]] == ["sensor.hub_ok"]


async def test_non_string_registry_name_is_coerced_not_500(api, fake_ha: FakeHA):
    await sibling(fake_ha, "sensor.hub_bad_name", "1", name=5)  # malformed name: shown as its str form
    await sibling(fake_ha, "sensor.hub_ok", "1", name="Good")
    r = await get_entities(api, HUB)
    assert r.status_code == 200, r.text
    entries = {e["entity_id"]: e for e in r.json()["entities"]}
    assert entries["sensor.hub_bad_name"]["name"] == "5"
    assert entries["sensor.hub_ok"]["name"] == "Good"


async def test_entity_id_without_dot_or_non_string_is_skipped(api, fake_ha: FakeHA):
    fake_ha.registry[ENT_LIST].append({"entity_id": 42, "device_id": HUB_DEVICE, "name": None})
    fake_ha.registry[ENT_LIST].append({"entity_id": "nodot", "device_id": HUB_DEVICE, "name": None})
    await asyncio.wait_for(fake_ha.set_state("nodot", "1"), TIMEOUT)  # stateful, but not an entity id
    await sibling(fake_ha, "sensor.hub_ok", "1")
    r = await get_entities(api, HUB)
    assert r.status_code == 200, r.text
    assert [e["entity_id"] for e in r.json()["entities"]] == ["sensor.hub_ok"]
