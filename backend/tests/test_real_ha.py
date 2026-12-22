"""Integration tests against a REAL Home Assistant instance.

Skipped unless HA_REAL_URL and HA_REAL_TOKEN are set (e.g. the local demo container):

    HA_REAL_URL=http://127.0.0.1:8123 HA_REAL_TOKEN=$(cat ../.dev-ha/token) \\
        HA_REAL_ALLOW_CONTROL=1 .venv/bin/python -m pytest tests/test_real_ha.py -v

Two classes of tests:

* read-only (default when HA_REAL_URL/HA_REAL_TOKEN are set): handshake, ping, snapshot, history
  and the backend's REST/WS view. They go through ``read_command``, which refuses every command
  type that is not a read, so they cannot call a service even by mistake. Safe on any instance.

* control (``HA_REAL_ALLOW_CONTROL=1`` AND the URL must be localhost): they call services
  (toggle a light, move a cover, provoke a HA error). They only make sense on the local demo
  container, which is why the URL guard exists: never point them at a home instance.

Optional:
  HA_REAL_CONFIG_DIR   folder with devices.yaml/scenes.yaml for the backend tests
                       (default: ../.dev-ha/config_real if it exists, else those tests skip)
  HA_REAL_HISTORY_ENTITY  a numeric sensor for the history test (default: first numeric sensor)
"""

from __future__ import annotations

import asyncio
import json
import os
import time
from datetime import datetime
from collections.abc import Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
import pytest
import pytest_asyncio
from websockets.asyncio.client import ClientConnection, connect

from app.core.ha_client import HAClient, HACommandError
from app.automations.base import Rule
from app.main import create_app
from app.settings import Settings

REAL_URL = os.environ.get("HA_REAL_URL", "").rstrip("/")
REAL_TOKEN = os.environ.get("HA_REAL_TOKEN", "")
ALLOW_CONTROL = os.environ.get("HA_REAL_ALLOW_CONTROL") == "1"
CONFIG_DIR = Path(os.environ.get("HA_REAL_CONFIG_DIR", Path(__file__).resolve().parents[2] / ".dev-ha" / "config_real"))
HISTORY_ENTITY = os.environ.get("HA_REAL_HISTORY_ENTITY", "")

TIMEOUT = 15.0

READ_COMMANDS = frozenset(
    {
        "ping",
        "get_states",
        "subscribe_entities",
        "subscribe_events",
        "unsubscribe_events",
        "history/history_during_period",
        "config/area_registry/list",
        "config/device_registry/list",
        "config/entity_registry/list",
        "config_entries/get",
    }
)


def _is_local(url: str) -> bool:
    return urlsplit(url).hostname in ("127.0.0.1", "localhost")


def _configured() -> bool:
    return bool(REAL_URL and REAL_TOKEN)


def _control_allowed() -> bool:
    return _configured() and ALLOW_CONTROL and _is_local(REAL_URL)


def _ws_url() -> str:
    url = REAL_URL
    if url.startswith("http://"):
        url = "ws://" + url[len("http://"):]
    elif url.startswith("https://"):
        url = "wss://" + url[len("https://"):]
    return url + "/api/websocket"


pytestmark = [
    pytest.mark.asyncio,
    pytest.mark.skipif(not _configured(), reason="set HA_REAL_URL and HA_REAL_TOKEN to run real-HA tests"),
]


# ---------------------------------------------------------------------------- helpers
class RealSession:
    def __init__(self, ws: ClientConnection, ha_version: str | None) -> None:
        self.ws = ws
        self.ha_version = ha_version
        self._next = 0

    def new_id(self) -> int:
        self._next += 1
        return self._next

    async def send(self, payload: dict[str, Any]) -> None:
        await self.ws.send(json.dumps(payload))

    async def recv(self, timeout: float = TIMEOUT) -> dict[str, Any]:
        return json.loads(await asyncio.wait_for(self.ws.recv(), timeout))

    async def read_command(self, payload: dict[str, Any], timeout: float = TIMEOUT) -> dict[str, Any]:
        """The only way read-only tests talk to HA: a read command, answered by its own id."""
        if payload.get("type") not in READ_COMMANDS:
            raise AssertionError(f"read-only test attempted non-read command {payload.get('type')!r}")
        mid = self.new_id()
        await self.send({"id": mid, **payload})
        while True:
            msg = await self.recv(timeout)
            if msg.get("id") == mid and msg.get("type") in ("result", "pong"):
                return msg

    async def control_command(self, payload: dict[str, Any], timeout: float = TIMEOUT) -> dict[str, Any]:
        """Used by control tests only (they are skipped unless the local guard passes)."""
        mid = self.new_id()
        await self.send({"id": mid, **payload})
        while True:
            msg = await self.recv(timeout)
            if msg.get("id") == mid and msg.get("type") == "result":
                return msg


@pytest_asyncio.fixture(loop_scope="function")
async def session():
    ws = await connect(_ws_url(), open_timeout=TIMEOUT, ping_interval=None, max_size=None)
    try:
        hello = json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))
        assert hello["type"] == "auth_required"
        await ws.send(json.dumps({"type": "auth", "access_token": REAL_TOKEN}))
        reply = json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))
        assert reply["type"] == "auth_ok", f"auth failed: {reply.get('type')}"
        yield RealSession(ws, hello.get("ha_version"))
    finally:
        await ws.close()


async def _states(session: RealSession) -> list[dict[str, Any]]:
    reply = await session.read_command({"type": "get_states"})
    assert reply["success"] is True
    return reply["result"]


# ---------------------------------------------------------------------------- read-only
async def test_handshake_reports_version(session: RealSession):
    assert isinstance(session.ha_version, str) and session.ha_version[:2].isdigit()


async def test_ping_pong_format(session: RealSession):
    reply = await session.read_command({"type": "ping"})
    assert reply == {"id": reply["id"], "type": "pong"}


async def test_snapshot_arrives_in_one_message_with_compressed_entries(session: RealSession):
    sid = session.new_id()
    t0 = time.monotonic()
    await session.send({"id": sid, "type": "subscribe_entities"})
    msg = await session.recv()
    assert msg == {"id": sid, "type": "result", "success": True, "result": None}
    event = await session.recv()
    assert event["id"] == sid and event["type"] == "event"
    assert time.monotonic() - t0 < TIMEOUT
    entries = event["event"]["a"]
    assert len(entries) > 0
    for entry in list(entries.values())[:50]:
        assert {"s", "a", "c", "lc"} <= set(entry)
        # snapshot context: a plain id, or {id, parent_id, user_id} when the state has a user (real HA)
        assert isinstance(entry["c"], str) or (isinstance(entry["c"], dict) and "id" in entry["c"])


async def test_history_on_a_real_sensor_has_ha_shape(session: RealSession):
    states = await _states(session)
    entity = HISTORY_ENTITY or next(
        (s["entity_id"] for s in states if s["entity_id"].startswith("sensor.") and _numeric(s["state"])), ""
    )
    assert entity, "no numeric sensor found; set HA_REAL_HISTORY_ENTITY"
    end = time.time()
    reply = await session.read_command(
        {
            "type": "history/history_during_period",
            "start_time": _iso(end - 86400),
            "end_time": _iso(end),
            "entity_ids": [entity],
            "minimal_response": True,
            "no_attributes": True,
            "significant_changes_only": False,
        },
        timeout=30,
    )
    assert reply["success"] is True
    entries = reply["result"].get(entity, [])
    assert entries, "expected at least the state at the start of the window"
    for entry in entries:
        assert ("s" in entry and "lu" in entry) or ("state" in entry and "last_updated" in entry)


async def test_backend_serves_real_devices_read_only(tmp_path):
    if not (CONFIG_DIR / "devices.yaml").is_file():
        pytest.skip(f"no devices.yaml under {CONFIG_DIR} (set HA_REAL_CONFIG_DIR)")
    settings = Settings(
        _env_file=None,
        ha_url=REAL_URL,
        ha_token=REAL_TOKEN,
        config_dir=CONFIG_DIR,
        db_path=":memory:",
        api_tokens="dev:dev-token",
        log_json=False,
        log_level="WARNING",
        ha_connect_timeout=TIMEOUT,
    )
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        store = app.state.services.store

        async def synced() -> bool:
            return store.synced and store.ha_connected

        deadline = time.monotonic() + TIMEOUT
        while not await synced():
            assert time.monotonic() < deadline, "backend did not sync with real HA"
            await asyncio.sleep(0.1)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            health = (await http.get("/health")).json()
            assert health["ha_connected"] is True
            devices = (await http.get("/api/devices", headers={"Authorization": "Bearer dev-token"})).json()
            assert len(devices) == len(app.state.services.mapper.aliases)
            for alias, dev in devices.items():
                assert dev["available"] in (True, False)
                assert dev["type"] in {"light", "switch", "sensor", "binary_sensor", "media_player", "climate", "cover", "camera"}


# ---------------------------------------------------------------------------- control
control = pytest.mark.skipif(
    not _control_allowed(),
    reason="control tests need HA_REAL_ALLOW_CONTROL=1 and a localhost HA_REAL_URL (demo container only)",
)


@control
async def test_control_toggle_light_changes_state_and_reports_context(session: RealSession):
    before = next(s for s in await _states(session) if s["entity_id"] == "light.bed_light")
    reply = await session.control_command(
        {"type": "call_service", "domain": "light", "service": "toggle", "target": {"entity_id": "light.bed_light"}}
    )
    assert reply["success"] is True
    ctx = reply["result"]["context"]["id"]
    await asyncio.sleep(0.5)
    after = next(s for s in await _states(session) if s["entity_id"] == "light.bed_light")
    assert after["state"] != before["state"]
    assert after["context"]["id"] == ctx
    await session.control_command(
        {"type": "call_service", "domain": "light", "service": "toggle", "target": {"entity_id": "light.bed_light"}}
    )


@control
async def test_control_invalid_hvac_mode_is_invalid_format(session: RealSession):
    reply = await session.control_command(
        {"type": "call_service", "domain": "climate", "service": "set_hvac_mode",
         "target": {"entity_id": "climate.hvac"}, "service_data": {"hvac_mode": "plasma"}}
    )
    assert reply["success"] is False
    assert reply["error"]["code"] == "invalid_format"


@control
async def test_control_unknown_service_is_not_found(session: RealSession):
    reply = await session.control_command(
        {"type": "call_service", "domain": "light", "service": "nonexistent_service",
         "target": {"entity_id": "light.bed_light"}}
    )
    assert reply["success"] is False
    assert reply["error"]["code"] == "not_found"


@control
async def test_control_ha_client_call_service_and_origin():
    client = HAClient(REAL_URL, REAL_TOKEN, store=None, call_timeout=TIMEOUT, connect_timeout=TIMEOUT)
    await client.start()
    try:
        assert await client.wait_connected(TIMEOUT)
        result = await client.call_service(
            "light", "toggle", target={"entity_id": "light.bed_light"}, origin="user:test"
        )
        assert result.context_id and client.origin_of(result.context_id) == "user:test"
        await client.call_service("light", "toggle", target={"entity_id": "light.bed_light"})
        with pytest.raises(HACommandError) as info:
            await client.call_service("light", "nonexistent_service", target={"entity_id": "light.bed_light"})
        assert info.value.code == "not_found"
    finally:
        await asyncio.wait_for(client.stop(), TIMEOUT)


# ---------------------------------------------------------------------------- control via the backend
CONTROL_CONFIG_DIR = Path(os.environ.get("HA_REAL_CONFIG_DIR", Path(__file__).resolve().parents[2] / "config"))
DEV_HEADERS = {"Authorization": "Bearer dev-token"}


async def _ha_state(entity_id: str) -> dict[str, Any]:
    async with httpx.AsyncClient(base_url=REAL_URL, headers={"Authorization": f"Bearer {REAL_TOKEN}"},
                                 timeout=TIMEOUT, trust_env=False) as client:
        return (await client.get(f"/api/states/{entity_id}")).json()


async def _wait_ha(entity_id: str, check: Callable[[dict[str, Any]], bool], what: str) -> dict[str, Any]:
    deadline = time.monotonic() + TIMEOUT
    while True:
        st = await _ha_state(entity_id)
        if check(st):
            return st
        assert time.monotonic() < deadline, f"HA state never showed: {what} (last: {st.get('state')})"
        await asyncio.sleep(0.2)


@asynccontextmanager
async def control_app(config_dir: Path, *, demo_rules: bool = False):
    """The real backend (lifespan on) against REAL_URL with the given config folder, served via ASGI."""
    settings = Settings(
        _env_file=None,
        ha_url=REAL_URL,
        ha_token=REAL_TOKEN,
        config_dir=config_dir,
        automations_demo_rules=demo_rules,
        db_path=":memory:",
        api_tokens="dev:dev-token",
        log_json=False,
        log_level="WARNING",
        ha_connect_timeout=TIMEOUT,
    )
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        store = app.state.services.store
        deadline = time.monotonic() + TIMEOUT
        while not (store.synced and store.ha_connected):
            assert time.monotonic() < deadline, "backend did not sync with HA"
            await asyncio.sleep(0.1)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            yield app, http


def _fan_config(root: Path) -> Path:
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "devices.yaml").write_text(
        "rooms:\n"
        "  - {id: living_room, name: Living room, order: 1}\n"
        "devices:\n"
        "  living_room.fan:\n"
        "    entity: fan.living_room_fan\n"
        "    name: Living room fan\n"
        "    room: living_room\n"
        "    type: fan\n",
        encoding="utf-8",
    )
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    return cfg


@control
async def test_control_ecobee_range_set_and_restore():
    async with control_app(CONTROL_CONFIG_DIR) as (app, http):
        original = await _ha_state("climate.ecobee")
        lo, hi = original["attributes"]["target_temp_low"], original["attributes"]["target_temp_high"]
        try:
            r = await http.post("/api/devices/living_room.ecobee/actions/set_target_temp_range",
                                json={"target_temp_low": lo + 1, "target_temp_high": hi + 1}, headers=DEV_HEADERS)
            assert r.status_code == 200 and r.json()["ok"] is True, r.text
            st = await _wait_ha("climate.ecobee", lambda s: s["attributes"]["target_temp_low"] == lo + 1, "range set")
            assert st["attributes"]["target_temp_high"] == hi + 1
        finally:
            r = await http.post("/api/devices/living_room.ecobee/actions/set_target_temp_range",
                                json={"target_temp_low": lo, "target_temp_high": hi}, headers=DEV_HEADERS)
            assert r.status_code == 200, r.text
        restored = await _wait_ha("climate.ecobee", lambda s: s["attributes"]["target_temp_low"] == lo, "restore")
        assert restored["attributes"]["target_temp_high"] == hi


@control
async def test_control_filtered_actions_never_reach_ha():
    async with control_app(CONTROL_CONFIG_DIR) as (app, http):
        client = app.state.services.client
        before_calls = client.calls_total
        before = await _ha_state("cover.kitchen_window")
        r = await http.post("/api/devices/kitchen.window/actions/set_position", json={"position": 30}, headers=DEV_HEADERS)
        assert r.status_code == 400 and r.json()["error"] == "unknown_action", r.text
        r = await http.post("/api/devices/living_room.ecobee/actions/set_target_temp", json={"temperature": 22},
                            headers=DEV_HEADERS)
        assert r.status_code == 400 and r.json()["error"] == "unknown_action", r.text
        assert client.calls_total == before_calls  # rejected in the backend: HA never saw a call
        after = await _ha_state("cover.kitchen_window")
        assert after["state"] == before["state"] and after["last_changed"] == before["last_changed"]


@control
async def test_control_demo_fan_actions(tmp_path: Path):
    cfg = _fan_config(tmp_path)
    async with control_app(cfg) as (app, http):
        dev = (await http.get("/api/devices/living_room.fan", headers=DEV_HEADERS)).json()
        assert dev["actions"] == ["turn_on", "turn_off", "toggle", "set_percentage", "oscillate", "set_direction"]
        original = await _ha_state("fan.living_room_fan")
        try:
            r = await http.post("/api/devices/living_room.fan/actions/turn_on", json={"percentage": 50}, headers=DEV_HEADERS)
            assert r.status_code == 200, r.text
            st = await _wait_ha("fan.living_room_fan", lambda s: s["state"] == "on", "fan on")
            assert st["attributes"]["percentage"] == 50
            r = await http.post("/api/devices/living_room.fan/actions/set_percentage", json={"percentage": 30}, headers=DEV_HEADERS)
            assert r.status_code == 200
            await _wait_ha("fan.living_room_fan", lambda s: s["attributes"].get("percentage") == 30, "percentage 30")
            for action, body, check in (
                ("oscillate", {"oscillating": True}, lambda s: s["attributes"].get("oscillating") is True),
                ("set_direction", {"direction": "reverse"}, lambda s: s["attributes"].get("direction") == "reverse"),
            ):
                r = await http.post(f"/api/devices/living_room.fan/actions/{action}", json=body, headers=DEV_HEADERS)
                assert r.status_code == 200, r.text
                await _wait_ha("fan.living_room_fan", check, action)
            r = await http.post("/api/devices/living_room.fan/actions/toggle", headers=DEV_HEADERS)
            assert r.status_code == 200
            await _wait_ha("fan.living_room_fan", lambda s: s["state"] == "off", "toggle off")
        finally:
            # restore the demo fan's original attributes and power state
            await http.post("/api/devices/living_room.fan/actions/oscillate",
                            json={"oscillating": bool(original["attributes"].get("oscillating"))}, headers=DEV_HEADERS)
            await http.post("/api/devices/living_room.fan/actions/set_direction",
                            json={"direction": original["attributes"].get("direction", "forward")}, headers=DEV_HEADERS)
            if original["state"] == "off":
                await http.post("/api/devices/living_room.fan/actions/turn_off", headers=DEV_HEADERS)
        restored = await _wait_ha("fan.living_room_fan", lambda s: s["state"] == original["state"], "restored")
        assert restored["attributes"].get("oscillating") == original["attributes"].get("oscillating")


@asynccontextmanager
async def engine_app(config_dir: Path, rules: list):
    """Like control_app, but with the given rules instead of the shipped ones (injected before start)."""
    from app.automations.engine import AutomationEngine

    settings = Settings(
        _env_file=None, ha_url=REAL_URL, ha_token=REAL_TOKEN, config_dir=config_dir, db_path=":memory:",
        api_tokens="dev:dev-token", log_json=False, log_level="WARNING", ha_connect_timeout=TIMEOUT,
    )
    app = create_app(settings)
    services = app.state.services
    services.automations = AutomationEngine(
        store=services.store, mapper=services.mapper, actions=services.actions, db=services.db,
        bus=services.bus, scenes=services.scenes, rules=rules, timezone=settings.timezone,
        default_timeout=5.0,
    )
    async with app.router.lifespan_context(app):
        store = services.store
        deadline = time.monotonic() + TIMEOUT
        while not (store.synced and store.ha_connected):
            assert time.monotonic() < deadline, "backend did not sync with HA"
            await asyncio.sleep(0.1)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            yield app, http


@control
async def test_control_sun_job_is_scheduled_from_the_real_sun_next_setting():
    """sun.sun is subscribed on the demo, and the evening_scene job lands 15 min before HA's next_setting."""
    from datetime import timedelta

    async with control_app(CONTROL_CONFIG_DIR, demo_rules=True) as (app, http):
        sun = await _ha_state("sun.sun")
        setting = datetime.fromisoformat(sun["attributes"]["next_setting"])
        assert app.state.services.store.get_raw("sun.sun") is not None  # subscribed without being in devices.yaml
        engine = app.state.services.automations
        deadline = time.monotonic() + TIMEOUT
        while not any(j["rule"] == "evening_scene" for j in engine.scheduled_jobs()):
            assert time.monotonic() < deadline, f"no sun job scheduled; jobs={engine.scheduled_jobs()}"
            await asyncio.sleep(0.1)
        job = next(j for j in engine.scheduled_jobs() if j["rule"] == "evening_scene")
        assert job["kind"] == "sun"
        assert job["next_run"] == setting.astimezone(engine.clock.tz) - timedelta(minutes=15), (job, setting)


@control
async def test_control_state_rule_fires_once_for_a_real_change_and_not_for_its_own_toggle():
    """A user toggles demo bed light (origin user:dev); the rule mirrors it once (origin rule:...).
    The rule's own echo must not re-trigger it; the light ends where the user put it + the rule's toggle."""
    from app.automations import on_state

    @on_state("bedroom.bed_light")  # ignore_self defaults to True
    async def demo_mirror(ctx):
        await ctx.devices["bedroom.bed_light"].toggle()

    rule_obj = Rule.from_function(demo_mirror)
    original = await _ha_state("light.bed_light")
    async with engine_app(CONTROL_CONFIG_DIR, [rule_obj]) as (app, http):
        engine = app.state.services.automations
        r = await http.post("/api/devices/bedroom.bed_light/actions/toggle", headers=DEV_HEADERS)
        assert r.status_code == 200 and r.json()["ok"] is True, r.text
        deadline = time.monotonic() + TIMEOUT
        while engine.runtimes["demo_mirror"].run_count < 1:  # the rule runs once for the user's toggle
            assert time.monotonic() < deadline, "rule did not run in time"
            await asyncio.sleep(0.2)
        await engine.wait_idle()  # its own toggle (origin rule:demo_mirror) has returned
        await asyncio.sleep(1.0)  # bounded: a looping rule would show itself here
        await engine.wait_idle()
        assert engine.runtimes["demo_mirror"].run_count == 1
        assert engine.runtimes["demo_mirror"].error_count == 0
    final = await _ha_state("light.bed_light")
    assert final["state"] == original["state"]  # user toggle + rule toggle = back to the original state


# ---------------------------------------------------------------------------- helpers
def _numeric(value: str) -> bool:
    try:
        float(value)
        return True
    except (TypeError, ValueError):
        return False


def _iso(ts: float) -> str:
    from datetime import datetime, timezone

    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()
