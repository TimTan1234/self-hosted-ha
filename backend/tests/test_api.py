"""Full app against FakeHA: REST (httpx ASGITransport, lifespan run manually) and /ws
(real uvicorn on an ephemeral port, websockets client)."""

from __future__ import annotations

import asyncio
import json
import socket
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
import pytest_asyncio
import uvicorn
from fastapi import FastAPI
from websockets.asyncio.client import connect
from websockets.exceptions import InvalidStatus

from app.main import create_app
from app.tools.check_proxy import check_proxy
from app.core.state_store import StateStore
from fake_ha import FakeHA, VALID_TOKEN
from support import ALIASES, PHONE_TOKEN, make_settings, wait_until

pytestmark = pytest.mark.asyncio

TIMEOUT = 3.0
BED = "light.bed_light"
CEILING = "light.ceiling_lights"
YARD = "binary_sensor.movement_backyard"


@dataclass
class ApiEnv:
    http: httpx.AsyncClient
    app: FastAPI
    fake: FakeHA
    store: StateStore

    def auth(self, token: str = PHONE_TOKEN) -> dict[str, str]:
        return {"Authorization": f"Bearer {token}"}


@dataclass
class LiveEnv:
    ws_url: str  # ws://127.0.0.1:PORT/ws
    app: FastAPI
    fake: FakeHA
    store: StateStore


def _services(app: FastAPI):
    return app.state.services


@pytest_asyncio.fixture(loop_scope="function")
async def api(fake_ha: FakeHA, config_dir):
    """REST client on the app via ASGITransport. Lifespan is entered by hand (ASGITransport skips it)."""
    app = create_app(make_settings(config_dir, fake_ha.http_url))
    async with app.router.lifespan_context(app):
        store = _services(app).store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=5, message="initial HA sync")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            yield ApiEnv(http=http, app=app, fake=fake_ha, store=store)


@pytest_asyncio.fixture(loop_scope="function")
async def live(fake_ha: FakeHA, config_dir):
    """The app served by real uvicorn (lifespan on) so /ws can be used with a websockets client."""
    app = create_app(make_settings(config_dir, fake_ha.http_url))
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, lifespan="on", log_level="warning", access_log=False))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        await wait_until(lambda: server.started, timeout=5, message="uvicorn start")
        store = _services(app).store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=5, message="initial HA sync")
        yield LiveEnv(ws_url=f"ws://127.0.0.1:{port}/ws", app=app, fake=fake_ha, store=store)
    finally:
        server.should_exit = True
        await asyncio.wait_for(task, 10)
        sock.close()


async def recv_json(ws, timeout: float = TIMEOUT) -> dict[str, Any]:
    return json.loads(await asyncio.wait_for(ws.recv(), timeout))


async def recv_until(ws, predicate, timeout: float = TIMEOUT) -> list[dict[str, Any]]:
    """Receive until a message matches ``predicate``; returns everything received, match last."""
    seen: list[dict[str, Any]] = []

    async def loop() -> None:
        while True:
            msg = await recv_json(ws, timeout)
            seen.append(msg)
            if predicate(msg):
                return

    await asyncio.wait_for(loop(), timeout)
    return seen


async def recv_until_all(ws, wanted: dict[str, Any], timeout: float = TIMEOUT) -> dict[str, dict[str, Any]]:
    """Receive until every named predicate has matched (in any order)."""
    found: dict[str, dict[str, Any]] = {}

    async def loop() -> None:
        while len(found) < len(wanted):
            msg = await recv_json(ws, timeout)
            for name, pred in wanted.items():
                if name not in found and pred(msg):
                    found[name] = msg

    await asyncio.wait_for(loop(), timeout)
    return found


# ---------------------------------------------------------------------------
# Auth and health
# ---------------------------------------------------------------------------

async def test_api_requires_token(api: ApiEnv):
    r = await api.http.get("/api/devices")
    assert r.status_code == 401
    assert r.headers.get("www-authenticate") == "Bearer"

    r = await api.http.get("/api/devices", headers={"Authorization": "Bearer not-a-token"})
    assert r.status_code == 401

    r = await api.http.post("/api/devices/bedroom.bed_light/actions/toggle")
    assert r.status_code == 401

    # Browsers that cannot set headers may pass the token as a query parameter.
    r = await api.http.get("/api/rooms", params={"token": PHONE_TOKEN})
    assert r.status_code == 200


async def test_health_is_public_and_reports_connection(api: ApiEnv):
    r = await api.http.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["ha_connected"] is True
    assert body["ha_version"] == api.fake.ha_version
    assert body["devices"] == len(ALIASES)
    assert body["ha_reconnects"] == 1
    assert body["calls_total"] == 0
    assert body["last_ha_event"] is not None
    assert VALID_TOKEN not in r.text  # the HA token never leaves the backend


async def test_latest_device_control_is_independent_of_the_global_log_page(api: ApiEnv):
    db = api.app.state.services.db
    await db.log_activity(source="schedule:night", alias="bedroom.bed_light", action="turn_off")
    for _ in range(52):
        await db.log_activity(source="user:other", alias="other", action="turn_on")
    await db.log_activity(kind="rename", source="user:other", alias="bedroom.bed_light", action="rename")
    query = "/api/activity?limit=1&device=bedroom.bed_light"
    assert (await api.http.get(query)).status_code == 401
    [latest] = (await api.http.get(query, headers=api.auth())).json()
    assert latest["source"] == "schedule:night" and latest["action"] == "turn_off"
    assert (await api.http.get("/api/activity?device=absent", headers=api.auth())).json() == []


async def test_responses_never_contain_ha_token(api: ApiEnv):
    for path in ("/api/devices", "/api/devices/living_room.ceiling", "/api/rooms", "/api/activity"):
        r = await api.http.get(path, headers=api.auth())
        assert r.status_code == 200, path
        assert VALID_TOKEN not in r.text, path


# ---------------------------------------------------------------------------
# Device model (PLAN 5.2)
# ---------------------------------------------------------------------------

async def test_devices_shape_per_capability_model(api: ApiEnv):
    r = await api.http.get("/api/devices", headers=api.auth())
    assert r.status_code == 200
    devices = r.json()
    assert set(devices) == set(ALIASES)

    common = {"alias", "name", "room", "type", "favorite", "icon", "options", "actions", "available", "last_changed", "pending"}
    for alias, dev in devices.items():
        assert common <= set(dev), alias
        assert dev["alias"] == alias
        assert dev["pending"] is False
        assert dev["available"] is True, alias
        assert dev["last_changed"].endswith("+00:00"), alias

    ceiling = devices["living_room.ceiling"]
    assert ceiling["type"] == "light"
    assert ceiling["on"] is True
    assert ceiling["brightness"] == round(180 * 100 / 255)
    assert ceiling["actions"] == ["turn_on", "turn_off", "toggle", "set_brightness", "set_color_temp"]
    assert "hs" in ceiling["color_modes"]

    bed = devices["bedroom.bed_light"]
    assert bed["on"] is False and bed["brightness"] is None
    assert bed["favorite"] is True
    assert bed["room"] == "bedroom"

    ac = devices["living_room.ac"]
    assert ac["type"] == "climate"
    assert ac["mode"] == "cool"
    assert ac["current_temp"] == 22.0
    assert ac["target_temp"] == 21
    assert ac["min_temp"] == 16 and ac["max_temp"] == 30  # from options.temp_range, not the entity
    assert "heat" in ac["modes"]
    assert ac["options"] == {"temp_range": [16, 30]}
    # heat/cool setpoint, range setpoint and fan mode: all supported by climate.hvac (943)
    assert ac["actions"] == ["set_mode", "set_target_temp", "set_target_temp_range", "set_fan_mode"]

    window = devices["kitchen.window"]
    assert window["type"] == "cover"
    # the demo kitchen window is closed and has no position attribute (HA 2025.1.4)
    assert window["position"] == 0 and window["moving"] is False and window["state"] == "closed"

    temp = devices["outside.temperature"]
    assert temp["type"] == "sensor"
    assert temp["value"] == 15.6 and temp["unit"] == "°C" and temp["device_class"] == "temperature"

    humidity = devices["outside.humidity"]
    assert humidity["value"] == 54.0 and humidity["unit"] == "%"

    assert devices["hall.decor"]["type"] == "switch" and devices["hall.decor"]["on"] is True
    assert devices["yard.motion"]["type"] == "binary_sensor"
    assert devices["yard.motion"]["active"] is False


async def test_single_device_and_unknown_device(api: ApiEnv):
    r = await api.http.get("/api/devices/living_room.ceiling", headers=api.auth())
    assert r.status_code == 200
    assert r.json()["alias"] == "living_room.ceiling"

    r = await api.http.get("/api/devices/nope.device", headers=api.auth())
    assert r.status_code == 404


async def test_rooms_are_sorted_by_order(api: ApiEnv):
    r = await api.http.get("/api/rooms", headers=api.auth())
    assert r.status_code == 200
    assert [room["id"] for room in r.json()] == ["living_room", "kitchen", "bedroom"]
    assert [room["order"] for room in r.json()] == [1, 2, 3]


# ---------------------------------------------------------------------------
# Actions
# ---------------------------------------------------------------------------

def _device(api: ApiEnv, alias: str) -> dict[str, Any]:
    state = api.store.device_state(alias)
    assert state is not None
    return state


async def test_toggle_action_changes_ha_and_is_logged(api: ApiEnv):
    r = await api.http.post("/api/devices/bedroom.bed_light/actions/toggle", headers=api.auth())
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True
    assert body["alias"] == "bedroom.bed_light" and body["action"] == "toggle"
    assert body["error"] is None
    assert body["context_id"]

    assert api.fake.state_of(BED)["state"] == "on"
    await wait_until(lambda: _device(api, "bedroom.bed_light")["on"] is True, message="device on")
    # the state diff carries the same context id the action returned
    assert api.store.get_raw(BED).context_id == body["context_id"]

    activity = (await api.http.get("/api/activity", headers=api.auth())).json()
    entry = activity[0]
    assert entry["alias"] == "bedroom.bed_light"
    assert entry["action"] == "toggle"
    assert entry["source"] == "user:phone"
    assert entry["ok"] is True
    assert entry["context_id"] == body["context_id"]


async def test_set_brightness_action(api: ApiEnv):
    r = await api.http.post(
        "/api/devices/living_room.ceiling/actions/set_brightness", json={"brightness": 60}, headers=api.auth()
    )
    assert r.status_code == 200
    assert r.json()["ok"] is True

    # 60% on the HA side is brightness 153 (of 255)
    await wait_until(lambda: api.fake.state_of(CEILING)["attributes"]["brightness"] == 153, message="fake brightness")
    await wait_until(lambda: _device(api, "living_room.ceiling")["brightness"] == 60, message="device brightness")


async def test_set_brightness_zero_turns_light_off(api: ApiEnv):
    r = await api.http.post(
        "/api/devices/living_room.ceiling/actions/set_brightness", json={"brightness": 0}, headers=api.auth()
    )
    assert r.status_code == 200
    await wait_until(lambda: _device(api, "living_room.ceiling")["on"] is False, message="light off")
    assert _device(api, "living_room.ceiling")["brightness"] is None


@pytest.mark.parametrize(
    "alias, action, body, status, code",
    [
        ("nope.device", "toggle", None, 404, "unknown_device"),
        ("living_room.ceiling", "explode", None, 400, "unknown_action"),
        ("living_room.ceiling", "set_brightness", {"brightness": 250}, 400, "invalid_params"),
        ("living_room.ceiling", "set_brightness", {"brightness": "bright"}, 400, "invalid_params"),
        ("living_room.ceiling", "set_brightness", None, 400, "invalid_params"),
        ("living_room.ac", "set_target_temp", {"temperature": 99}, 400, "invalid_params"),
    ],
)
async def test_action_validation_errors(api: ApiEnv, alias, action, body, status, code):
    calls_before = len(api.fake.received_messages("call_service"))
    r = await api.http.post(f"/api/devices/{alias}/actions/{action}", json=body, headers=api.auth())
    assert r.status_code == status
    payload = r.json()
    assert payload["ok"] is False
    assert payload["error"] == code
    # validation failures never reach HA
    assert len(api.fake.received_messages("call_service")) == calls_before


async def test_ha_error_result_gives_502(api: ApiEnv):
    api.fake.fail_call_service("boom", code="home_assistant_error", times=1)
    r = await api.http.post("/api/devices/living_room.ceiling/actions/toggle", headers=api.auth())
    assert r.status_code == 502
    payload = r.json()
    assert payload["ok"] is False and payload["error"] == "ha_error"
    assert "boom" in payload["message"]
    assert api.fake.state_of(CEILING)["state"] == "on"  # nothing changed

    activity = (await api.http.get("/api/activity", headers=api.auth())).json()
    assert activity[0]["ok"] is False and activity[0]["error"] == "ha_error"


async def test_slow_ha_gives_504(api: ApiEnv):
    # ha_call_timeout is 0.5s in the test settings; HA answers after 2s.
    api.fake.set_response_delay(2.0, ["call_service"])
    r = await api.http.post("/api/devices/living_room.ceiling/actions/toggle", headers=api.auth())
    api.fake.set_response_delay(0)
    assert r.status_code == 504
    payload = r.json()
    assert payload["ok"] is False and payload["error"] == "timeout"


async def test_device_history_parses_fake_ha_history(api: ApiEnv):
    """The route's parser must accept the fake's history/history_during_period shape."""
    r = await api.http.get("/api/devices/outside.temperature/history", params={"hours": 24}, headers=api.auth())
    assert r.status_code == 200
    body = r.json()
    assert body["alias"] == "outside.temperature" and body["hours"] == 24
    points = body["points"]
    assert len(points) >= 90  # 15-minute readings over 24h, under the 240-point downsample cap
    assert all(isinstance(p["t"], float) and isinstance(p["v"], float) for p in points)
    assert [p["t"] for p in points] == sorted(p["t"] for p in points)

    r = await api.http.get("/api/devices/living_room.ceiling/history", headers=api.auth())
    assert r.status_code == 200
    # a non-numeric entity falls back to [{t, s}] points; the current state is the last one
    assert r.json()["points"][-1]["s"] == "on"

    r = await api.http.get("/api/devices/outside.temperature/history", params={"hours": 0}, headers=api.auth())
    assert r.status_code == 422  # hours must be > 0


async def test_ha_down_gives_503(api: ApiEnv):
    api.fake.set_accepting_connections(False)
    await api.fake.drop_all_connections()
    await wait_until(lambda: not api.store.ha_connected, message="backend notices HA is gone")

    r = await api.http.post("/api/devices/living_room.ceiling/actions/toggle", headers=api.auth())
    assert r.status_code == 503
    assert r.json()["error"] == "ha_unavailable"

    api.fake.set_accepting_connections(True)
    await wait_until(lambda: api.store.ha_connected, timeout=5, message="reconnect")


# ---------------------------------------------------------------------------
# /ws
# ---------------------------------------------------------------------------

async def test_ws_rejects_missing_token(live: LiveEnv):
    with pytest.raises(InvalidStatus) as info:
        async with connect(live.ws_url, open_timeout=TIMEOUT):
            pass
    assert info.value.response.status_code == 403


async def test_ws_snapshot_with_query_token(live: LiveEnv):
    async with connect(f"{live.ws_url}?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
        snap = await recv_json(ws)
    assert snap["type"] == "snapshot"
    assert snap["ha_connected"] is True
    assert set(snap["devices"]) == set(ALIASES)
    assert [room["id"] for room in snap["rooms"]] == ["living_room", "kitchen", "bedroom"]
    assert snap["devices"]["living_room.ceiling"]["on"] is True


async def test_ws_snapshot_with_header_token_and_ping(live: LiveEnv):
    async with connect(
        live.ws_url, additional_headers={"Authorization": f"Bearer {PHONE_TOKEN}"}, open_timeout=TIMEOUT
    ) as ws:
        assert (await recv_json(ws))["type"] == "snapshot"
        await ws.send(json.dumps({"type": "ping"}))
        assert await recv_json(ws) == {"type": "pong"}


async def test_ws_device_update_on_physical_change(live: LiveEnv):
    async with connect(f"{live.ws_url}?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
        snap = await recv_json(ws)
        assert snap["devices"]["yard.motion"]["active"] is False

        await live.fake.set_state(YARD, "on")
        seen = await recv_until(ws, lambda m: m.get("type") == "device_update" and m.get("alias") == "yard.motion")

    update = seen[-1]
    assert update["type"] == "device_update"
    assert update["alias"] == "yard.motion"
    assert update["state"]["active"] is True
    assert update["state"]["available"] is True


async def test_ws_action_gives_action_result_and_device_update(live: LiveEnv):
    async with connect(
        live.ws_url, additional_headers={"Authorization": f"Bearer {PHONE_TOKEN}"}, open_timeout=TIMEOUT
    ) as ws:
        await recv_json(ws)  # snapshot
        await ws.send(
            json.dumps(
                {"type": "action", "request_id": "r1", "alias": "living_room.ceiling", "action": "toggle", "params": {}}
            )
        )
        # action_result, device_update and the activity broadcast may arrive in any order.
        found = await recv_until_all(
            ws,
            {
                "result": lambda m: m.get("type") == "action_result" and m.get("request_id") == "r1",
                "device": lambda m: m.get("type") == "device_update"
                and m.get("alias") == "living_room.ceiling"
                and m["state"]["on"] is False,
                "activity": lambda m: m.get("type") == "activity" and m["item"]["action"] == "toggle",
            },
        )

    result = found["result"]
    assert result["ok"] is True
    assert result["error"] is None
    assert result["superseded"] is False
    assert found["activity"]["item"]["source"] == "user:phone"


async def test_ws_action_errors_are_reported_on_the_socket(live: LiveEnv):
    async with connect(
        live.ws_url, additional_headers={"Authorization": f"Bearer {PHONE_TOKEN}"}, open_timeout=TIMEOUT
    ) as ws:
        await recv_json(ws)
        await ws.send(json.dumps({"type": "action", "request_id": "r2", "alias": "nope.device", "action": "toggle"}))
        found = await recv_until_all(
            ws, {"result": lambda m: m.get("type") == "action_result" and m.get("request_id") == "r2"}
        )
        assert found["result"]["ok"] is False
        assert found["result"]["error"] == "unknown_device"

        # A truthy non-object is rejected; falsy values such as [] are silently treated as {}.
        await ws.send(json.dumps({"type": "action", "request_id": "r3", "alias": "living_room.ceiling", "action": "toggle", "params": "nope"}))
        found = await recv_until_all(
            ws, {"result": lambda m: m.get("type") == "action_result" and m.get("request_id") == "r3"}
        )
        assert found["result"]["error"] == "invalid_params"

        await ws.send(json.dumps({"type": "bogus", "request_id": "r4"}))
        found = await recv_until_all(ws, {"error": lambda m: m.get("type") == "error"})
        assert found["error"]["error"] == "unknown_message_type"
        assert found["error"]["request_id"] == "r4"


@pytest.mark.parametrize("params", [[], 0, False, ""], ids=["empty-list", "zero", "false", "empty-string"])
async def test_ws_falsy_non_object_params_are_invalid_params(live: LiveEnv, params):
    """BACKEND BUG expected: ws.py run_action does `req.get("params") or {}`, so falsy
    non-object params are silently treated as {} and the toggle is sent to HA."""
    async with connect(
        live.ws_url, additional_headers={"Authorization": f"Bearer {PHONE_TOKEN}"}, open_timeout=TIMEOUT
    ) as ws:
        await recv_json(ws)  # snapshot
        await ws.send(
            json.dumps(
                {"type": "action", "request_id": "r5", "alias": "living_room.ceiling", "action": "toggle", "params": params}
            )
        )
        found = await recv_until_all(
            ws, {"result": lambda m: m.get("type") == "action_result" and m.get("request_id") == "r5"}
        )
    assert found["result"]["ok"] is False
    assert found["result"]["error"] == "invalid_params"
    assert live.fake.received_messages("call_service") == []


async def test_read_only_deployment_check_requires_healthy_ha_and_a_fresh_snapshot(live: LiveEnv):
    host = live.ws_url.split("/")[2]
    assert await check_proxy(PHONE_TOKEN, host) == len(ALIASES)
    with pytest.raises(InvalidStatus):
        await check_proxy("invalid", host)
    live.fake.set_accepting_connections(False)
    await live.fake.drop_all_connections()
    await wait_until(lambda: not live.store.ha_connected)
    with pytest.raises(RuntimeError, match="HA is disconnected"):
        await check_proxy(PHONE_TOKEN, host)
    assert not live.fake.received_messages("call_service")
    live.fake.set_accepting_connections(True)
    await wait_until(lambda: live.store.ha_connected, timeout=6)
    assert await check_proxy(PHONE_TOKEN, host) == len(ALIASES)


async def test_ws_broadcasts_ha_disconnect_and_reconnect(live: LiveEnv):
    async with connect(f"{live.ws_url}?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
        assert (await recv_json(ws))["ha_connected"] is True

        await live.fake.drop_all_connections()
        down = await recv_until(ws, lambda m: m.get("type") == "connection")
        assert down[-1] == {"type": "connection", "ha_connected": False}

        up = await recv_until(ws, lambda m: m.get("type") == "connection" and m.get("ha_connected") is True, timeout=5)
        assert up[-1]["ha_connected"] is True
