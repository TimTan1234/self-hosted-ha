"""Device display: PUT /api/devices/{alias}/display (mapper.display_of / set_display_override(s), devices.yaml
``display_as`` default, SQLite ``device_display``, WS ``device_update``, activity ``display``). Display only: type,
actions and alias never change. Mirrors test_device_room.py. REST through httpx ASGITransport, WS through real uvicorn.
Every await has a timeout."""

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
from app.core.mapper import ConfigError, DeviceMapper
from app.main import create_app
from fake_ha import FakeHA
from support import PHONE_TOKEN, make_settings, wait_until

TIMEOUT = 3.0
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}
KITCHEN = "kitchen.lights"
KITCHEN_ENT = "light.kitchen_lights"
BED = "bedroom.bed_light"
HALL = "hall.decor"

DISPLAY_YAML = """\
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
    display_as: purifier
  hall.decor:
    entity: switch.decorative_lights
    type: switch
"""

# bedroom.bed_light removed from devices.yaml: stale stored value for a removed device
NO_BED_YAML = """\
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


@dataclass
class Api:
    http: httpx.AsyncClient
    store: object  # app.core.state_store.StateStore


def write_config(root: Path, devices_yaml: str = DISPLAY_YAML) -> Path:
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "devices.yaml").write_text(devices_yaml, encoding="utf-8")
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    return cfg


@pytest.fixture
def display_config(tmp_path: Path) -> Path:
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
async def api(fake_ha: FakeHA, display_config: Path):
    app = create_app(make_settings(display_config, fake_ha.http_url))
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


async def show(http: httpx.AsyncClient, alias: str, value: Any, token: str = PHONE_TOKEN) -> httpx.Response:
    return await http.put(f"/api/devices/{alias}/display", json={"display_as": value},
                          headers={"Authorization": f"Bearer {token}"})


async def rename(http: httpx.AsyncClient, alias: str, name: Any, token: str = PHONE_TOKEN) -> httpx.Response:
    return await http.put(f"/api/devices/{alias}/name", json={"name": name},
                          headers={"Authorization": f"Bearer {token}"})


async def move(http: httpx.AsyncClient, alias: str, room: Any, token: str = PHONE_TOKEN) -> httpx.Response:
    return await http.put(f"/api/devices/{alias}/room", json={"room": room},
                          headers={"Authorization": f"Bearer {token}"})


async def device(http: httpx.AsyncClient, alias: str) -> dict[str, Any]:
    r = await http.get(f"/api/devices/{alias}", headers=AUTH)
    assert r.status_code == 200, r.text
    return r.json()


async def db_set_display(db: str, alias: str, value: str | None) -> None:
    """Write a stored display value straight into SQLite (simulates a stale or hand-edited row)."""
    database = Database(db)
    await database.connect(prune_activity=False)
    try:
        await asyncio.wait_for(database.set_device_display(alias, value), TIMEOUT)
    finally:
        await database.close()


# ============================================================================ mapper: devices.yaml default
def test_yaml_display_default_is_honoured_and_bad_value_is_config_error():
    m = DeviceMapper.from_dict({"devices": {
        "a.plain": {"entity": "light.a", "type": "light"},
        "a.default": {"entity": "light.b", "type": "light", "display_as": "fan"},
    }})
    assert m.display_of("a.plain") is None
    assert m.display_of("a.default") == "fan"
    assert m.device_state("a.default", None)["default_display_as"] == "fan"
    m.set_display_override("a.default", "tv")
    assert (m.display_of("a.default"), m.device_state("a.default", None)["display_overridden"]) == ("tv", True)
    m.set_display_override("a.default", None)
    assert m.display_of("a.default") == "fan"

    for bad in ("toaster", "Fan", ""):
        with pytest.raises(ConfigError):
            DeviceMapper.from_dict({"devices": {"a.bad": {"entity": "light.a", "type": "light", "display_as": bad}}})


# ============================================================================ PUT /api/devices/{alias}/display
async def test_show_as_fan_keeps_type_alias_and_actions(api: Api):
    before = await device(api.http, KITCHEN)
    r = await show(api.http, KITCHEN, "fan")
    assert r.status_code == 200
    body = r.json()
    assert body["alias"] == KITCHEN and body["type"] == "light"
    assert (body["display_as"], body["default_display_as"], body["display_overridden"]) == ("fan", None, True)
    assert body["actions"] == before["actions"]  # display never changes what the device can do
    got = await device(api.http, KITCHEN)
    assert (got["type"], got["display_as"], got["display_overridden"]) == ("light", "fan", True)
    assert got["name"] == before["name"] and got["room"] == before["room"]


async def test_actions_still_work_after_display_change(api: Api, fake_ha: FakeHA):
    assert (await show(api.http, KITCHEN, "fan")).status_code == 200
    assert "turn_on" in (await device(api.http, KITCHEN))["actions"]
    fake_ha.clear_received()
    r = await api.http.post(f"/api/devices/{KITCHEN}/actions/turn_on", headers=AUTH)
    assert r.status_code == 200, r.text
    calls = fake_ha.received_messages("call_service")
    assert [(c["domain"], c["service"]) for c in calls] == [("light", "turn_on")]
    assert KITCHEN_ENT in json.dumps(calls)


async def test_null_restores_the_default(api: Api):
    assert (await show(api.http, KITCHEN, "fan")).status_code == 200
    r = await show(api.http, KITCHEN, None)
    assert r.status_code == 200
    assert (r.json()["display_as"], r.json()["display_overridden"]) == (None, False)
    assert (await device(api.http, KITCHEN))["display_as"] is None

    # devices.yaml default: override then null goes back to the yaml value, not to None
    assert (await show(api.http, BED, "fan")).json()["display_as"] == "fan"
    back = (await show(api.http, BED, None)).json()
    assert (back["display_as"], back["default_display_as"], back["display_overridden"]) == ("purifier", "purifier", False)


async def test_yaml_default_is_visible_before_any_override(api: Api):
    bed = await device(api.http, BED)
    assert (bed["display_as"], bed["default_display_as"], bed["display_overridden"]) == ("purifier", "purifier", False)
    assert (await device(api.http, HALL))["display_as"] is None


@pytest.mark.parametrize("bad", ["toaster", "", "Fan", 123, ["fan"]])
async def test_bad_value_is_422_and_changes_nothing(api: Api, bad):
    before = (await device(api.http, KITCHEN))["display_as"]
    assert (await show(api.http, KITCHEN, bad)).status_code == 422
    assert (await device(api.http, KITCHEN))["display_as"] == before


async def test_missing_key_or_bad_json_is_422(api: Api):
    r = await api.http.put(f"/api/devices/{KITCHEN}/display", json={}, headers=AUTH)
    assert r.status_code == 422
    r = await api.http.put(f"/api/devices/{KITCHEN}/display", content=b"not json",
                           headers={**AUTH, "Content-Type": "application/json"})
    assert r.status_code == 422
    assert (await device(api.http, KITCHEN))["display_as"] is None


async def test_unknown_alias_is_404(api: Api):
    assert (await show(api.http, "no.such_device", "fan")).status_code == 404
    assert (await show(api.http, "no.such_device", None)).status_code == 404


async def test_auth_is_required(api: Api):
    r = await api.http.put(f"/api/devices/{KITCHEN}/display", json={"display_as": "fan"})
    assert r.status_code == 401
    r = await show(api.http, KITCHEN, "fan", token="not-a-real-token")
    assert r.status_code == 401
    assert (await device(api.http, KITCHEN))["display_as"] is None


async def test_device_token_may_set_display(api: Api):
    issued = await api.http.post("/api/tokens", json={"name": "wall-panel"}, headers=AUTH)
    assert issued.status_code == 201
    r = await show(api.http, KITCHEN, "fan", token=issued.json()["token"])
    assert r.status_code == 200 and r.json()["display_as"] == "fan"


async def test_display_writes_display_activity(api: Api):
    assert (await show(api.http, KITCHEN, "fan")).status_code == 200
    assert (await show(api.http, KITCHEN, None)).status_code == 200
    acts = (await api.http.get("/api/activity", params={"limit": 20}, headers=AUTH)).json()
    entries = [a for a in acts if a["kind"] == "display"]
    assert len(entries) == 2
    assert all(a["source"] == "user:phone" and a["alias"] == KITCHEN and a["action"] == "display" for a in entries)
    assert any(a["params"] == {"display_as": "fan"} and "fan" in a["message"] for a in entries)
    assert any(a["params"] == {"display_as": None} for a in entries)


# ============================================================================ live: WS and restart
@pytest_asyncio.fixture(loop_scope="function")
async def live_port(fake_ha: FakeHA, display_config: Path):
    app = create_app(make_settings(display_config, fake_ha.http_url))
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


async def test_show_broadcasts_device_update_to_another_client(live_port: int):
    async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{live_port}", timeout=TIMEOUT) as http:
        async with connect(f"ws://127.0.0.1:{live_port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as other:
            await recv_until(other, lambda m: m.get("type") == "snapshot")
            assert (await show(http, KITCHEN, "fan")).status_code == 200
            seen = await recv_until(other, lambda m: m.get("type") == "device_update" and m.get("alias") == KITCHEN)
    state = seen[-1]["state"]
    assert (state["display_as"], state["default_display_as"], state["display_overridden"]) == ("fan", None, True)
    assert state["type"] == "light"


async def test_reconnect_snapshot_has_effective_display(live_port: int):
    async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{live_port}", timeout=TIMEOUT) as http:
        assert (await show(http, KITCHEN, "fan")).status_code == 200
        async with connect(f"ws://127.0.0.1:{live_port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
            snap = (await recv_until(ws, lambda m: m.get("type") == "snapshot"))[-1]
    assert snap["devices"][KITCHEN]["display_as"] == "fan" and snap["devices"][KITCHEN]["display_overridden"] is True
    assert snap["devices"][BED]["display_as"] == "purifier"  # yaml default, no override
    assert snap["devices"][KITCHEN]["type"] == "light"


async def test_display_survives_restart_on_same_sqlite_file(fake_ha: FakeHA, display_config: Path, db_path: str):
    app = create_app(make_settings(display_config, fake_ha.http_url, db_path=db_path))
    async with running(app) as first:
        assert (await show(first.http, KITCHEN, "fan")).status_code == 200
    app2 = create_app(make_settings(display_config, fake_ha.http_url, db_path=db_path))
    async with running(app2) as second:
        got = await device(second.http, KITCHEN)
        assert (got["display_as"], got["default_display_as"], got["display_overridden"]) == ("fan", None, True)
        assert (await show(second.http, KITCHEN, None)).status_code == 200  # reset is persisted too
    app3 = create_app(make_settings(display_config, fake_ha.http_url, db_path=db_path))
    async with running(app3) as third:
        assert (await device(third.http, KITCHEN))["display_as"] is None


async def test_stale_invalid_stored_value_is_ignored_at_startup(fake_ha: FakeHA, tmp_path: Path, db_path: str):
    cfg = write_config(tmp_path)
    await db_set_display(db_path, KITCHEN, "toaster")  # not in DISPLAY_AS
    await db_set_display(db_path, BED, "toaster")  # invalid override next to a yaml default
    app = create_app(make_settings(cfg, fake_ha.http_url, db_path=db_path))
    async with running(app) as env:
        got = await device(env.http, KITCHEN)
        assert (got["display_as"], got["display_overridden"]) == (None, False)
        bed = await device(env.http, BED)
        assert (bed["display_as"], bed["display_overridden"]) == ("purifier", False)  # falls back to yaml
        assert (await show(env.http, KITCHEN, "fan")).status_code == 200  # a fresh write still works


async def test_stale_value_for_removed_device_is_ignored_at_startup(fake_ha: FakeHA, tmp_path: Path, db_path: str):
    cfg = write_config(tmp_path, NO_BED_YAML)  # bedroom.bed_light removed from devices.yaml
    await db_set_display(db_path, BED, "fan")
    await db_set_display(db_path, KITCHEN, "fan")  # a valid stored value next to the stale one still applies
    app = create_app(make_settings(cfg, fake_ha.http_url, db_path=db_path))
    async with running(app) as env:
        assert (await env.http.get(f"/api/devices/{BED}", headers=AUTH)).status_code == 404
        assert (await show(env.http, BED, "fan")).status_code == 404
        got = await device(env.http, KITCHEN)
        assert (got["display_as"], got["display_overridden"]) == ("fan", True)


# ============================================================================ coexists with rename and room
async def test_display_rename_and_room_coexist_across_restart(fake_ha: FakeHA, display_config: Path, db_path: str):
    app = create_app(make_settings(display_config, fake_ha.http_url, db_path=db_path))
    async with running(app) as first:
        assert (await rename(first.http, KITCHEN, "Lamp")).status_code == 200
        assert (await move(first.http, KITCHEN, "bedroom")).status_code == 200
        assert (await show(first.http, KITCHEN, "fan")).status_code == 200
        got = await device(first.http, KITCHEN)
        assert (got["name"], got["room"], got["display_as"]) == ("Lamp", "bedroom", "fan")
        assert (got["name_overridden"], got["room_overridden"], got["display_overridden"]) == (True, True, True)

    app2 = create_app(make_settings(display_config, fake_ha.http_url, db_path=db_path))
    async with running(app2) as second:
        got = await device(second.http, KITCHEN)
        assert (got["name"], got["room"], got["display_as"]) == ("Lamp", "bedroom", "fan")
        assert (await show(second.http, KITCHEN, None)).status_code == 200  # display reset leaves the others alone
        got = await device(second.http, KITCHEN)
        assert (got["display_as"], got["display_overridden"]) == (None, False)
        assert (got["name"], got["room"]) == ("Lamp", "bedroom")
        assert (await rename(second.http, KITCHEN, None)).status_code == 200
        assert (await move(second.http, KITCHEN, None)).status_code == 200
        got = await device(second.http, KITCHEN)
        assert (got["name_overridden"], got["room_overridden"], got["display_overridden"]) == (False, False, False)
