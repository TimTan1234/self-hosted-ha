"""Device auto-discovery (README "Device discovery"): candidates, admin-only routes, add / ignore / delete, persistence
(SQLite ``discovered_devices`` and friends), reconnect, event-driven scans with poll fallback, and
``discovery_enabled=false``. A real uvicorn server runs the app, so REST and WS share one process. Every await has a
timeout. The fake HA is ``fake_ha.FakeHA``; the entity registry is extended per test in ``seed_den``."""

from __future__ import annotations

import asyncio
import json
import socket
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
import uvicorn
from websockets.asyncio.client import connect

from app.main import create_app
from fake_ha import FakeHA, _device, _entity
from support import DEVICES_YAML, PHONE_TOKEN, make_settings, wait_until

TIMEOUT = 3.0
ENTITY_LIST = "config/entity_registry/list"
DEVICE_LIST = "config/device_registry/list"
EVENT = "entity_registry_updated"
DEN_PLUG = "living_room.den_plug"  # suggested alias of switch.den_plug (device area living_room)

MINIMAL_YAML = """\
rooms:
  - id: living_room
    name: Living room
    order: 1
devices:
  living_room.ceiling:
    entity: light.ceiling_lights
    room: living_room
    type: light
"""


# ============================================================================ helpers
@dataclass
class Hub:
    app: Any
    http: httpx.AsyncClient
    port: int
    fake: FakeHA

    @property
    def svc(self) -> Any:
        return self.app.state.services

    @property
    def disc(self) -> Any:
        return self.app.state.services.discovery

    def ws_url(self, token: str = PHONE_TOKEN) -> str:
        return f"ws://127.0.0.1:{self.port}/ws?token={token}"


@asynccontextmanager
async def hub(fake: FakeHA, root: Path, *, db: str = ":memory:", debounce_s: float = 0.05, **overrides: Any) -> AsyncIterator[Hub]:
    """App under uvicorn (lifespan on), HA synced and the first discovery scan done. Reuse ``db`` to restart."""
    app = create_app(make_settings(root, fake.http_url, db_path=db, **overrides))
    app.state.services.discovery.debounce_s = debounce_s
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, lifespan="on", log_level="warning", access_log=False))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        await wait_until(lambda: server.started, timeout=5, message="uvicorn start")
        svc = app.state.services
        await wait_until(lambda: svc.store.synced and svc.store.ha_connected, timeout=5, message="initial HA sync")
        await wait_until(lambda: svc.discovery.last_scan_at is not None or not svc.discovery.enabled,
                         timeout=5, message="first discovery scan")
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=TIMEOUT) as http:
            yield Hub(app=app, http=http, port=port, fake=fake)
    finally:
        server.should_exit = True
        await asyncio.wait_for(task, 10)
        sock.close()


async def req(http: httpx.AsyncClient, method: str, url: str, *, token: str | None = None, **kw: Any) -> httpx.Response:
    """Admin token unless ``token`` is given."""
    headers = {"Authorization": f"Bearer {token or PHONE_TOKEN}"}
    return await asyncio.wait_for(http.request(method, url, headers=headers, **kw), TIMEOUT)


async def recv_until(ws: Any, predicate: Any, timeout: float = TIMEOUT) -> list[dict[str, Any]]:
    """Receive until a message matches ``predicate``; everything received, match last."""
    seen: list[dict[str, Any]] = []

    async def loop() -> None:
        while True:
            msg = json.loads(await ws.recv())
            seen.append(msg)
            if predicate(msg):
                return

    await asyncio.wait_for(loop(), timeout)
    return seen


async def discovery_body(h: Hub) -> dict[str, Any]:
    r = await req(h.http, "GET", "/api/discovery")
    assert r.status_code == 200, r.text
    return r.json()


async def candidates(h: Hub) -> dict[str, dict[str, Any]]:
    return {c["entity_id"]: c for c in (await discovery_body(h))["candidates"]}


async def add(h: Hub, entity_id: str, body: dict[str, Any] | None = None, token: str | None = None) -> httpx.Response:
    return await req(h.http, "POST", f"/api/discovery/{entity_id}/add", token=token, json={} if body is None else body)


async def device(h: Hub, alias: str) -> dict[str, Any]:
    r = await req(h.http, "GET", f"/api/devices/{alias}")
    assert r.status_code == 200, r.text
    return r.json()


async def wait_for_device_state(h: Hub, alias: str, key: str, value: Any) -> None:
    async def ok() -> bool:
        r = await req(h.http, "GET", f"/api/devices/{alias}")
        return r.status_code == 200 and r.json().get(key) == value

    deadline = asyncio.get_running_loop().time() + TIMEOUT
    while not await ok():
        if asyncio.get_running_loop().time() > deadline:
            raise AssertionError(f"timed out waiting for {alias}.{key} == {value!r}")
        await asyncio.sleep(0.02)


async def mint(h: Hub, name: str, person: str | None = None) -> str:
    body: dict[str, Any] = {"name": name}
    if person is not None:
        body["person"] = person
    r = await req(h.http, "POST", "/api/tokens", json=body)
    assert r.status_code == 201, r.text
    return r.json()["token"]


async def seed_den(fake: FakeHA) -> None:
    """Candidates: light.den_lamp (kitchen), switch.den_plug + sensor.den_plug_power (one device, living room),
    media_player.den_tv (no area), light.den_named (registry name differs from friendly name). Not candidates:
    diagnostic, config, disabled, hidden, unsupported domains (automation, update)."""
    fake.registry[DEVICE_LIST].append(_device("dev_den_plug", "living_room", "Den plug"))
    await add_entity(fake, "light.den_lamp", "on", "Den Lamp", area_id="kitchen")
    await add_entity(fake, "switch.den_plug", "off", "Den plug", device_id="dev_den_plug")
    await add_entity(fake, "sensor.den_plug_power", "12", "Den plug power", device_id="dev_den_plug")
    await add_entity(fake, "media_player.den_tv", "idle", "Den TV")
    await add_entity(fake, "light.den_named", "on", "Den Named", name="Reading lamp", area_id="kitchen")
    await add_entity(fake, "sensor.den_battery", "90", "Den battery", entity_category="diagnostic")
    await add_entity(fake, "switch.den_config", "off", "Den config", entity_category="config")
    await add_entity(fake, "light.den_disabled", "on", "Den disabled", disabled_by="user")
    await add_entity(fake, "light.den_hidden", "on", "Den hidden", hidden_by="user")
    await add_entity(fake, "automation.den_morning", "on", "Den morning")
    await add_entity(fake, "update.den_firmware", "off", "Den firmware")
    await add_entity(fake, "light.den_ignored", "on", "Den ignored")
    # one physical device exposing three entities (xiaomi_miot style): primary is the fan (domain priority)
    fake.registry[DEVICE_LIST].append(_device("dev_xiaomi_plug", "kitchen", "Xiaomi plug"))
    await add_entity(fake, "fan.xiaomi_plug", "on", "Xiaomi plug fan", device_id="dev_xiaomi_plug")
    await add_entity(fake, "switch.xiaomi_plug", "off", "Xiaomi plug", device_id="dev_xiaomi_plug")
    await add_entity(fake, "light.xiaomi_plug_led", "off", "Xiaomi plug LED", device_id="dev_xiaomi_plug")
    # two lights on one device: the tie goes to the lower entity_id
    fake.registry[DEVICE_LIST].append(_device("dev_tie", "kitchen", "Tie device"))
    await add_entity(fake, "light.tie_b", "on", "Tie B", device_id="dev_tie")
    await add_entity(fake, "light.tie_a", "on", "Tie A", device_id="dev_tie")


async def add_entity(fake: FakeHA, entity_id: str, state: str = "off", friendly: str | None = None, **reg: Any) -> None:
    """Register an entity in the fake registry and give it a state. No event is fired."""
    fake.registry[ENTITY_LIST].append(registry_entity(entity_id, **reg))
    attrs = {"friendly_name": friendly} if friendly else {}
    await asyncio.wait_for(fake.set_state(entity_id, state, attrs), TIMEOUT)


DEN_RULE = """\
from app.automations import on_state


@on_state("living_room.den_plug", to=True)
async def den_plug_on_rule(ctx):
    await ctx.devices["living_room.den_plug"].turn_off()
"""


def registry_entity(entity_id: str, *, device_id: str | None = None, area_id: str | None = None, name: str | None = None,
                    entity_category: str | None = None, disabled_by: str | None = None,
                    hidden_by: str | None = None) -> dict[str, Any]:
    ent = _entity(entity_id, device_id)
    ent.update(area_id=area_id, name=name, entity_category=entity_category, disabled_by=disabled_by, hidden_by=hidden_by)
    return ent


def write_devices(root: Path, text: str) -> None:
    (root / "devices.yaml").write_text(text, encoding="utf-8")


@pytest_asyncio.fixture(loop_scope="function")
async def den_fake(fake_ha: FakeHA) -> FakeHA:
    """Fake HA with the den entities; tests start their own hub(s) so they can restart it."""
    await seed_den(fake_ha)
    return fake_ha


@pytest_asyncio.fixture(loop_scope="function")
async def den(den_fake: FakeHA, config_dir: Path) -> AsyncIterator[Hub]:
    async with hub(den_fake, config_dir) as h:
        yield h


# ============================================================================ 1. listing
async def test_candidates_carry_suggestion_fields(den: Hub):
    c = await candidates(den)
    lamp = c["light.den_lamp"]
    assert lamp["type"] == "light"
    assert lamp["alias"] == "kitchen.den_lamp"
    assert lamp["room"] == "kitchen" and lamp["area"] == "Kitchen"
    assert lamp["name"] == "Den Lamp"
    assert lamp["device_id"] is None and lamp["device_name"] is None
    assert lamp["state"] == "on" and lamp["first_seen"]

    plug = c["switch.den_plug"]
    assert plug["type"] == "switch" and plug["alias"] == DEN_PLUG and plug["room"] == "living_room"
    assert plug["device_name"] == "Den plug" and plug["manufacturer"] == "Demo" and plug["model"] == "Demo device"

    tv = c["media_player.den_tv"]
    assert tv["alias"] == "unassigned.den_tv" and tv["room"] is None and tv["area"] is None


async def test_candidates_exclude_mapped_diagnostic_disabled_hidden_and_unsupported(den: Hub):
    ids = set((await candidates(den)).keys())
    assert {"light.den_lamp", "switch.den_plug", "sensor.den_plug_power", "media_player.den_tv"} <= ids
    excluded = {
        "light.kitchen_lights", "light.bed_light", "switch.decorative_lights",  # mapped by devices.yaml
        "sensor.den_battery", "switch.den_config",  # diagnostic / config
        "light.den_disabled", "light.den_hidden",  # disabled / hidden
        "automation.den_morning", "update.den_firmware",  # no capability
    }
    assert ids.isdisjoint(excluded), ids & excluded


async def test_device_siblings_share_device_id_and_name(den: Hub):
    c = await candidates(den)
    assert c["switch.den_plug"]["device_id"] == c["sensor.den_plug_power"]["device_id"] == "dev_den_plug"
    assert c["sensor.den_plug_power"]["device_name"] == "Den plug"
    assert c["sensor.den_plug_power"]["alias"] == "living_room.den_plug_power"


async def test_registry_name_wins_over_friendly_name_for_candidate_name(den: Hub):
    assert (await candidates(den))["light.den_named"]["name"] == "Reading lamp"


async def test_first_seen_stable_across_scans(den: Hub):
    first = (await candidates(den))["switch.den_plug"]["first_seen"]
    assert (await req(den.http, "POST", "/api/discovery/refresh")).status_code == 200
    await add_entity(den.fake, "switch.den_late", "off", "Den late")
    assert (await req(den.http, "POST", "/api/discovery/refresh")).status_code == 200
    c = await candidates(den)
    assert "switch.den_late" in c
    assert c["switch.den_plug"]["first_seen"] == first
    assert c["switch.den_late"]["first_seen"] >= first


async def test_candidate_suggested_aliases_are_unique(den: Hub):
    # README: "alias/name/room are suggestions (... unique)". Two entities with the same slug in one room both get
    # ``kitchen.den_lamp`` because _suggest_alias only checks mapper aliases, not the other candidates.
    await add_entity(den.fake, "switch.den_lamp", "off", "Den lamp switch", area_id="kitchen")
    assert (await req(den.http, "POST", "/api/discovery/refresh")).status_code == 200
    aliases = [c["alias"] for c in (await discovery_body(den))["candidates"]]
    assert len(aliases) == len(set(aliases)), sorted(aliases)


# ============================================================================ 2. admin only
@pytest.mark.parametrize("kind", ["device", "person"])
async def test_non_admin_gets_403_on_every_discovery_route(den: Hub, kind: str):
    token = await mint(den, "Kitchen tablet") if kind == "device" else await mint(den, "Tim phone", "Tim")
    await add(den, "switch.den_plug", token=None)  # admin adds one so DELETE has a target
    cases = [
        ("GET", "/api/discovery", None),
        ("POST", "/api/discovery/refresh", None),
        ("POST", "/api/discovery/switch.den_plug/add", {}),
        ("POST", "/api/discovery/light.den_lamp/ignore", None),
        ("DELETE", "/api/discovery/light.den_lamp/ignore", None),
        ("DELETE", f"/api/devices/{DEN_PLUG}", None),
    ]
    for method, url, body in cases:
        kw: dict[str, Any] = {} if body is None else {"json": body}
        r = await req(den.http, method, url, token=token, **kw)
        assert r.status_code == 403, (method, url, r.status_code, r.text)
    assert (await device(den, DEN_PLUG))["discovered"] is True  # the DELETE did not happen


async def test_unauthenticated_gets_401_on_discovery(den: Hub):
    r = await asyncio.wait_for(den.http.get("/api/discovery"), TIMEOUT)
    assert r.status_code == 401, r.text


async def test_non_admin_add_does_not_add(den: Hub):
    token = await mint(den, "Kitchen tablet")
    assert (await add(den, "switch.den_plug", token=token)).status_code == 403
    assert (await req(den.http, "GET", f"/api/devices/{DEN_PLUG}")).status_code == 404
    assert "switch.den_plug" in await candidates(den)


# ============================================================================ 3. add
async def test_add_returns_201_with_discovered_device_state(den: Hub):
    r = await add(den, "light.den_lamp")
    assert r.status_code == 201, r.text
    state = r.json()
    assert state["alias"] == "kitchen.den_lamp" and state["discovered"] is True
    assert state["type"] == "light" and state["room"] == "kitchen" and state["name"] == "Den Lamp"
    assert "switch.den_plug" in await candidates(den)  # other candidates untouched
    assert "light.den_lamp" not in await candidates(den)
    assert (await device(den, "kitchen.den_lamp"))["discovered"] is True


async def test_added_device_appears_in_device_list_and_kiosk(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    listed = (await req(den.http, "GET", "/api/devices")).json()
    assert listed[DEN_PLUG]["room"] == "living_room" and listed[DEN_PLUG]["discovered"] is True
    r = await req(den.http, "PUT", "/api/kiosk/living_room", json={"tiles": [DEN_PLUG]})
    assert r.status_code == 200, r.text


async def test_room_omitted_uses_suggested_room_and_null_means_no_room(den: Hub):
    assert (await add(den, "light.den_lamp", {"name": "Lamp"})).json()["room"] == "kitchen"
    assert (await add(den, "switch.den_plug", {"room": None})).json()["room"] is None
    assert (await req(den.http, "GET", f"/api/devices/{DEN_PLUG}")).json()["room"] is None


async def test_explicit_alias_name_room_and_type_are_applied(den: Hub):
    r = await add(den, "switch.den_plug", {"alias": "hall.den_socket", "name": "  Socket  ", "room": "kitchen",
                                             "type": "switch"})
    assert r.status_code == 201, r.text
    assert r.json()["alias"] == "hall.den_socket"
    dev = await device(den, "hall.den_socket")
    assert dev["name"] == "Socket" and dev["room"] == "kitchen" and dev["type"] == "switch"


async def test_add_name_omitted_matches_candidate_name(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    assert (await device(den, DEN_PLUG))["name"] == "Den plug"


async def test_add_without_name_uses_suggested_name(den: Hub):
    # Candidate suggests name "Reading lamp" (registry name); omitting name stores that suggestion.
    assert (await candidates(den))["light.den_named"]["name"] == "Reading lamp"
    r = await add(den, "light.den_named", {})
    assert r.status_code == 201, r.text
    assert (await device(den, "kitchen.den_named"))["name"] == "Reading lamp"


async def test_add_with_explicit_null_name_shows_ha_friendly_name(den: Hub):
    # explicit "name": null stores no name, so the device shows the HA friendly_name ("Den Named")
    r = await add(den, "light.den_named", {"name": None})
    assert r.status_code == 201, r.text
    dev = await device(den, "kitchen.den_named")
    assert dev["name"] == "Den Named" and dev["name_overridden"] is False


async def test_add_404_for_mapped_unknown_and_ignored_entities(den: Hub):
    assert (await add(den, "light.kitchen_lights")).status_code == 404
    assert (await add(den, "light.not_in_registry")).status_code == 404
    assert (await req(den.http, "POST", "/api/discovery/light.den_ignored/ignore")).status_code == 200
    assert (await add(den, "light.den_ignored")).status_code == 404


async def test_add_409_when_alias_is_a_yaml_alias(den: Hub):
    r = await add(den, "light.den_lamp", {"alias": "kitchen.lights"})
    assert r.status_code == 409, r.text


async def test_add_409_when_alias_is_an_added_device(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    assert (await add(den, "sensor.den_plug_power", {"alias": DEN_PLUG})).status_code == 409


@pytest.mark.parametrize("alias", ["Kitchen.Lamp", "kitchen-lamp", "kitchen", "kitchen.lamp.x", " kitchen.lamp", "kitchen.lamp!", ""])
async def test_add_422_bad_alias_format(den: Hub, alias: str):
    r = await add(den, "light.den_lamp", {"alias": alias})
    assert r.status_code == 422, r.text
    assert (await req(den.http, "GET", "/api/devices/kitchen.lamp")).status_code == 404


async def test_add_422_unknown_room(den: Hub):
    assert (await add(den, "light.den_lamp", {"room": "attic"})).status_code == 422


@pytest.mark.parametrize(("entity", "type_"), [
    ("switch.den_plug", "light"),  # light does not support switch domain
    ("light.den_lamp", "switch"),
    ("switch.den_plug", "not_a_type"),
    ("switch.den_plug", "ev_charger"),  # feyree-only type, source mismatch
])
async def test_add_422_type_invalid_for_domain(den: Hub, entity: str, type_: str):
    assert (await add(den, entity, {"type": type_})).status_code == 422


@pytest.mark.parametrize("name", ["", "   ", "x" * 65])
async def test_add_422_name_length(den: Hub, name: str):
    assert (await add(den, "light.den_lamp", {"name": name})).status_code == 422


async def test_candidate_disappears_after_add(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    assert "switch.den_plug" not in await candidates(den)


async def test_hot_add_states_flow_from_fake_and_subscribe_live(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    subs = [f for conn in den.fake._conns for f in conn.entity_subs.values()]
    assert any(f is not None and "switch.den_plug" in f for f in subs), "entity not added to the live subscription"
    assert (await device(den, DEN_PLUG))["on"] is False
    await asyncio.wait_for(den.fake.set_state("switch.den_plug", "on"), TIMEOUT)
    await wait_for_device_state(den, DEN_PLUG, "on", True)


async def test_ws_clients_get_device_added_and_discovery_update(den: Hub):
    async with connect(den.ws_url(), open_timeout=TIMEOUT) as ws:
        snap = (await recv_until(ws, lambda m: m["type"] == "snapshot"))[-1]
        assert snap["discovery"]["count"] >= 1
        assert (await add(den, "switch.den_plug")).status_code == 201
        seen = await recv_until(ws, lambda m: m["type"] == "discovery" and all(
            c["entity_id"] != "switch.den_plug" for c in m["candidates"]))
    added = [m for m in seen if m["type"] == "device_added"]
    assert len(added) == 1 and added[0]["alias"] == DEN_PLUG and added[0]["state"]["discovered"] is True


async def test_ws_device_update_follows_added_device(den: Hub):
    async with connect(den.ws_url(), open_timeout=TIMEOUT) as ws:
        await recv_until(ws, lambda m: m["type"] == "snapshot")
        assert (await add(den, "switch.den_plug")).status_code == 201
        await asyncio.wait_for(den.fake.set_state("switch.den_plug", "on"), TIMEOUT)
        seen = await recv_until(ws, lambda m: m["type"] == "device_update" and m["alias"] == DEN_PLUG
                                and m["state"]["on"] is True)
    assert seen[-1]["state"]["on"] is True


# ============================================================================ 4. persistence
async def test_added_device_survives_restart(den_fake: FakeHA, config_dir: Path, tmp_path: Path):
    db = str(tmp_path / "hub.db")
    async with hub(den_fake, config_dir, db=db) as h1:
        assert (await add(h1, "switch.den_plug", {"name": "Plug"})).status_code == 201
    async with hub(den_fake, config_dir, db=db) as h2:
        dev = await device(h2, DEN_PLUG)
        assert dev["discovered"] is True and dev["name"] == "Plug" and dev["room"] == "living_room"
        assert "switch.den_plug" not in await candidates(h2)


async def test_first_seen_survives_restart(den_fake: FakeHA, config_dir: Path, tmp_path: Path):
    db = str(tmp_path / "hub.db")
    async with hub(den_fake, config_dir, db=db) as h1:
        before = (await candidates(h1))["sensor.den_plug_power"]["first_seen"]
    async with hub(den_fake, config_dir, db=db) as h2:
        assert (await candidates(h2))["sensor.den_plug_power"]["first_seen"] == before


async def test_yaml_wins_when_db_alias_collides(den_fake: FakeHA, config_dir: Path, tmp_path: Path):
    db = str(tmp_path / "hub.db")
    async with hub(den_fake, config_dir, db=db) as h1:
        assert (await add(h1, "light.den_lamp")).status_code == 201  # stored as kitchen.den_lamp
    write_devices(config_dir, DEVICES_YAML + (
        "  kitchen.den_lamp:\n    entity: light.standalone_onoff_light\n    room: kitchen\n    type: light\n"))
    async with hub(den_fake, config_dir, db=db) as h2:
        assert (await device(h2, "kitchen.den_lamp"))["discovered"] is False
        assert (await candidates(h2))["light.den_lamp"]["alias"] != "kitchen.den_lamp"


async def test_yaml_wins_when_db_entity_is_mapped_by_yaml(den_fake: FakeHA, config_dir: Path, tmp_path: Path):
    db = str(tmp_path / "hub.db")
    async with hub(den_fake, config_dir, db=db) as h1:
        assert (await add(h1, "switch.den_plug")).status_code == 201
    write_devices(config_dir, DEVICES_YAML + (
        "  bedroom.den_yaml:\n    entity: switch.den_plug\n    room: bedroom\n    type: switch\n"))
    async with hub(den_fake, config_dir, db=db) as h2:
        assert (await req(h2.http, "GET", f"/api/devices/{DEN_PLUG}")).status_code == 404
        assert (await device(h2, "bedroom.den_yaml"))["discovered"] is False
        assert "switch.den_plug" not in await candidates(h2)


async def test_restart_without_room_keeps_discovered_device(den_fake: FakeHA, config_dir: Path, tmp_path: Path):
    # kitchen was removed from devices.yaml: the stored device loads without a room instead of being dropped
    db = str(tmp_path / "hub.db")
    async with hub(den_fake, config_dir, db=db) as h1:
        assert (await add(h1, "light.den_lamp")).status_code == 201
    write_devices(config_dir, MINIMAL_YAML)
    async with hub(den_fake, config_dir, db=db) as h2:
        dev = await device(h2, "kitchen.den_lamp")
        assert dev["discovered"] is True and dev["room"] is None
        assert "light.den_lamp" not in await candidates(h2)


async def test_stale_row_is_replaced_when_listed_entity_is_added(den_fake: FakeHA, config_dir: Path, tmp_path: Path):
    # Row kitchen.den_lamp / light.den_lamp is skipped at load (its alias is now in devices.yaml) but stays in the
    # table. light.den_lamp is still listed as a candidate; add replaces the stale row (db.add_discovered_device).
    db = str(tmp_path / "hub.db")
    async with hub(den_fake, config_dir, db=db) as h1:
        assert (await add(h1, "light.den_lamp")).status_code == 201
    write_devices(config_dir, DEVICES_YAML + (
        "  kitchen.den_lamp:\n    entity: light.standalone_onoff_light\n    room: kitchen\n    type: light\n"))
    async with hub(den_fake, config_dir, db=db) as h2:
        assert "light.den_lamp" in await candidates(h2)
        r = await add(h2, "light.den_lamp", {})
        assert r.status_code == 201, r.text


# ============================================================================ 5. reconnect
async def test_state_changes_reach_hub_after_reconnect(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    den.fake.clear_received()
    await asyncio.wait_for(den.fake.drop_all_connections(), TIMEOUT)
    await wait_until(lambda: den.svc.store.ha_connected and den.fake.active_connections >= 1, timeout=5,
                     message="reconnect")
    await wait_until(lambda: any(f is not None and "switch.den_plug" in f
                                 for conn in den.fake._conns for f in conn.entity_subs.values()),
                     timeout=5, message="entity re-subscribed after reconnect")
    await asyncio.wait_for(den.fake.set_state("switch.den_plug", "on"), TIMEOUT)
    await wait_for_device_state(den, DEN_PLUG, "on", True)


# ============================================================================ 6. ignore / unignore
async def test_ignore_hides_candidate_and_persists_across_restart(den_fake: FakeHA, config_dir: Path, tmp_path: Path):
    db = str(tmp_path / "hub.db")
    async with hub(den_fake, config_dir, db=db) as h1:
        r = await req(h1.http, "POST", "/api/discovery/light.den_ignored/ignore")
        assert r.status_code == 200, r.text
        body = r.json()
        assert "light.den_ignored" not in [c["entity_id"] for c in body["candidates"]]
        assert {"entity_id": "light.den_ignored", "name": "Den ignored"} in body["ignored"]
    async with hub(den_fake, config_dir, db=db) as h2:
        assert "light.den_ignored" not in await candidates(h2)
        assert any(i["entity_id"] == "light.den_ignored" for i in (await discovery_body(h2))["ignored"])


async def test_unignore_brings_candidate_back(den: Hub):
    assert (await req(den.http, "POST", "/api/discovery/light.den_ignored/ignore")).status_code == 200
    assert "light.den_ignored" not in await candidates(den)
    r = await req(den.http, "DELETE", "/api/discovery/light.den_ignored/ignore")
    assert r.status_code == 200, r.text
    assert r.json()["ignored"] == []
    assert "light.den_ignored" in await candidates(den)


async def test_ignore_404_cases(den: Hub):
    assert (await req(den.http, "POST", "/api/discovery/light.kitchen_lights/ignore")).status_code == 404
    assert (await req(den.http, "POST", "/api/discovery/light.not_in_registry/ignore")).status_code == 404
    assert (await req(den.http, "DELETE", "/api/discovery/light.den_lamp/ignore")).status_code == 404


# ============================================================================ 7. delete
async def test_delete_discovered_device_then_candidate_again_with_defaults(den: Hub):
    assert (await add(den, "switch.den_plug", {"name": "Plug"})).status_code == 201
    assert (await req(den.http, "PUT", f"/api/devices/{DEN_PLUG}/name", json={"name": "Renamed"})).status_code == 200
    assert (await req(den.http, "PUT", f"/api/devices/{DEN_PLUG}/room", json={"room": "kitchen"})).status_code == 200
    assert (await req(den.http, "DELETE", f"/api/devices/{DEN_PLUG}")).status_code == 204
    assert (await req(den.http, "GET", f"/api/devices/{DEN_PLUG}")).status_code == 404
    assert "switch.den_plug" in await candidates(den)
    assert (await add(den, "switch.den_plug")).status_code == 201
    dev = await device(den, DEN_PLUG)
    assert dev["name"] == "Den plug" and dev["name_overridden"] is False
    assert dev["room"] == "living_room" and dev["room_overridden"] is False


async def test_delete_yaml_device_is_409(den: Hub):
    r = await req(den.http, "DELETE", "/api/devices/kitchen.lights")
    assert r.status_code == 409, r.text
    assert (await req(den.http, "GET", "/api/devices/kitchen.lights")).status_code == 200


async def test_delete_unknown_alias_is_404(den: Hub):
    assert (await req(den.http, "DELETE", "/api/devices/nope.nope")).status_code == 404


async def test_delete_409_lists_scene_that_uses_device(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    r = await req(den.http, "POST", "/api/scenes", json={"name": "Den on", "actions": [{"device": DEN_PLUG, "action": "turn_on"}]})
    assert r.status_code == 201, r.text
    scene_id = r.json()["id"]
    r = await req(den.http, "DELETE", f"/api/devices/{DEN_PLUG}")
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["scenes"] == [scene_id] and r.json()["detail"]["message"]
    assert (await req(den.http, "DELETE", f"/api/scenes/{scene_id}")).status_code == 204
    assert (await req(den.http, "DELETE", f"/api/devices/{DEN_PLUG}")).status_code == 204


async def test_delete_409_lists_schedule_that_uses_device(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    body = {"name": "Den morning", "enabled": True, "days": [1], "at": "08:00",
            "then": {"device": DEN_PLUG, "action": "turn_on"}}
    r = await req(den.http, "POST", "/api/schedules", json=body)
    assert r.status_code == 201, r.text
    sid = r.json()["id"]
    r = await req(den.http, "DELETE", f"/api/devices/{DEN_PLUG}")
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["schedules"] == [sid]
    assert (await req(den.http, "DELETE", f"/api/schedules/{sid}")).status_code == 204
    assert (await req(den.http, "DELETE", f"/api/devices/{DEN_PLUG}")).status_code == 204


async def test_delete_409_lists_kiosk_layout_that_uses_device(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    assert (await req(den.http, "PUT", "/api/kiosk/living_room", json={"tiles": [DEN_PLUG]})).status_code == 200
    r = await req(den.http, "DELETE", f"/api/devices/{DEN_PLUG}")
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["kiosk"] == ["living_room"]


async def test_delete_sends_device_removed_over_ws(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    async with connect(den.ws_url(), open_timeout=TIMEOUT) as ws:
        await recv_until(ws, lambda m: m["type"] == "snapshot")
        assert (await req(den.http, "DELETE", f"/api/devices/{DEN_PLUG}")).status_code == 204
        seen = await recv_until(ws, lambda m: m["type"] == "device_removed")
    assert seen[-1] == {"type": "device_removed", "alias": DEN_PLUG}


# ============================================================================ 8. event-driven scan
async def test_registry_event_makes_candidate_without_refresh(den: Hub):
    assert den.disc.scan_mode == "event"
    await add_entity(den.fake, "switch.den_new", "off", "Den new")
    assert "switch.den_new" not in await candidates(den)  # nothing scanned yet
    assert await asyncio.wait_for(den.fake.fire_event(EVENT, {"action": "create", "entity_id": "switch.den_new"}), TIMEOUT) == 1
    await wait_until(lambda: "switch.den_new" in (den.disc._candidates), timeout=3, message="event-driven scan")
    assert (await candidates(den))["switch.den_new"]["alias"] == "unassigned.den_new"


async def test_registry_event_burst_is_one_scan(den_fake: FakeHA, config_dir: Path):
    async with hub(den_fake, config_dir, debounce_s=0.5) as h:
        before = len(den_fake.received_messages(ENTITY_LIST))
        for i in range(5):
            await asyncio.wait_for(den_fake.fire_event(EVENT, {"action": "update", "entity_id": f"switch.x{i}"}), TIMEOUT)
        await wait_until(lambda: len(den_fake.received_messages(ENTITY_LIST)) > before, timeout=3, message="debounced scan")
        await asyncio.sleep(0.8)  # longer than the debounce window: a second scan would show up here
        assert len(den_fake.received_messages(ENTITY_LIST)) == before + 1
        assert h.disc.scan_mode == "event"


async def test_poll_fallback_when_event_subscription_is_rejected(den_fake: FakeHA, config_dir: Path):
    den_fake.reject_event_subscriptions(EVENT, message="Unauthorized: admin token required")
    async with hub(den_fake, config_dir, discovery_poll_seconds=1.0) as h:
        await wait_until(lambda: h.disc.scan_mode == "poll", timeout=5, message="poll mode")
        await add_entity(den_fake, "switch.den_poll", "off", "Den poll")  # no event fired
        await wait_until(lambda: "switch.den_poll" in h.disc._candidates, timeout=5, message="poll scan")
        assert (await req(h.http, "GET", "/api/discovery")).json()["scan_mode"] == "poll"


# ============================================================================ 9. disabled
async def test_discovery_disabled_answers_503(den_fake: FakeHA, config_dir: Path):
    async with hub(den_fake, config_dir, discovery_enabled=False) as h:
        calls = [
            ("GET", "/api/discovery", {}),
            ("POST", "/api/discovery/refresh", {}),
            ("POST", "/api/discovery/switch.den_plug/add", {"json": {}}),
            ("POST", "/api/discovery/light.den_lamp/ignore", {}),
            ("DELETE", "/api/discovery/light.den_lamp/ignore", {}),
        ]
        for method, url, kw in calls:
            r = await req(h.http, method, url, **kw)
            assert r.status_code == 503, (method, url, r.text)
            assert r.json()["code"] == "discovery_disabled", r.text
        assert not any(et == EVENT for conn in den_fake._conns for et in conn.event_subs.values())


async def test_delete_added_device_when_discovery_disabled_is_204(den_fake: FakeHA, config_dir: Path, tmp_path: Path):
    # by design (README): DELETE of an already added device stays allowed when DISCOVERY_ENABLED=false
    db = str(tmp_path / "hub.db")
    async with hub(den_fake, config_dir, db=db) as h1:
        assert (await add(h1, "switch.den_plug")).status_code == 201
    async with hub(den_fake, config_dir, db=db, discovery_enabled=False) as h2:
        assert (await req(h2.http, "DELETE", f"/api/devices/{DEN_PLUG}")).status_code == 204
        assert (await req(h2.http, "GET", f"/api/devices/{DEN_PLUG}")).status_code == 404


# ============================================================================ 10. existing features use the alias
async def test_scene_uses_added_alias_and_runs(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    r = await req(den.http, "POST", "/api/scenes", json={"name": "Den on", "actions": [{"device": DEN_PLUG, "action": "turn_on"}]})
    assert r.status_code == 201, r.text
    r = await req(den.http, "POST", f"/api/scenes/{r.json()['id']}/run")
    assert r.status_code == 200, r.text
    await wait_until(lambda: den.fake.state_of("switch.den_plug")["state"] == "on", timeout=3, message="scene ran")


async def test_schedule_accepts_added_alias(den: Hub):
    assert (await add(den, "switch.den_plug")).status_code == 201
    body = {"name": "Den morning", "enabled": True, "days": [1], "at": "08:00", "then": {"device": DEN_PLUG, "action": "turn_on"}}
    assert (await req(den.http, "POST", "/api/schedules", json=body)).status_code == 201


async def test_rule_waits_for_added_alias_and_drops_it_on_delete(den_fake: FakeHA, config_dir: Path, tmp_path: Path):
    rules = tmp_path / "rules"
    rules.mkdir()
    (rules / "den.py").write_text(DEN_RULE, encoding="utf-8")
    async with hub(den_fake, config_dir, automations_dir=rules) as h:
        def rule() -> dict[str, Any]:
            return next(x for x in h.svc.automations.list() if x["name"] == "den_plug_on_rule")

        assert "unknown device alias" in (rule()["load_error"] or "")
        assert (await add(h, "switch.den_plug")).status_code == 201
        assert rule()["load_error"] is None
        assert (await req(h.http, "DELETE", f"/api/devices/{DEN_PLUG}")).status_code == 204
        assert "unknown device alias" in (rule()["load_error"] or "")


async def test_malformed_registry_rows_are_skipped_not_fatal(den_fake: FakeHA, config_dir: Path):
    den_fake.registry[ENTITY_LIST].append({"no_entity_id": True})
    den_fake.registry[DEVICE_LIST].append("junk")
    async with hub(den_fake, config_dir) as h:
        body = await discovery_body(h)
        assert body["scan_error"] is None
        assert "switch.den_plug" in {c["entity_id"] for c in body["candidates"]}


# ============================================================================ 12. grouping, count/total, first state
XIAOMI = "fan.xiaomi_plug"


async def test_one_primary_per_device_follows_domain_priority(den: Hub):
    c = await candidates(den)
    assert c[XIAOMI]["primary"] is True and c[XIAOMI]["parent_alias"] is None
    for eid in ("switch.xiaomi_plug", "light.xiaomi_plug_led"):
        assert c[eid]["primary"] is False and c[eid]["parent_alias"] is None, eid


async def test_group_tie_goes_to_lowest_entity_id(den: Hub):
    c = await candidates(den)
    assert c["light.tie_a"]["primary"] is True
    assert c["light.tie_b"]["primary"] is False and c["light.tie_b"]["parent_alias"] is None


async def test_candidate_without_device_is_primary(den: Hub):
    c = await candidates(den)
    for eid in ("light.den_lamp", "media_player.den_tv", "sensor.power_meter"):
        assert c[eid]["device_id"] is None and c[eid]["primary"] is True and c[eid]["parent_alias"] is None, eid


async def test_mapped_main_entity_points_siblings_at_its_alias(den_fake: FakeHA, config_dir: Path):
    write_devices(config_dir, DEVICES_YAML + "  kitchen.xiaomi_fan:\n    entity: fan.xiaomi_plug\n    room: kitchen\n    type: fan\n")
    async with hub(den_fake, config_dir) as h:
        c = await candidates(h)
        assert XIAOMI not in c
        for eid in ("switch.xiaomi_plug", "light.xiaomi_plug_led"):
            assert c[eid]["primary"] is False and c[eid]["parent_alias"] == "kitchen.xiaomi_fan", eid


async def test_adding_main_entity_flips_siblings(den: Hub):
    before = await discovery_body(den)
    assert (await add(den, XIAOMI, {"alias": "kitchen.xiaomi_fan"})).status_code == 201
    after = await discovery_body(den)
    assert after["count"] == before["count"] - 1 and after["total"] == before["total"] - 1
    c = {x["entity_id"]: x for x in after["candidates"]}
    assert XIAOMI not in c
    for eid in ("switch.xiaomi_plug", "light.xiaomi_plug_led"):
        assert c[eid]["primary"] is False and c[eid]["parent_alias"] == "kitchen.xiaomi_fan", eid


async def test_count_and_total_on_every_discovery_body(den: Hub):
    for method, url in (("GET", "/api/discovery"), ("POST", "/api/discovery/refresh")):
        body = (await req(den.http, method, url)).json()
        assert body["total"] == len(body["candidates"])
        assert body["count"] == sum(c["primary"] for c in body["candidates"]) and 0 < body["count"] < body["total"]
    body = (await req(den.http, "POST", "/api/discovery/light.den_ignored/ignore")).json()
    assert body["total"] == len(body["candidates"]) and body["count"] == sum(c["primary"] for c in body["candidates"])
    body = (await req(den.http, "DELETE", "/api/discovery/light.den_ignored/ignore")).json()
    assert body["total"] == len(body["candidates"]) and body["count"] == sum(c["primary"] for c in body["candidates"])


async def test_ws_snapshot_and_discovery_carry_count_and_total(den: Hub):
    body = await discovery_body(den)
    async with connect(den.ws_url(), open_timeout=TIMEOUT) as ws:
        snap = (await recv_until(ws, lambda m: m["type"] == "snapshot"))[-1]
        assert (snap["discovery"]["count"], snap["discovery"]["total"]) == (body["count"], body["total"])
        assert (await req(den.http, "POST", "/api/discovery/light.den_ignored/ignore")).status_code == 200
        msg = (await recv_until(ws, lambda m: m["type"] == "discovery"))[-1]
    assert msg["total"] == body["total"] - 1
    assert msg["count"] == sum(c["primary"] for c in msg["candidates"])


async def test_add_returns_available_state_when_first_state_is_prompt(den: Hub):
    r = await add(den, "switch.den_plug")
    assert r.status_code == 201, r.text
    assert r.json()["available"] is True and r.json()["on"] is False


async def test_add_returns_unavailable_within_wait_when_first_state_is_late(den: Hub):
    den.fake.hold_entity_snapshots(3.0, match=lambda ids: "light.den_named" in ids)
    loop = asyncio.get_running_loop()
    async with connect(den.ws_url(), open_timeout=TIMEOUT) as ws:
        await recv_until(ws, lambda m: m["type"] == "snapshot")
        started = loop.time()
        r = await add(den, "light.den_named", {"alias": "kitchen.den_named"})
        elapsed = loop.time() - started
        assert r.status_code == 201, r.text
        assert r.json()["available"] is False
        assert elapsed < 2.5, elapsed
        assert (await device(den, "kitchen.den_named"))["available"] is False
        seen = await recv_until(ws, lambda m: m["type"] == "device_update" and m["alias"] == "kitchen.den_named"
                                and m["state"]["available"] is True, timeout=6.0)
    assert seen[-1]["state"]["available"] is True


# ============================================================================ 11. gen_devices CLI
# Covered by tests/test_gen_devices.py (run in the full suite): gen_devices reuses discovery.skip_reason.
