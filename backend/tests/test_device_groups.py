"""Device grouping (README "Device grouping"): every device state carries ``parent`` (alias of the group's main, or
null). Groups = hub devices (source ha) sharing one registry ``device_id``, size >= 2. Main = stored override if still
in the group, else lowest rank (climate/fan/cover/media_player/camera/light=0, indicator light=99, occupancy-like
binary_sensor=1, switch=2, pm25/temperature/humidity/co2/illuminance sensor=3, other=4; ties by entity_id).
Only members whose rank is strictly worse than the main's get parent = main; same-rank and better-rank members stay
null. Override is stored per HA device as the entity_id. Reuses the discovery harness from test_discovery.py and the
REST harness from test_device_room.py. Every await has a timeout."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest_asyncio
from websockets.asyncio.client import connect

from app.main import create_app
from fake_ha import FakeHA, _device
from support import make_settings
from test_device_room import running
from test_discovery import ENTITY_LIST, DEVICE_LIST, TIMEOUT, Hub, add, hub, mint, recv_until, registry_entity, req, write_devices

GROUP_YAML = """\
rooms:
  - id: living_room
    name: Living room
    order: 1
devices:
  living_room.purifier:
    entity: fan.purifier
    name: Purifier
    room: living_room
    type: fan
  living_room.solo:
    entity: light.solo
    name: Solo
    room: living_room
    type: light
  living_room.gang_a:
    entity: light.gang_a
    name: Gang A
    room: living_room
    type: light
  living_room.gang_b:
    entity: light.gang_b
    name: Gang B
    room: living_room
    type: light
  living_room.gang_c:
    entity: light.gang_c
    name: Gang C
    room: living_room
    type: light
  living_room.fs_fan:
    entity: fan.fs_fan
    name: Fan
    room: living_room
    type: fan
  living_room.fs_switch:
    entity: switch.fs_switch
    name: Switch
    room: living_room
    type: switch
"""
PURIFIER = "living_room.purifier"
SOLO = "living_room.solo"
GANG_A, GANG_B, GANG_C = "living_room.gang_a", "living_room.gang_b", "living_room.gang_c"
FS_FAN, FS_SWITCH = "living_room.fs_fan", "living_room.fs_switch"


async def ent(fake: FakeHA, entity_id: str, state: str, attrs: dict[str, Any] | None = None, *,
              device: str | None, **fields: Any) -> None:
    row = registry_entity(entity_id, device_id=device)
    row.update(fields)
    fake.registry[ENTITY_LIST].append(row)
    await asyncio.wait_for(fake.set_state(entity_id, state, attrs or {}), TIMEOUT)


@pytest_asyncio.fixture(loop_scope="function")
async def grp_fake(fake_ha: FakeHA) -> FakeHA:
    """Purifier, presence, solo, a 3-light gang with a power sensor, a fan+switch device with two sensors (pm25 and
    plain), and sensor pairs that only differ in where the device_class comes from. Sensors become aliases by add."""
    fake = fake_ha
    fake.registry[DEVICE_LIST] += [
        _device("dev_purifier", "living_room", "Purifier"),
        _device("dev_presence", "living_room", "Presence"),
        _device("dev_solo", "living_room", "Solo"),
        _device("dev_gang", "living_room", "Gang"),
        _device("dev_fs", "living_room", "Fan switch"),
        _device("dev_attr", "living_room", "Attr"),
        _device("dev_orig", "living_room", "Orig"),
        _device("dev_regorig", "living_room", "Regorig"),
    ]
    await ent(fake, "fan.purifier", "on", device="dev_purifier")
    await ent(fake, "sensor.purifier_pm25", "12", {"device_class": "pm25"}, device="dev_purifier")
    await ent(fake, "sensor.purifier_temperature", "21", {"device_class": "temperature"}, device="dev_purifier")
    await ent(fake, "sensor.purifier_humidity", "40", {"device_class": "humidity"}, device="dev_purifier")
    await ent(fake, "light.presence_indicator", "on", device="dev_presence")
    # device_class only in the registry: exercises the original_device_class fallback
    await ent(fake, "binary_sensor.presence_occupancy", "on", device="dev_presence", original_device_class="occupancy")
    await ent(fake, "sensor.presence_duration", "5", {"device_class": "duration"}, device="dev_presence")
    await ent(fake, "sensor.presence_extra", "1", device="dev_presence")
    await ent(fake, "light.solo", "on", device="dev_solo")
    await ent(fake, "light.gang_a", "on", device="dev_gang")
    await ent(fake, "light.gang_b", "on", device="dev_gang")
    await ent(fake, "light.gang_c", "on", device="dev_gang")
    await ent(fake, "sensor.gang_power", "5", {"device_class": "power"}, device="dev_gang")
    await ent(fake, "fan.fs_fan", "on", device="dev_fs")
    await ent(fake, "switch.fs_switch", "off", device="dev_fs")
    await ent(fake, "sensor.fs_pm25", "9", {"device_class": "pm25"}, device="dev_fs")
    await ent(fake, "sensor.fs_plain", "1", device="dev_fs")
    # rank 4 by state attribute (power beats registry temperature) vs rank 3 by registry device_class
    await ent(fake, "sensor.a_attr", "1", {"device_class": "power"}, device="dev_attr", device_class="temperature")
    await ent(fake, "sensor.b_reg", "1", device="dev_attr", device_class="temperature")
    # rank 4 (no class) vs rank 3 by original_device_class only
    await ent(fake, "sensor.a_plain", "1", device="dev_orig")
    await ent(fake, "sensor.z_orig", "1", device="dev_orig", original_device_class="temperature")
    # registry device_class power (rank 4) beats original_device_class temperature (rank 3)
    await ent(fake, "sensor.a_pow", "1", device="dev_regorig", device_class="power", original_device_class="temperature")
    await ent(fake, "sensor.b_temp", "1", device="dev_regorig", device_class="temperature")
    return fake


@pytest_asyncio.fixture(loop_scope="function")
async def grp(grp_fake: FakeHA, config_dir: Path):
    write_devices(config_dir, GROUP_YAML)
    async with hub(grp_fake, config_dir) as h:
        yield h


async def devices(h: Hub) -> dict[str, dict[str, Any]]:
    r = await req(h.http, "GET", "/api/devices")
    assert r.status_code == 200, r.text
    return r.json()


async def parents(h: Hub) -> dict[str, Any]:
    return {alias: d["parent"] for alias, d in (await devices(h)).items()}


async def set_main(h: Hub, alias: str, token: str | None = None):
    return await req(h.http, "POST", f"/api/devices/{alias}/main", token=token)


async def collect_until(ws: Any, want: set[tuple[str, Any]]) -> list[dict[str, Any]]:
    """Receive until every (alias, parent) pair of a device_update has been seen; everything received returned."""
    seen: list[dict[str, Any]] = []
    pending = set(want)

    async def loop() -> None:
        while pending:
            m = json.loads(await ws.recv())
            seen.append(m)
            if m.get("type") == "device_update":
                pending.discard((m["alias"], m["state"]["parent"]))

    await asyncio.wait_for(loop(), TIMEOUT)
    return seen


async def add_fanswitch(h: Hub) -> tuple[str, str]:
    """Discovers the pm25 and plain sensors of the fan+switch device; returns (pm25 alias, plain alias)."""
    pm = await add(h, "sensor.fs_pm25")
    plain = await add(h, "sensor.fs_plain")
    assert pm.status_code == plain.status_code == 201, pm.text + plain.text
    return pm.json()["alias"], plain.json()["alias"]


async def test_every_device_state_has_parent_key(grp: Hub):
    states = await devices(grp)
    assert states[SOLO]["parent"] is None
    assert all("parent" in d for d in states.values())


async def test_three_lights_independent_power_sensor_child_of_lowest_light(grp: Hub):
    power = (await add(grp, "sensor.gang_power")).json()["alias"]
    got = await parents(grp)
    assert got[GANG_A] is None and got[GANG_B] is None and got[GANG_C] is None  # same rank: no children
    assert got[power] == GANG_A  # light.gang_a is the lowest entity_id light, rank 0 beats power sensor rank 4


async def test_single_member_device_has_null_parent(grp: Hub):
    assert (await parents(grp))[SOLO] is None


async def test_purifier_sensors_parent_to_fan(grp: Hub):
    pm = await add(grp, "sensor.purifier_pm25")
    tp = await add(grp, "sensor.purifier_temperature")
    hm = await add(grp, "sensor.purifier_humidity")
    assert pm.status_code == tp.status_code == hm.status_code == 201
    got = await parents(grp)
    assert got[PURIFIER] is None
    for alias in (pm.json()["alias"], tp.json()["alias"], hm.json()["alias"]):
        assert got[alias] == PURIFIER


async def test_presence_main_is_occupancy_not_indicator_light(grp: Hub):
    ind = (await add(grp, "light.presence_indicator")).json()["alias"]
    occ = (await add(grp, "binary_sensor.presence_occupancy")).json()["alias"]
    dur = (await add(grp, "sensor.presence_duration")).json()["alias"]
    got = await parents(grp)
    assert got[occ] is None
    assert got[ind] == occ and got[dur] == occ


async def test_device_class_fallback_order_state_registry_original(grp: Hub):
    attr_b = (await add(grp, "sensor.b_reg")).json()["alias"]
    attr_a = (await add(grp, "sensor.a_attr")).json()["alias"]
    plain = (await add(grp, "sensor.a_plain")).json()["alias"]
    orig = (await add(grp, "sensor.z_orig")).json()["alias"]
    pow_ = (await add(grp, "sensor.a_pow")).json()["alias"]
    temp = (await add(grp, "sensor.b_temp")).json()["alias"]
    got = await parents(grp)
    assert got[attr_b] is None and got[attr_a] == attr_b  # state attr power (4) overrides registry temperature (3)
    assert got[orig] is None and got[plain] == orig       # original_device_class temperature (3) beats no class (4)
    assert got[temp] is None and got[pow_] == temp        # registry power (4) beats original temperature (3)


async def test_add_grouped_sibling_announces_final_parent(grp: Hub):
    async with connect(grp.ws_url(), open_timeout=TIMEOUT) as ws:
        await recv_until(ws, lambda m: m["type"] == "snapshot")
        r = await add(grp, "sensor.purifier_pm25")
        assert r.status_code == 201, r.text
        alias = r.json()["alias"]
        assert r.json()["parent"] == PURIFIER
        seen = await recv_until(ws, lambda m: m["type"] == "device_added" and m["alias"] == alias)
    assert not [m for m in seen if m["type"] == "device_update" and m["alias"] == alias]
    assert seen[-1]["state"]["parent"] == PURIFIER


async def test_ws_removing_main_regroups_remaining_members(grp: Hub):
    ind = (await add(grp, "light.presence_indicator")).json()["alias"]
    occ = (await add(grp, "binary_sensor.presence_occupancy")).json()["alias"]
    dur = (await add(grp, "sensor.presence_duration")).json()["alias"]
    async with connect(grp.ws_url(), open_timeout=TIMEOUT) as ws:
        await recv_until(ws, lambda m: m["type"] == "snapshot")
        assert (await req(grp.http, "DELETE", f"/api/devices/{occ}")).status_code == 204
        seen = await recv_until(ws, lambda m: m["type"] == "device_update" and m["alias"] == ind
                                and m["state"]["parent"] == dur)
    updates = [m for m in seen if m["type"] == "device_update" and m["alias"] == dur]
    assert updates and updates[-1]["state"]["parent"] is None  # the new main lost its parent
    got = await parents(grp)
    assert got[dur] is None and got[ind] == dur


async def test_mixed_group_default_main_then_set_main_to_sensor(grp: Hub):
    pm, plain = await add_fanswitch(grp)
    got = await parents(grp)
    assert got[FS_FAN] is None
    assert got[FS_SWITCH] == FS_FAN and got[pm] == FS_FAN and got[plain] == FS_FAN  # all worse than fan (rank 0)
    async with connect(grp.ws_url(), open_timeout=TIMEOUT) as ws:
        await recv_until(ws, lambda m: m["type"] == "snapshot")
        r = await set_main(grp, pm)
        assert r.status_code == 200, r.text
        assert r.json()["main"] == pm and set(r.json()["members"]) == {FS_FAN, FS_SWITCH, pm, plain}
        seen = await collect_until(ws, {(FS_SWITCH, None), (plain, pm)})
    assert [m for m in seen if m["type"] == "device_update" and m["alias"] == plain][-1]["state"]["parent"] == pm
    got = await parents(grp)
    assert got[FS_FAN] is None and got[FS_SWITCH] is None and got[pm] is None  # better than sensor (rank 3): no parent
    assert got[plain] == pm  # rank 4 is worse than rank 3: child of the sensor


async def test_main_override_survives_restart(grp_fake: FakeHA, config_dir: Path, tmp_path: Path):
    db = str(tmp_path / "hub.db")
    write_devices(config_dir, GROUP_YAML)
    async with hub(grp_fake, config_dir, db=db) as h1:
        pm, plain = await add_fanswitch(h1)
        assert (await set_main(h1, pm)).status_code == 200
    async with hub(grp_fake, config_dir, db=db) as h2:
        got = await parents(h2)
    assert got[pm] is None and got[plain] == pm and got[FS_FAN] is None and got[FS_SWITCH] is None


async def test_readded_same_entity_under_new_alias_is_ranked_again(grp: Hub):
    """Removing the last alias of an overridden main deletes the override: re-adding the entity gets no main back."""
    occ = (await add(grp, "binary_sensor.presence_occupancy")).json()["alias"]
    ind = (await add(grp, "light.presence_indicator")).json()["alias"]
    assert (await set_main(grp, ind)).status_code == 200
    assert (await req(grp.http, "DELETE", f"/api/devices/{ind}")).status_code == 204
    r = await add(grp, "light.presence_indicator", {"alias": "living_room.indicator_again"})
    assert r.status_code == 201, r.text
    got = await parents(grp)
    assert got[occ] is None  # rank decides: occupancy (1) beats indicator (99)
    assert got["living_room.indicator_again"] == occ


async def test_different_entity_never_inherits_override(grp: Hub):
    occ = (await add(grp, "binary_sensor.presence_occupancy")).json()["alias"]
    ind = (await add(grp, "light.presence_indicator")).json()["alias"]
    assert (await set_main(grp, ind)).status_code == 200
    assert (await req(grp.http, "DELETE", f"/api/devices/{ind}")).status_code == 204
    extra = (await add(grp, "sensor.presence_extra")).json()["alias"]
    got = await parents(grp)
    assert got[occ] is None and got[extra] == occ  # rank decides: occupancy (1) beats other sensor (4)


async def test_set_main_unknown_alias_is_404(grp: Hub):
    r = await set_main(grp, "nope.nope")
    assert r.status_code == 404, r.text


async def test_set_main_on_ungrouped_device_is_409_not_grouped(grp: Hub):
    r = await set_main(grp, SOLO)
    assert r.status_code == 409, r.text
    assert r.json() == {"detail": "not_grouped"}


async def test_non_admin_cannot_set_main(grp: Hub):
    pm, _ = await add_fanswitch(grp)
    token = await mint(grp, "Kitchen tablet")
    r = await set_main(grp, pm, token=token)
    assert r.status_code == 403, r.text
    assert (await parents(grp))[pm] == FS_FAN  # unchanged


async def test_discovery_disabled_gives_null_parents_and_503(grp_fake: FakeHA, config_dir: Path):
    write_devices(config_dir, GROUP_YAML)
    async with hub(grp_fake, config_dir, discovery_enabled=False) as h:
        got = await parents(h)
        assert all(v is None for v in got.values())
        r = await set_main(h, FS_FAN)
        assert r.status_code == 503, r.text
        assert "discovery_disabled" in r.text


async def test_set_main_before_first_scan_is_503_not_ready(grp_fake: FakeHA, config_dir: Path):
    write_devices(config_dir, GROUP_YAML)
    grp_fake.set_response_delay(5.0, ["config/entity_registry/list"])  # first scan cannot finish
    app = create_app(make_settings(config_dir, grp_fake.http_url))
    async with running(app) as env:
        assert app.state.services.discovery.last_scan_at is None
        r = await set_main(env, FS_FAN)
        assert r.status_code == 503, r.text
        assert r.json() == {"detail": "discovery_not_ready"}


SW_YAML = """\
rooms:
  - id: living_room
    name: Living room
    order: 1
devices:
  living_room.sw_switch:
    entity: switch.sw_switch
    room: living_room
    type: switch
  living_room.sw_power:
    entity: sensor.sw_power
    room: living_room
    type: sensor
"""


async def test_unmapped_candidate_parent_is_main_not_first_sensor(grp_fake: FakeHA, config_dir: Path):
    """Sensor sorts before the switch but the switch is the main: an unmapped sibling candidate points at the main."""
    fake = grp_fake
    fake.registry[DEVICE_LIST].append(_device("dev_sw", "living_room", "Switch box"))
    for eid in ("sensor.sw_power", "switch.sw_switch", "sensor.sw_extra"):
        fake.registry[ENTITY_LIST].append(registry_entity(eid, device_id="dev_sw"))
        await asyncio.wait_for(fake.set_state(eid, "off" if eid.startswith("switch.") else "1"), TIMEOUT)
    write_devices(config_dir, SW_YAML)
    sw, sensor = "living_room.sw_switch", "living_room.sw_power"
    async with hub(fake, config_dir) as h:
        got = await parents(h)
        assert got[sw] is None and got[sensor] == sw
        r = await req(h.http, "GET", "/api/discovery")
        assert r.status_code == 200, r.text
        cands = {c["entity_id"]: c for c in r.json()["candidates"]}
        assert cands["sensor.sw_extra"]["parent_alias"] == sw
        assert (await set_main(h, sensor)).status_code == 200
        r = await req(h.http, "GET", "/api/discovery")
        cands = {c["entity_id"]: c for c in r.json()["candidates"]}
        assert cands["sensor.sw_extra"]["parent_alias"] == sensor
