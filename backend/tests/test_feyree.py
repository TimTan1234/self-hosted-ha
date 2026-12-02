"""Feyree EV charger driver (app/drivers/feyree.py) through the whole app, against FakeCharger.

Each test builds the app with ``running()``: REST, /ws, automation engine and the driver. HA is FakeHA
(the driver shares the state store with it). The charger is ``fake_feyree.FakeCharger`` on 127.0.0.1.
The last test starts the real charger (MOCK_MODE) from /workspace/feyree-ev-charger; it runs only with
``FEYREE_E2E=1`` and never writes into that repository.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import socket
import subprocess
import sys
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
import pytest
import pytest_asyncio
import uvicorn
from fastapi import FastAPI
from websockets.asyncio.client import connect
from websockets.exceptions import InvalidStatus

import app.drivers.feyree as feyree_module
from app.main import create_app
from fake_feyree import CHARGER_TOKEN, FakeCharger
from fake_ha import FakeHA
from support import DEVICES_YAML, PHONE_TOKEN, make_settings, wait_until, write_config

TIMEOUT = 5.0
CHARGER = "garage.charger"
CHARGER_ENT = "ev_charger.feyree"
CAR = "garage.car"
CAR_ENT = "vehicle.feyree"
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}
SPECIAL_TOKEN = "tok en&x=1+/#"
CHARGER_BACKEND = Path("/workspace/feyree-ev-charger/backend")

FEYREE_YAML = DEVICES_YAML + """\
  garage.charger:
    entity: ev_charger.feyree
    name: Charger
    type: ev_charger
    source: feyree
  garage.car:
    entity: vehicle.feyree
    name: Car
    type: vehicle
    source: feyree
"""

RULE_TEMPLATE = """\
from app.automations import on_state


@on_state("garage.charger", attr="status", to="charging", for_=0.5)
async def {name}(ctx):
    pass
"""

PLAIN_RULE_TEMPLATE = """\
from app.automations import on_state


@on_state("garage.charger", to="charging")
async def {name}(ctx):
    pass
"""


@dataclass
class Env:
    http: httpx.AsyncClient
    app: FastAPI
    fake: FakeHA
    charger: FakeCharger | None

    @property
    def services(self):
        return self.app.state.services

    @property
    def store(self):
        return self.services.store

    @property
    def driver(self):
        return self.services.client.feyree

    def device(self, alias: str) -> dict[str, Any]:
        return self.store.device_state(alias) or {}

    async def act(self, alias: str, action: str, params: dict[str, Any] | None = None) -> httpx.Response:
        return await self.http.post(f"/api/devices/{alias}/actions/{action}", json=params, headers=AUTH)


@asynccontextmanager
async def running(config_dir, fake: FakeHA, charger: FakeCharger | None = None, *, feyree_url: str | None = "",
                  token: str = CHARGER_TOKEN, **overrides: Any):
    """App with HA = ``fake`` and the Feyree driver aimed at ``feyree_url`` (default: ``charger``)."""
    if feyree_url == "" and charger is not None:
        feyree_url = charger.http_url
    values: dict[str, Any] = dict(
        feyree_url=feyree_url or "", feyree_token=token, feyree_call_timeout=3.0,
        feyree_backoff_base=0.2, feyree_backoff_max=1.0,
    )
    values.update(overrides)
    app = create_app(make_settings(config_dir, fake.http_url, **values))
    async with app.router.lifespan_context(app):
        store = app.state.services.store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="HA sync")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            yield Env(http=http, app=app, fake=fake, charger=charger)


async def wait_available(env: Env, alias: str, want: bool = True, timeout: float = TIMEOUT) -> None:
    await wait_until(lambda: bool(env.device(alias).get("available")) is want, timeout=timeout,
                     message=f"{alias} available={want}")


def capture(env: Env, entity_id: str) -> list[dict[str, Any]]:
    seen: list[dict[str, Any]] = []
    env.services.bus.subscribe("state_changed", lambda p: seen.append(p) if p["entity_id"] == entity_id else None)
    return seen


@asynccontextmanager
async def live(app: FastAPI):
    """The app on a real uvicorn port (lifespan stays with the caller); yields the /ws URL."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    server = uvicorn.Server(uvicorn.Config(app, lifespan="off", log_level="warning", access_log=False))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        await wait_until(lambda: server.started, timeout=5, message="uvicorn start")
        yield f"ws://127.0.0.1:{sock.getsockname()[1]}/ws?token={PHONE_TOKEN}"
    finally:
        server.should_exit = True
        await asyncio.wait_for(task, 10)
        sock.close()


async def ws_action(url: str, alias: str, action: str, params: dict[str, Any]) -> dict[str, Any]:
    async with connect(url, open_timeout=TIMEOUT) as ws:
        await ws.send(json.dumps({"type": "action", "request_id": "r1", "alias": alias, "action": action,
                                  "params": params}))
        while True:
            msg = json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))
            if msg.get("type") == "action_result":
                return msg


@pytest.fixture
def feyree_config(tmp_path):
    cfg = write_config(tmp_path)
    (cfg / "devices.yaml").write_text(FEYREE_YAML, encoding="utf-8")
    return cfg


@pytest_asyncio.fixture(loop_scope="function")
async def charger():
    fc = FakeCharger()
    await fc.start()
    yield fc
    await fc.stop()


# ============================================================================ 1. snapshot and state mapping
async def test_devices_are_available_after_the_snapshot(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        await wait_available(env, CAR)
        r = await env.http.get(f"/api/devices/{CHARGER}", headers=AUTH)
        body = r.json()
        assert body["available"] is True and body["status"] == "plugged_in"
        assert body["actions"] == ["start", "stop", "set_current", "schedule", "cancel_schedule", "set_duration_limit"]


async def test_charger_state_fields_map_from_state_events(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        schedule = {"active": True, "start_at": "22:00", "source": "user:phone"}
        charger.push_state(status="charging", power_kw=7.2, current_a=16, session_energy_kwh=3.4,
                           charge_duration_s=600, schedule=schedule, faults=["overtemp"])
        await wait_until(lambda: env.device(CHARGER).get("status") == "charging", timeout=TIMEOUT, message="charging")
        body = (await env.http.get(f"/api/devices/{CHARGER}", headers=AUTH)).json()
        assert body["available"] is True
        assert (body["power_kw"], body["current_a"], body["session_energy_kwh"], body["charge_duration_s"]) == (7.2, 16, 3.4, 600)
        assert body["schedule"] == schedule and body["faults"] == ["overtemp"]


async def test_offline_charger_and_disabled_vehicle_are_unavailable(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        await wait_available(env, CAR)
        charger.push_state(connected=False)
        await wait_available(env, CHARGER, want=False)
        charger.push_state(connected=True)
        await wait_available(env, CHARGER)
        charger.push_vehicle(enabled=False)
        await wait_available(env, CAR, want=False)
        charger.push_vehicle(enabled=True)
        await wait_available(env, CAR)


async def test_vehicle_soc_range_target_and_charging_values(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CAR)
        car = env.device(CAR)
        assert (car["soc"], car["range_km"], car["target_soc"], car["charging"]) == (62, 210, 80, False)

        charger.push_vehicle(reading={"soc": 70, "range_km": 230, "charging": "charging"})
        await wait_until(lambda: env.device(CAR).get("charging") is True, timeout=TIMEOUT, message="charging True")
        assert env.device(CAR)["soc"] == 70

        # unknown charging status: still available, charging is None
        charger.push_vehicle(reading={"soc": 55, "range_km": 180, "charging": "unknown"})
        await wait_until(lambda: env.device(CAR).get("soc") == 55, timeout=TIMEOUT, message="soc 55")
        assert env.device(CAR)["available"] is True and env.device(CAR)["charging"] is None

        # a reading without soc is not usable
        charger.push_vehicle(reading={"range_km": 100, "charging": "charging"})
        await wait_available(env, CAR, want=False)


# ============================================================================ 2. actions -> HTTP
ACTION_CASES = [
    (CHARGER, "start", None, "POST", "/api/charge/start", None),
    (CHARGER, "stop", None, "POST", "/api/charge/stop", None),
    (CHARGER, "set_current", {"current_a": 16}, "POST", "/api/charge/current", {"amps": 16}),
    (CHARGER, "schedule", {"delay_minutes": 90}, "POST", "/api/charge/schedule", {"delay_minutes": 90}),
    (CHARGER, "cancel_schedule", None, "DELETE", "/api/charge/schedule", None),
    (CHARGER, "set_duration_limit", {"hours": 6}, "POST", "/api/charge/duration-limit", {"hours": 6}),
    (CAR, "set_target_soc", {"target_soc": 80}, "PUT", "/api/vehicle/target", {"target_soc": 80}),
    (CAR, "set_target_soc", {"target_soc": None}, "PUT", "/api/vehicle/target", {"target_soc": None}),
]


@pytest.mark.parametrize(
    "alias, action, params, method, path, body", ACTION_CASES,
    ids=[f"{i}-{c[1]}" for i, c in enumerate(ACTION_CASES)],
)
async def test_action_hits_the_matching_method_path_and_body(
    feyree_config, fake_ha: FakeHA, charger: FakeCharger, alias, action, params, method, path, body,
):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, alias)
        r = await env.act(alias, action, params)
        assert r.status_code == 200, r.text
        assert r.json()["ok"] is True
        assert len(charger.requests) == 1
        req = charger.requests[0]
        assert (req.method, req.path, req.body, req.authorized) == (method, path, body, True)


async def test_invalid_params_are_rejected_before_any_http_call(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        await wait_available(env, CAR)
        for alias, action, params in [
            (CAR, "set_target_soc", {"target_soc": 20}),
            (CHARGER, "set_current", {"current_a": 0}),
            (CHARGER, "schedule", {"delay_minutes": 1441}),
            (CHARGER, "set_duration_limit", {"hours": 25}),
        ]:
            r = await env.act(alias, action, params)
            assert r.status_code == 400 and r.json()["error"] == "invalid_params", r.text
        assert charger.requests == []


# ============================================================================ 3. error codes
ERROR_CASES = [
    (429, "rate_limited", 429),
    (400, "invalid_params", 400),
    (422, "invalid_params", 400),
    (503, "driver_unavailable", 503),
    (500, "driver_error", 502),
]


@pytest.mark.parametrize("status, code, http", ERROR_CASES, ids=[f"{c[0]}-{c[1]}" for c in ERROR_CASES])
async def test_charger_error_status_maps_to_action_code(feyree_config, fake_ha: FakeHA, charger: FakeCharger,
                                                        status, code, http):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        charger.fail_next("POST", "/api/charge/current", status, detail="relay debounce", times=1)
        r = await env.act(CHARGER, "set_current", {"current_a": 16})
        assert r.status_code == http, r.text
        body = r.json()
        assert body["ok"] is False and body["error"] == code and body["message"] == "relay debounce"


async def test_ws_action_result_carries_the_same_rate_limit_code(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env, live(env.app) as url:
        await wait_available(env, CHARGER)
        charger.fail_next("POST", "/api/charge/current", 429, detail="relay debounce", times=1)
        res = await ws_action(url, CHARGER, "set_current", {"current_a": 16})
        assert res["ok"] is False and res["error"] == "rate_limited" and res["message"] == "relay debounce"


async def test_charger_200_with_non_json_body_is_driver_error(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        charger.reply_text_next("POST", "/api/charge/current", "<html>maintenance</html>", times=1)
        r = await env.act(CHARGER, "set_current", {"current_a": 16})
        assert r.status_code == 502, r.text
        assert r.json()["ok"] is False and r.json()["error"] == "driver_error"


async def test_unreachable_charger_is_driver_unavailable(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        await charger.stop()
        await wait_available(env, CHARGER, want=False)
        r = await env.act(CHARGER, "start")
        assert r.status_code == 503 and r.json()["error"] == "driver_unavailable"


async def test_charger_ws_accepts_the_bearer_header_or_query_token(charger: FakeCharger):
    """Service rule (token_is_valid): the Bearer header when present, else ?token=; a wrong header is refused."""
    url = charger.http_url.replace("http", "ws", 1) + "/ws"
    async with connect(url, additional_headers={"Authorization": f"Bearer {CHARGER_TOKEN}"}, open_timeout=TIMEOUT) as ws:
        assert json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))["type"] == "snapshot"
    async with connect(f"{url}?token={CHARGER_TOKEN}", open_timeout=TIMEOUT) as ws:
        assert json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))["type"] == "snapshot"
    for refused_url, headers in (
        (url, {"Authorization": "Bearer not-the-charger-token"}),
        (f"{url}?token={CHARGER_TOKEN}", {"Authorization": "Bearer not-the-charger-token"}),
        (url, None),
    ):
        with pytest.raises(InvalidStatus) as refused:
            async with connect(refused_url, additional_headers=headers, open_timeout=TIMEOUT):
                pass
        assert refused.value.response.status_code == 403


async def test_wrong_token_is_refused_and_retried_with_growing_backoff(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger, token="not-the-charger-token") as env:
        await asyncio.sleep(1.5)  # fixed observation window: backoff 0.2 s doubling, capped at 1 s
        accepted = [ok for _, ok in charger.ws_attempts]
        assert accepted and not any(accepted)
        assert 2 <= len(accepted) <= 5, f"{len(accepted)} handshakes in 1.5 s: no backoff?"
        times = [t for t, _ in charger.ws_attempts]
        gaps = [b - a for a, b in zip(times, times[1:])]
        assert len(gaps) < 2 or gaps[1] > gaps[0]
        assert env.driver.connected is False and "403" in (env.driver.last_error or "")
        await wait_available(env, CHARGER, want=False)
        r = await env.act(CHARGER, "set_current", {"current_a": 16})
        assert r.status_code == 502 and r.json()["error"] == "driver_error"
        assert "invalid or missing API token" in r.json()["message"]


# ============================================================================ 4. connection lifecycle
async def test_drop_marks_unavailable_and_reconnect_applies_the_new_snapshot(feyree_config, fake_ha: FakeHA,
                                                                             charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        await wait_available(env, CAR)
        charger.state["status"] = "charging"  # changed on the charger, not pushed: only the snapshot carries it
        charger.drop_ws()
        await wait_available(env, CHARGER, want=False)
        await wait_available(env, CAR, want=False)
        await wait_available(env, CHARGER)
        assert env.device(CHARGER)["status"] == "charging" and env.driver.connected


async def test_no_snapshot_within_timeout_drops_the_session_and_retries(feyree_config, fake_ha: FakeHA,
                                                                        charger: FakeCharger, monkeypatch):
    monkeypatch.setattr(feyree_module, "SNAPSHOT_TIMEOUT_S", 0.2)
    charger.send_snapshot = False
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_until(lambda: len(charger.ws_attempts) >= 3, timeout=TIMEOUT, message="retries")
        assert env.device(CHARGER).get("available") is not True
        assert "TimeoutError" in (env.driver.last_error or "")
        charger.send_snapshot = True
        await wait_available(env, CHARGER)


async def test_backoff_resets_only_after_a_healthy_session(feyree_config, fake_ha: FakeHA, charger: FakeCharger,
                                                           monkeypatch):
    monkeypatch.setattr(feyree_module, "SNAPSHOT_TIMEOUT_S", 0.2)
    monkeypatch.setattr(feyree_module, "HEALTHY_AFTER_S", 0.5)
    charger.send_snapshot = False
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_until(lambda: len(charger.ws_attempts) >= 4, timeout=TIMEOUT, message="failed attempts")

        # flapping: snapshot, then drop well before HEALTHY_AFTER_S: the next delay stays long (capped 1 s)
        charger.send_snapshot = True
        await wait_available(env, CHARGER)
        charger.drop_ws()
        dropped, seen = asyncio.get_running_loop().time(), len(charger.ws_attempts)
        await wait_until(lambda: len(charger.ws_attempts) > seen, timeout=TIMEOUT, message="reconnect after flap")
        assert charger.ws_attempts[seen][0] - dropped > 0.6, "backoff reset after a short session"

        # healthy: stays up past HEALTHY_AFTER_S, then the next delay starts from the base again
        await wait_available(env, CHARGER)
        await asyncio.sleep(0.7)
        charger.drop_ws()
        dropped, seen = asyncio.get_running_loop().time(), len(charger.ws_attempts)
        await wait_until(lambda: len(charger.ws_attempts) > seen, timeout=TIMEOUT, message="reconnect after healthy")
        assert charger.ws_attempts[seen][0] - dropped < 0.5, "backoff not reset after a healthy session"


async def test_token_with_space_and_ampersand_connects_and_stays_out_of_logs(feyree_config, fake_ha: FakeHA,
                                                                             caplog):
    caplog.set_level(logging.INFO)
    charger = FakeCharger(token=SPECIAL_TOKEN)
    await charger.start()
    try:
        async with running(feyree_config, fake_ha, charger, token=SPECIAL_TOKEN) as env:
            await wait_available(env, CHARGER)
            r = await env.act(CHARGER, "set_current", {"current_a": 16})
            assert r.status_code == 200, r.text
            assert charger.ws_attempts and all(ok for _, ok in charger.ws_attempts)
            assert charger.recorded("POST", "/api/charge/current")[0].authorized
            assert env.driver.last_error is None
            assert SPECIAL_TOKEN not in caplog.text and quote(SPECIAL_TOKEN, safe="") not in caplog.text
    finally:
        await charger.stop()


async def test_connect_failure_text_is_redacted_in_last_error_and_logs(feyree_config, fake_ha: FakeHA, caplog,
                                                                       monkeypatch):
    caplog.set_level(logging.INFO)

    def refused(url, **_: Any):
        authorization = _["additional_headers"]["Authorization"]
        raise OSError(f"connect refused: {url} ({authorization})")

    monkeypatch.setattr(feyree_module, "connect", refused)
    async with running(feyree_config, fake_ha, None, feyree_url="http://127.0.0.1:9", token=SPECIAL_TOKEN) as env:
        await wait_until(lambda: env.driver.last_error is not None, timeout=TIMEOUT, message="failure recorded")
        quoted = quote(SPECIAL_TOKEN, safe="")
        assert "OSError" in env.driver.last_error and "***" in env.driver.last_error
        assert SPECIAL_TOKEN not in env.driver.last_error and quoted not in env.driver.last_error
        assert "connect refused" in caplog.text
        assert SPECIAL_TOKEN not in caplog.text and quoted not in caplog.text


# ============================================================================ 5. HA and Feyree side by side
async def test_ha_reconnect_snapshot_does_not_touch_feyree_entities(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        before = env.store.get_raw(CHARGER_ENT)
        await fake_ha.drop_all_connections()
        await wait_until(lambda: not env.store.ha_connected, timeout=TIMEOUT, message="HA down")
        assert env.device(CHARGER)["available"] is True and env.store.feyree_connected
        await wait_until(lambda: env.store.ha_connected, timeout=10, message="HA back")  # its full snapshot applied
        assert env.device(CHARGER)["available"] is True and env.device(CAR)["available"] is True
        assert env.store.get_raw(CHARGER_ENT).state == before.state
        assert env.store.feyree_connected


async def test_feyree_disabled_keeps_ha_devices_and_routes_ha_calls_to_ha(feyree_config, fake_ha: FakeHA):
    async with running(feyree_config, fake_ha, None, feyree_url="") as env:
        assert env.services.client.feyree is None
        await wait_until(lambda: env.store.raw_states(), timeout=TIMEOUT, message="HA states")
        assert env.device(CHARGER)["available"] is False and env.device(CAR)["available"] is False
        r = await env.act(CHARGER, "start")
        assert r.status_code == 503 and r.json()["error"] == "driver_unavailable"

        r = await env.act("living_room.ceiling", "turn_off")
        assert r.status_code == 200, r.text
        await wait_until(lambda: fake_ha.state_of("light.ceiling_lights")["state"] == "off", timeout=TIMEOUT,
                         message="HA light off")


# ============================================================================ 6. origin attribution
async def test_change_after_a_hub_call_is_attributed_then_expires_after_the_grace_window(
    feyree_config, fake_ha: FakeHA, charger: FakeCharger,
):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        events = capture(env, CHARGER_ENT)
        r = await env.act(CHARGER, "start")
        assert r.status_code == 200
        charger.push_state(status="charging", current_a=16)
        await wait_until(lambda: any(e["new_state"].state == "charging" for e in events), timeout=TIMEOUT, message="in-window")
        assert [e["origin"] for e in events if e["new_state"].state == "charging"] == ["user:phone"]

        await asyncio.sleep(2.5)  # STAMP_GRACE_S is 2 s
        charger.push_state(current_a=8)
        await wait_until(lambda: any(e["new_state"].attributes.get("current_a") == 8 for e in events),
                         timeout=TIMEOUT, message="after grace")
        assert [e["origin"] for e in events if e["new_state"].attributes.get("current_a") == 8] == [None]


async def test_rule_call_is_attributed_to_the_rule(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        events = capture(env, CHARGER_ENT)
        res = await env.services.actions.execute(CHARGER, "set_current", {"current_a": 10}, source="rule:night_mode")
        assert res.ok
        charger.push_state(current_a=10)
        await wait_until(lambda: any(e["new_state"].attributes.get("current_a") == 10 for e in events),
                         timeout=TIMEOUT, message="rule change")
        assert [e["origin"] for e in events if e["new_state"].attributes.get("current_a") == 10] == ["rule:night_mode"]


async def test_overlapping_calls_leave_the_change_unattributed(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        events = capture(env, CHARGER_ENT)
        charger.delay_next("POST", "/api/charge/current", 1.0)
        slow = asyncio.create_task(env.services.actions.execute(CHARGER, "set_current", {"current_a": 12}, source="user:phone"))
        await wait_until(lambda: charger.recorded("POST", "/api/charge/current"), timeout=TIMEOUT, message="slow call sent")
        fast = await env.services.actions.execute(CHARGER, "start", {}, source="user:phone")
        assert fast.ok
        charger.push_state(current_a=12)  # two live calls on the charger: no single owner
        await wait_until(lambda: any(e["new_state"].attributes.get("current_a") == 12 for e in events),
                         timeout=TIMEOUT, message="overlap change")
        assert [e["origin"] for e in events if e["new_state"].attributes.get("current_a") == 12] == [None]
        assert (await asyncio.wait_for(slow, TIMEOUT)).ok


async def test_failed_call_does_not_clear_the_stamp_of_another_call(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        events = capture(env, CHARGER_ENT)
        charger.delay_next("POST", "/api/charge/current", 1.0)
        slow = asyncio.create_task(env.services.actions.execute(CHARGER, "set_current", {"current_a": 12}, source="rule:night_mode"))
        await wait_until(lambda: charger.recorded("POST", "/api/charge/current"), timeout=TIMEOUT, message="slow call sent")
        charger.fail_next("POST", "/api/charge/start", 429, detail="relay debounce")
        failed = await env.services.actions.execute(CHARGER, "start", {}, source="user:phone")
        assert failed.error == "rate_limited"
        charger.push_state(current_a=11)  # only the slow call is live now
        await wait_until(lambda: any(e["new_state"].attributes.get("current_a") == 11 for e in events),
                         timeout=TIMEOUT, message="single owner change")
        assert [e["origin"] for e in events if e["new_state"].attributes.get("current_a") == 11] == ["rule:night_mode"]
        await asyncio.wait_for(slow, TIMEOUT)


async def test_snapshot_after_a_reconnect_is_never_attributed(feyree_config, fake_ha: FakeHA, charger: FakeCharger):
    async with running(feyree_config, fake_ha, charger) as env:
        await wait_available(env, CHARGER)
        res = await env.services.actions.execute(CHARGER, "start", {}, source="user:phone")  # stamp still in grace
        assert res.ok
        events = capture(env, CHARGER_ENT)
        charger.state["current_a"] = 9  # changed on the charger; the reconnect snapshot delivers it
        charger.drop_ws()
        await wait_until(lambda: any(e["sync"] and e["new_state"] is not None and e["new_state"].attributes.get("current_a") == 9
                                     for e in events), timeout=10, message="reconnect snapshot")
        assert all(e["origin"] is None for e in events)


# ============================================================================ 7. for_ timers across the two links
def write_rule(tmp_path: Path, file_stem: str, rule_name: str, template: str = RULE_TEMPLATE) -> Path:
    rules = tmp_path / f"rules_{file_stem}"
    rules.mkdir()
    (rules / f"{file_stem}.py").write_text(template.format(name=rule_name), encoding="utf-8")
    return rules


async def test_on_state_without_attr_fires_on_an_ev_charger_status(feyree_config, fake_ha: FakeHA, charger: FakeCharger,
                                                                  tmp_path):
    rules = write_rule(tmp_path, "ev_plain_state", "plain_status_rule", PLAIN_RULE_TEMPLATE)
    async with running(feyree_config, fake_ha, charger, automations_dir=rules) as env:
        await wait_available(env, CHARGER)
        rt = env.services.automations.runtimes["plain_status_rule"]
        charger.push_state(status="charging")
        await wait_until(lambda: rt.run_count == 1, timeout=3, message="state rule fired")


async def test_for_timer_fires_while_ha_is_down_if_the_charger_is_connected(feyree_config, fake_ha: FakeHA,
                                                                            charger: FakeCharger, tmp_path):
    rules = write_rule(tmp_path, "ev_timer_ha_down", "charging_ha_down")
    async with running(feyree_config, fake_ha, charger, automations_dir=rules) as env:
        await wait_available(env, CHARGER)
        rt = env.services.automations.runtimes["charging_ha_down"]
        fake_ha.set_accepting_connections(False)
        await fake_ha.drop_all_connections()
        await wait_until(lambda: not env.store.ha_connected, timeout=TIMEOUT, message="HA down")
        charger.push_state(status="charging")
        await wait_until(lambda: rt.run_count == 1, timeout=TIMEOUT, message="for_ fired")
        fake_ha.set_accepting_connections(True)


async def test_for_timer_is_cancelled_by_a_charger_drop_and_fires_after_its_snapshot(feyree_config, fake_ha: FakeHA,
                                                                                     charger: FakeCharger, tmp_path):
    rules = write_rule(tmp_path, "ev_timer_refire", "charging_refire")
    async with running(feyree_config, fake_ha, charger, automations_dir=rules, feyree_backoff_base=2.0) as env:
        await wait_available(env, CHARGER)
        rt = env.services.automations.runtimes["charging_refire"]
        charger.push_state(status="charging")
        charger.drop_ws()  # entity goes unavailable: the pending for_ timer is void
        await wait_available(env, CHARGER, want=False)
        await asyncio.sleep(1.0)  # longer than for_ (0.5 s), charger still down (reconnect >= 1.6 s)
        assert rt.run_count == 0
        await wait_available(env, CHARGER, timeout=10)  # reconnect: snapshot says charging
        await wait_until(lambda: rt.run_count == 1, timeout=TIMEOUT, message="fires after snapshot")


# ============================================================================ 8. real charger (gated)
def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _charger_up(port: int) -> bool:
    try:
        return httpx.get(f"http://127.0.0.1:{port}/api/health", timeout=1).status_code == 200
    except httpx.HTTPError:
        return False


@pytest.mark.skipif(os.environ.get("FEYREE_E2E") != "1", reason="set FEYREE_E2E=1 to start the real charger in MOCK_MODE")
async def test_e2e_real_charger_in_mock_mode_start_and_stop(feyree_config, fake_ha: FakeHA, tmp_path):
    port, token = _free_port(), "e2e-charger-token"
    data_dir = tmp_path / "charger-data"
    data_dir.mkdir()
    env_vars = {
        "PATH": os.environ.get("PATH", ""), "MOCK_MODE": "true", "API_TOKEN": token,
        "DATA_DIR": str(data_dir), "PYTHONDONTWRITEBYTECODE": "1",
    }
    log_file = (tmp_path / "charger.log").open("w", encoding="utf-8")
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port)],
        cwd=str(CHARGER_BACKEND), env=env_vars, stdout=log_file, stderr=subprocess.STDOUT,
    )
    try:
        await wait_until(lambda: proc.poll() is None and _charger_up(port), timeout=30, message="charger up")
        async with running(feyree_config, fake_ha, None, feyree_url=f"http://127.0.0.1:{port}", token=token) as env:
            await wait_available(env, CHARGER, timeout=15)
            started = await env.act(CHARGER, "start")
            assert started.status_code == 200, started.text

            async def stop_after_relay_debounce():
                # the real charger refuses start/stop for 5 s after a switch (rate_limited): retry until accepted
                while True:
                    r = await env.act(CHARGER, "stop")
                    if r.status_code == 200:
                        return r
                    assert r.status_code == 429 and r.json()["error"] == "rate_limited", r.text
                    await asyncio.sleep(0.5)

            stopped = await asyncio.wait_for(stop_after_relay_debounce(), 20)
            print(f"\ne2e start: {started.status_code}; stop: {stopped.status_code} after debounce retries")
    finally:
        proc.terminate()
        try:
            await asyncio.wait_for(asyncio.to_thread(proc.wait), 10)
        except asyncio.TimeoutError:
            proc.kill()
            await asyncio.wait_for(asyncio.to_thread(proc.wait), 10)
        log_file.close()
