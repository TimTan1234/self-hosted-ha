"""Device names: devices.yaml name > HA friendly_name (stripped; feyree skips it) > alias, UI rename override
(PUT /api/devices/{alias}/name, SQLite ``device_names``), WS ``device_update`` and ``rename`` activity.
REST through httpx ASGITransport; the WS broadcast through real uvicorn. Every await has a timeout."""

from __future__ import annotations

import asyncio
import json
import socket
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path

import httpx
import pytest
import pytest_asyncio
import uvicorn
from websockets.asyncio.client import connect

from app.core.mapper import DeviceMapper
from app.core.state_store import EntityState
from app.main import create_app
from fake_ha import FakeHA
from support import PHONE_TOKEN, make_settings, wait_until

TIMEOUT = 3.0
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}
KITCHEN = "kitchen.lights"
KITCHEN_ENT = "light.kitchen_lights"

RENAME_YAML = """\
rooms:
  - id: kitchen
    name: Kitchen
    order: 1
devices:
  kitchen.lights:
    entity: light.kitchen_lights
    room: kitchen
    type: light
  bedroom.bed_light:
    entity: light.bed_light
    name: Bed light
    type: light
  hall.decor:
    entity: switch.decorative_lights
    type: switch
"""


@dataclass
class Api:
    http: httpx.AsyncClient
    store: object  # app.core.state_store.StateStore


@pytest.fixture
def rename_config(tmp_path: Path) -> Path:
    cfg = tmp_path / "config"
    cfg.mkdir()
    (cfg / "devices.yaml").write_text(RENAME_YAML, encoding="utf-8")
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    return cfg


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
async def api(fake_ha: FakeHA, rename_config):
    app = create_app(make_settings(rename_config, fake_ha.http_url))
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


async def rename(http: httpx.AsyncClient, alias: str, name, token: str = PHONE_TOKEN) -> httpx.Response:
    return await http.put(f"/api/devices/{alias}/name", json={"name": name}, headers={"Authorization": f"Bearer {token}"})


# ============================================================================ name resolution (mapper)
def _raw(friendly: str | None, state: str = "on") -> EntityState:
    attrs = {} if friendly is None else {"friendly_name": friendly}
    return EntityState("light.x", state, attrs)


def test_name_resolution_order():
    m = DeviceMapper.from_dict({"devices": {
        "a.named": {"entity": "light.a", "name": " Yaml ", "type": "light"},
        "a.friendly": {"entity": "light.b", "type": "light"},
        "a.bare": {"entity": "light.c", "type": "light"},
    }})
    assert m.device_state("a.named", _raw("Friendly"))["name"] == "Yaml"  # yaml beats friendly_name
    assert m.device_state("a.friendly", _raw("  Friendly  "))["name"] == "Friendly"  # friendly, stripped
    assert m.device_state("a.friendly", _raw("   "))["name"] == "a.friendly"  # blank friendly: alias
    assert m.device_state("a.bare", None)["name"] == "a.bare"  # no HA state: alias

    m.set_name_override("a.named", "Mine")  # override beats yaml
    st = m.device_state("a.named", _raw("Friendly"))
    assert (st["name"], st["default_name"], st["name_overridden"]) == ("Mine", "Yaml", True)
    m.set_name_override("a.named", None)
    assert m.device_state("a.named", _raw("Friendly"))["name_overridden"] is False


def test_devices_without_name_load_and_blank_yaml_name_falls_back():
    m = DeviceMapper.from_dict({"devices": {
        "a.plain": {"entity": "light.a", "type": "light"},
        "a.blank": {"entity": "light.b", "name": "   ", "type": "light"},
    }})
    assert m.aliases == ["a.plain", "a.blank"]
    assert m.default_name("a.plain", _raw("Plain")) == "Plain"
    assert m.default_name("a.blank", _raw("Blank")) == "Blank"


def test_feyree_device_skips_friendly_name():
    m = DeviceMapper.from_dict({"devices": {
        "garage.charger": {"entity": "ev_charger.garage", "type": "ev_charger", "source": "feyree"},
    }})
    assert m.default_name("garage.charger", _raw("Garage charger")) == "garage.charger"
    m2 = DeviceMapper.from_dict({"devices": {
        "garage.named": {"entity": "ev_charger.garage", "name": "Charger", "type": "ev_charger", "source": "feyree"},
    }})
    assert m2.default_name("garage.named", _raw("Garage charger")) == "Charger"


# ============================================================================ PUT /api/devices/{alias}/name
async def test_put_rename_returns_full_device(api: Api):
    r = await rename(api.http, KITCHEN, "  Lamp  ")
    assert r.status_code == 200
    body = r.json()
    assert body["alias"] == KITCHEN and body["type"] == "light" and "on" in body  # full device model
    assert (body["name"], body["default_name"], body["name_overridden"]) == ("Lamp", "Kitchen Lights", True)
    got = (await api.http.get(f"/api/devices/{KITCHEN}", headers=AUTH)).json()
    assert got["name"] == "Lamp" and got["name_overridden"] is True


async def test_null_resets_to_default(api: Api):
    assert (await rename(api.http, KITCHEN, "Lamp")).status_code == 200
    r = await rename(api.http, KITCHEN, None)
    assert r.status_code == 200
    assert (r.json()["name"], r.json()["name_overridden"]) == ("Kitchen Lights", False)
    # yaml name is the default for a device that has one
    assert (await rename(api.http, "bedroom.bed_light", "Cot")).json()["name"] == "Cot"
    assert (await rename(api.http, "bedroom.bed_light", None)).json()["name"] == "Bed light"


@pytest.mark.parametrize("bad", ["", "   ", "x" * 65, 123, ["Lamp"]])
async def test_invalid_names_are_422_and_change_nothing(api: Api, bad):
    before = (await api.http.get(f"/api/devices/{KITCHEN}", headers=AUTH)).json()["name"]
    assert (await rename(api.http, KITCHEN, bad)).status_code == 422
    assert (await api.http.get(f"/api/devices/{KITCHEN}", headers=AUTH)).json()["name"] == before


async def test_64_characters_is_the_longest_name(api: Api):
    assert (await rename(api.http, KITCHEN, "x" * 64)).status_code == 200


async def test_unknown_alias_is_404(api: Api):
    r = await rename(api.http, "no.such_device", "Lamp")
    assert r.status_code == 404


async def test_device_token_may_rename_but_is_not_admin(api: Api):
    issued = await api.http.post("/api/tokens", json={"name": "wall-panel"}, headers=AUTH)
    assert issued.status_code == 201
    device_token = issued.json()["token"]
    r = await rename(api.http, KITCHEN, "Panel name", token=device_token)
    assert r.status_code == 200 and r.json()["name"] == "Panel name"
    denied = await api.http.get("/api/tokens", headers={"Authorization": f"Bearer {device_token}"})
    assert denied.status_code == 403


async def test_rename_writes_rename_activity(api: Api):
    assert (await rename(api.http, KITCHEN, "Lamp")).status_code == 200
    acts = (await api.http.get("/api/activity", params={"limit": 20}, headers=AUTH)).json()
    entry = next(a for a in acts if a["kind"] == "rename")
    assert entry["source"] == "user:phone"
    assert (entry["alias"], entry["action"], entry["params"]) == (KITCHEN, "rename", {"name": "Lamp"})
    assert "Lamp" in entry["message"]


# ============================================================================ live: WS and restart
@pytest_asyncio.fixture(loop_scope="function")
async def live_port(fake_ha: FakeHA, rename_config):
    app = create_app(make_settings(rename_config, fake_ha.http_url))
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


async def test_rename_broadcasts_device_update_to_another_client(live_port: int):
    async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{live_port}", timeout=TIMEOUT) as http:
        async with connect(f"ws://127.0.0.1:{live_port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as other:
            await recv_until(other, lambda m: m.get("type") == "snapshot")
            assert (await rename(http, KITCHEN, "Lamp")).status_code == 200
            seen = await recv_until(other, lambda m: m.get("type") == "device_update" and m.get("alias") == KITCHEN)
    update = seen[-1]
    assert update["state"]["name"] == "Lamp" and update["state"]["name_overridden"] is True


async def test_override_survives_restart_on_same_sqlite_file(fake_ha: FakeHA, rename_config, tmp_path: Path):
    db = str(tmp_path / "hub.db")
    app = create_app(make_settings(rename_config, fake_ha.http_url, db_path=db))
    async with running(app) as first:
        assert (await rename(first.http, KITCHEN, "Kept")).status_code == 200
    app2 = create_app(make_settings(rename_config, fake_ha.http_url, db_path=db))
    async with running(app2) as second:
        got = (await second.http.get(f"/api/devices/{KITCHEN}", headers=AUTH)).json()
        assert (got["name"], got["default_name"], got["name_overridden"]) == ("Kept", "Kitchen Lights", True)
        assert (await rename(second.http, KITCHEN, None)).status_code == 200  # reset is persisted too


async def test_ha_friendly_name_is_live_unless_overridden(api: Api, fake_ha: FakeHA):
    async def wait_name(field: str, value: str) -> None:
        await wait_until(lambda: api.store.device_state(KITCHEN)[field] == value, timeout=TIMEOUT,
                         message=f"{field}={value}")

    await fake_ha.set_state(KITCHEN_ENT, "on", {"friendly_name": "  Kitchen Ceiling  "})
    await wait_name("name", "Kitchen Ceiling")  # stripped friendly_name flows into name
    assert (await rename(api.http, KITCHEN, "Mine")).status_code == 200

    await fake_ha.set_state(KITCHEN_ENT, "on", {"friendly_name": "Kitchen Lamp"})
    await wait_name("default_name", "Kitchen Lamp")
    st = api.store.device_state(KITCHEN)
    assert (st["name"], st["name_overridden"]) == ("Mine", True)  # override holds

    assert (await rename(api.http, KITCHEN, None)).status_code == 200
    await wait_name("name", "Kitchen Lamp")  # reset shows the current friendly_name
