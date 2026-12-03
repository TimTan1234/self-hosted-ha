"""Device rooms: PUT /api/devices/{alias}/room (mapper.room_of / set_room_override(s), SQLite ``device_rooms``,
WS ``device_update``, activity ``move_room``). Mirrors test_rename.py. REST through httpx ASGITransport, WS through
real uvicorn. Every await has a timeout."""

from __future__ import annotations

import asyncio
import json
import socket
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
import uvicorn
from websockets.asyncio.client import connect

from app.core.db import Database
from app.main import create_app
from fake_ha import FakeHA
from support import PHONE_TOKEN, make_settings, wait_until

TIMEOUT = 3.0
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}
KITCHEN = "kitchen.lights"
KITCHEN_ENT = "light.kitchen_lights"
BED = "bedroom.bed_light"
HALL = "hall.decor"

ROOMS_YAML = """\
rooms:
  - id: kitchen
    name: Kitchen
    order: 1
  - id: bedroom
    name: Bedroom
    order: 2
devices:
  kitchen.lights:
    entity: light.kitchen_lights
    room: kitchen
    type: light
  bedroom.bed_light:
    entity: light.bed_light
    name: Bed light
    room: bedroom
    type: light
  hall.decor:
    entity: switch.decorative_lights
    type: switch
"""

# 'bedroom' room removed (no device points at it): stale override target
KITCHEN_ONLY_YAML = """\
rooms:
  - id: kitchen
    name: Kitchen
    order: 1
devices:
  kitchen.lights:
    entity: light.kitchen_lights
    room: kitchen
    type: light
  hall.decor:
    entity: switch.decorative_lights
    type: switch
"""

# bedroom.bed_light removed from devices.yaml: stale override for a removed device
NO_BED_YAML = """\
rooms:
  - id: kitchen
    name: Kitchen
    order: 1
  - id: bedroom
    name: Bedroom
    order: 2
devices:
  kitchen.lights:
    entity: light.kitchen_lights
    room: kitchen
    type: light
  hall.decor:
    entity: switch.decorative_lights
    type: switch
"""

MOVE_RULE = """\
from app.automations import on_state


@on_state("kitchen.lights", to=False)
async def kitchen_off_rule(ctx):
    await ctx.devices["kitchen.lights"].turn_on()
"""


@dataclass
class Api:
    http: httpx.AsyncClient
    store: object  # app.core.state_store.StateStore


def write_config(root: Path, devices_yaml: str = ROOMS_YAML) -> Path:
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "devices.yaml").write_text(devices_yaml, encoding="utf-8")
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    return cfg


@pytest.fixture
def room_config(tmp_path: Path) -> Path:
    return write_config(tmp_path)


@pytest.fixture
def db_path(tmp_path: Path) -> str:
    return str(tmp_path / "hub.db")


@asynccontextmanager
async def running(app):
    """Lifespan entered by hand (ASGITransport skips it); waits for the initial HA sync."""
    async with app.router.lifespan_context(app):
        store = app.state.services.store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="initial HA sync")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            yield Api(http=http, store=store)


@pytest_asyncio.fixture(loop_scope="function")
async def api(fake_ha: FakeHA, room_config: Path):
    app = create_app(make_settings(room_config, fake_ha.http_url))
    async with running(app) as env:
        yield env


async def recv_until(ws, predicate, timeout: float = TIMEOUT) -> list[dict]:
    """Receive until a message matches ``predicate``; everything received, match last."""
    seen: list[dict] = []

    async def loop() -> None:
        while True:
            msg = json.loads(await ws.recv())
            seen.append(msg)
            if predicate(msg):
                return

    await asyncio.wait_for(loop(), timeout)
    return seen


async def move(http: httpx.AsyncClient, alias: str, room: Any, token: str = PHONE_TOKEN) -> httpx.Response:
    return await http.put(f"/api/devices/{alias}/room", json={"room": room}, headers={"Authorization": f"Bearer {token}"})


async def rename(http: httpx.AsyncClient, alias: str, name: Any, token: str = PHONE_TOKEN) -> httpx.Response:
    return await http.put(f"/api/devices/{alias}/name", json={"name": name}, headers={"Authorization": f"Bearer {token}"})


async def device(http: httpx.AsyncClient, alias: str) -> dict[str, Any]:
    r = await http.get(f"/api/devices/{alias}", headers=AUTH)
    assert r.status_code == 200, r.text
    return r.json()


async def db_set_room(db: str, alias: str, room: str | None) -> None:
    """Write an override straight into the SQLite file (simulates one left behind by an older config)."""
    database = Database(db)
    await database.connect(prune_activity=False)
    try:
        await asyncio.wait_for(database.set_device_room(alias, room), TIMEOUT)
    finally:
        await database.close()


# ============================================================================ PUT /api/devices/{alias}/room
async def test_move_returns_effective_room_and_keeps_alias(api: Api):
    before = await device(api.http, KITCHEN)
    r = await move(api.http, KITCHEN, "bedroom")
    assert r.status_code == 200
    body = r.json()
    assert body["alias"] == KITCHEN and body["type"] == "light" and "on" in body  # full device model
    assert (body["room"], body["default_room"], body["room_overridden"]) == ("bedroom", "kitchen", True)
    got = await device(api.http, KITCHEN)
    assert (got["room"], got["room_overridden"]) == ("bedroom", True)
    assert got["name"] == before["name"]  # a room move leaves the name alone


async def test_null_restores_the_devices_yaml_room(api: Api):
    assert (await move(api.http, KITCHEN, "bedroom")).status_code == 200
    r = await move(api.http, KITCHEN, None)
    assert r.status_code == 200
    assert (r.json()["room"], r.json()["room_overridden"]) == ("kitchen", False)
    assert (await device(api.http, KITCHEN))["room"] == "kitchen"

    # device without a devices.yaml room: null gives None back
    assert (await move(api.http, HALL, "kitchen")).json()["room"] == "kitchen"
    back = (await move(api.http, HALL, None)).json()
    assert (back["room"], back["default_room"], back["room_overridden"]) == (None, None, False)


@pytest.mark.parametrize("bad", ["nope", "", 123, ["bedroom"]])
async def test_unknown_or_malformed_room_is_422_and_changes_nothing(api: Api, bad):
    before = (await device(api.http, KITCHEN))["room"]
    assert (await move(api.http, KITCHEN, bad)).status_code == 422
    assert (await device(api.http, KITCHEN))["room"] == before


async def test_missing_room_key_or_bad_json_is_422(api: Api):
    r = await api.http.put(f"/api/devices/{KITCHEN}/room", json={}, headers=AUTH)
    assert r.status_code == 422
    r = await api.http.put(f"/api/devices/{KITCHEN}/room", content=b"not json",
                           headers={**AUTH, "Content-Type": "application/json"})
    assert r.status_code == 422
    assert (await device(api.http, KITCHEN))["room"] == "kitchen"


async def test_unknown_alias_is_404(api: Api):
    assert (await move(api.http, "no.such_device", "bedroom")).status_code == 404
    assert (await move(api.http, "no.such_device", None)).status_code == 404


async def test_auth_is_required(api: Api):
    r = await api.http.put(f"/api/devices/{KITCHEN}/room", json={"room": "bedroom"})
    assert r.status_code == 401
    r = await move(api.http, KITCHEN, "bedroom", token="not-a-real-token")
    assert r.status_code == 401
    assert (await device(api.http, KITCHEN))["room"] == "kitchen"


async def test_device_token_may_move_rooms(api: Api):
    issued = await api.http.post("/api/tokens", json={"name": "wall-panel"}, headers=AUTH)
    assert issued.status_code == 201
    r = await move(api.http, KITCHEN, "bedroom", token=issued.json()["token"])
    assert r.status_code == 200 and r.json()["room"] == "bedroom"


async def test_move_writes_move_room_activity(api: Api):
    assert (await move(api.http, KITCHEN, "bedroom")).status_code == 200
    assert (await move(api.http, KITCHEN, None)).status_code == 200
    acts = (await api.http.get("/api/activity", params={"limit": 20}, headers=AUTH)).json()
    entries = [a for a in acts if a["kind"] == "move_room"]
    assert len(entries) == 2
    assert all(a["source"] == "user:phone" and a["alias"] == KITCHEN and a["action"] == "move_room" for a in entries)
    assert any(a["params"] == {"room": "bedroom"} and "bedroom" in a["message"] for a in entries)
    assert any(a["params"] == {"room": "kitchen"} for a in entries)  # reset reports the effective room


# ============================================================================ live: WS and restart
@pytest_asyncio.fixture(loop_scope="function")
async def live_port(fake_ha: FakeHA, room_config: Path):
    app = create_app(make_settings(room_config, fake_ha.http_url))
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, lifespan="on", log_level="warning", access_log=False))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        await wait_until(lambda: server.started, timeout=5, message="uvicorn start")
        store = app.state.services.store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=5, message="initial HA sync")
        yield port
    finally:
        server.should_exit = True
        await asyncio.wait_for(task, 10)
        sock.close()


async def test_move_broadcasts_device_update_with_new_room(live_port: int):
    async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{live_port}", timeout=TIMEOUT) as http:
        async with connect(f"ws://127.0.0.1:{live_port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as other:
            await recv_until(other, lambda m: m.get("type") == "snapshot")
            assert (await move(http, KITCHEN, "bedroom")).status_code == 200
            seen = await recv_until(other, lambda m: m.get("type") == "device_update" and m.get("alias") == KITCHEN)
    state = seen[-1]["state"]
    assert (state["room"], state["default_room"], state["room_overridden"]) == ("bedroom", "kitchen", True)


async def test_reconnect_snapshot_has_effective_room(live_port: int):
    async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{live_port}", timeout=TIMEOUT) as http:
        assert (await move(http, KITCHEN, "bedroom")).status_code == 200
        async with connect(f"ws://127.0.0.1:{live_port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
            snap = (await recv_until(ws, lambda m: m.get("type") == "snapshot"))[-1]
    assert snap["devices"][KITCHEN]["room"] == "bedroom" and snap["devices"][KITCHEN]["room_overridden"] is True
    assert snap["devices"][HALL]["room"] is None
    assert [r["id"] for r in snap["rooms"]] == ["kitchen", "bedroom"]  # rooms carry no device lists


async def test_override_survives_restart_on_same_sqlite_file(fake_ha: FakeHA, room_config: Path, db_path: str):
    app = create_app(make_settings(room_config, fake_ha.http_url, db_path=db_path))
    async with running(app) as first:
        assert (await move(first.http, KITCHEN, "bedroom")).status_code == 200
    app2 = create_app(make_settings(room_config, fake_ha.http_url, db_path=db_path))
    async with running(app2) as second:
        got = await device(second.http, KITCHEN)
        assert (got["room"], got["default_room"], got["room_overridden"]) == ("bedroom", "kitchen", True)
        assert (await move(second.http, KITCHEN, None)).status_code == 200  # reset is persisted too
    app3 = create_app(make_settings(room_config, fake_ha.http_url, db_path=db_path))
    async with running(app3) as third:
        assert (await device(third.http, KITCHEN))["room"] == "kitchen"


async def test_stale_room_override_is_ignored_at_startup(fake_ha: FakeHA, tmp_path: Path, db_path: str):
    cfg = write_config(tmp_path, KITCHEN_ONLY_YAML)  # 'bedroom' is gone from devices.yaml
    await db_set_room(db_path, KITCHEN, "bedroom")
    app = create_app(make_settings(cfg, fake_ha.http_url, db_path=db_path))
    async with running(app) as env:
        got = await device(env.http, KITCHEN)
        assert (got["room"], got["default_room"], got["room_overridden"]) == ("kitchen", "kitchen", False)
        rooms = (await env.http.get("/api/rooms", headers=AUTH)).json()
        assert [r["id"] for r in rooms] == ["kitchen"]
        assert (await move(env.http, KITCHEN, "bedroom")).status_code == 422  # room really gone


async def test_stale_override_for_removed_device_is_ignored_at_startup(fake_ha: FakeHA, tmp_path: Path, db_path: str):
    cfg = write_config(tmp_path, NO_BED_YAML)  # bedroom.bed_light removed from devices.yaml
    await db_set_room(db_path, BED, "kitchen")
    await db_set_room(db_path, KITCHEN, "bedroom")  # a live override next to the stale one still applies
    app = create_app(make_settings(cfg, fake_ha.http_url, db_path=db_path))
    async with running(app) as env:
        assert (await env.http.get(f"/api/devices/{BED}", headers=AUTH)).status_code == 404
        assert (await move(env.http, BED, "kitchen")).status_code == 404
        got = await device(env.http, KITCHEN)
        assert (got["room"], got["room_overridden"]) == ("bedroom", True)


# ============================================================================ scenes, schedules, rules
async def test_scene_schedule_and_rule_still_drive_the_moved_device(fake_ha: FakeHA, room_config: Path, db_path: str,
                                                                    tmp_path: Path):
    rules = tmp_path / "rules"
    rules.mkdir()
    (rules / "move.py").write_text(MOVE_RULE, encoding="utf-8")
    app = create_app(make_settings(room_config, fake_ha.http_url, db_path=db_path, automations_dir=rules))
    async with running(app) as env:
        http = env.http
        assert (await move(http, KITCHEN, "bedroom")).status_code == 200

        scene = await http.post("/api/scenes", headers=AUTH, json={
            "name": "Kitchen on", "icon": None,
            "actions": [{"device": KITCHEN, "action": "turn_on", "params": {}}],
        })
        assert scene.status_code == 201, scene.text
        sched = await http.post("/api/schedules", headers=AUTH, json={
            "id": "kitchen_morning", "name": "Kitchen morning", "enabled": True, "days": [1], "at": "08:00",
            "then": {"device": KITCHEN, "action": "turn_on", "params": {}},
        })
        assert sched.status_code == 201, sched.text

        def services() -> list[tuple[str, str]]:
            return [(c["domain"], c["service"]) for c in fake_ha.received_messages("call_service")]

        fake_ha.clear_received()
        run = await http.post(f"/api/scenes/{scene.json()['id']}/run", headers=AUTH)
        assert run.status_code == 200 and run.json()["ok"] is True
        assert services() == [("light", "turn_on")] and KITCHEN_ENT in json.dumps(fake_ha.received_messages("call_service"))

        fake_ha.clear_received()
        run = await http.post("/api/schedules/kitchen_morning/run", headers=AUTH)
        assert run.status_code == 200 and run.json()["ok"] is True
        assert services() == [("light", "turn_on")]

        fake_ha.clear_received()
        run = await http.post("/api/automations/kitchen_off_rule/run", headers=AUTH)
        assert run.status_code == 200 and run.json()["ok"] is True, run.text
        assert services() == [("light", "turn_on")]

        # state trigger path: kitchen light goes off, rule fires on the moved alias
        # (scene and schedule use turn_on so they do not flip the light and fire the rule early)
        fake_ha.clear_received()
        await fake_ha.set_state(KITCHEN_ENT, "off")
        await wait_until(lambda: "turn_on" in [s for _, s in services()], timeout=TIMEOUT,
                         message="rule fired from state change")


async def test_rename_and_room_override_coexist_across_restart(fake_ha: FakeHA, room_config: Path, db_path: str):
    app = create_app(make_settings(room_config, fake_ha.http_url, db_path=db_path))
    async with running(app) as first:
        assert (await rename(first.http, KITCHEN, "Lamp")).status_code == 200
        assert (await move(first.http, KITCHEN, "bedroom")).status_code == 200
        got = await device(first.http, KITCHEN)
        assert (got["name"], got["name_overridden"], got["room"], got["room_overridden"]) == ("Lamp", True, "bedroom", True)

    app2 = create_app(make_settings(room_config, fake_ha.http_url, db_path=db_path))
    async with running(app2) as second:
        got = await device(second.http, KITCHEN)
        assert (got["name"], got["name_overridden"], got["room"], got["room_overridden"]) == ("Lamp", True, "bedroom", True)
        assert (await rename(second.http, KITCHEN, None)).status_code == 200
        got = await device(second.http, KITCHEN)
        assert (got["name"], got["name_overridden"], got["room"], got["room_overridden"]) == (
            "Kitchen Lights", False, "bedroom", True)  # name reset leaves the room alone
        assert (await move(second.http, KITCHEN, None)).json()["room"] == "kitchen"
        assert (await device(second.http, KITCHEN))["name_overridden"] is False
