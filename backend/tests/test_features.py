"""Capability filtering by HA supported_features, heat_cool range setpoints, the fan type, cover
staleness, and /health with HA connected and with a rejected token.

Every action rejected by the backend (400 unknown_action / invalid_params) must NOT reach HA:
each such test counts the fake's call_service messages before and after.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
import pytest_asyncio

from app.core.capabilities import ActionError, ClimateCapability, CoverCapability, FanCapability
from app.core.state_store import EntityState
from app.main import create_app
from fake_ha import INVALID_TOKEN, FakeHA
from support import PHONE_TOKEN, make_settings, wait_until

TIMEOUT = 5.0
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}


@dataclass
class Env:
    http: httpx.AsyncClient
    app: Any
    fake: FakeHA

    def calls(self) -> int:
        return len(self.fake.received_messages("call_service"))

    def state(self, entity_id: str) -> dict[str, Any]:
        st = self.fake.state_of(entity_id)
        assert st is not None
        return st


@pytest_asyncio.fixture(loop_scope="function")
async def env(fake_ha: FakeHA, config_dir):
    app = create_app(make_settings(config_dir, fake_ha.http_url))
    async with app.router.lifespan_context(app):
        store = app.state.services.store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="HA sync")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            yield Env(http=http, app=app, fake=fake_ha)


async def post(env: Env, alias: str, action: str, body: dict[str, Any] | None = None) -> httpx.Response:
    return await env.http.post(f"/api/devices/{alias}/actions/{action}", json=body, headers=AUTH)


async def actions_of(env: Env, alias: str) -> list[str]:
    dev = (await env.http.get(f"/api/devices/{alias}", headers=AUTH)).json()
    return dev["actions"]


# ---------------------------------------------------------------------------- cover feature filtering
async def test_kitchen_window_has_no_set_position_and_400_never_reaches_ha(env: Env):
    assert await actions_of(env, "kitchen.window") == ["open", "close", "stop"]  # supported_features 11
    before = env.calls()
    r = await post(env, "kitchen.window", "set_position", {"position": 30})
    assert r.status_code == 400
    assert r.json()["error"] == "unknown_action"
    assert "does not support action 'set_position'" in r.json()["message"]
    assert env.calls() == before  # rejected before call_service
    assert env.state("cover.kitchen_window")["state"] == "closed"


async def test_living_room_window_supports_position(env: Env):
    assert await actions_of(env, "living_room.curtain") == ["open", "close", "stop", "set_position"]
    r = await post(env, "living_room.curtain", "set_position", {"position": 30})
    assert r.status_code == 200 and r.json()["ok"] is True
    assert env.state("cover.living_room_window")["attributes"]["current_position"] == 30


# ---------------------------------------------------------------------------- heat_cool range
async def test_ecobee_offers_range_not_single_setpoint(env: Env):
    # supported_features 442: range bit 2 yes, single target bit 1 no (real demo values)
    assert await actions_of(env, "living_room.ecobee") == ["set_mode", "set_target_temp_range", "set_fan_mode"]


async def test_ecobee_set_target_temp_is_rejected_without_calling_ha(env: Env):
    before = env.calls()
    r = await post(env, "living_room.ecobee", "set_target_temp", {"temperature": 22})
    assert r.status_code == 400 and r.json()["error"] == "unknown_action"
    assert env.calls() == before
    assert env.state("climate.ecobee")["attributes"]["target_temp_low"] == 21


async def test_ecobee_range_set_reaches_ha_and_is_reported(env: Env):
    r = await post(env, "living_room.ecobee", "set_target_temp_range",
                   {"target_temp_low": 19, "target_temp_high": 25})
    assert r.status_code == 200 and r.json()["ok"] is True
    st = env.state("climate.ecobee")["attributes"]
    assert (st["target_temp_low"], st["target_temp_high"]) == (19, 25)
    await wait_until(lambda: env.app.state.services.store.device_state("living_room.ecobee")["target_temp_low"] == 19,
                     timeout=TIMEOUT, message="range in device view")


async def test_range_set_with_low_above_high_is_invalid_params_without_ha(env: Env):
    before = env.calls()
    r = await post(env, "living_room.ecobee", "set_target_temp_range",
                   {"target_temp_low": 26, "target_temp_high": 22})
    assert r.status_code == 400 and r.json()["error"] == "invalid_params"
    assert env.calls() == before


async def test_hvac_offers_both_single_and_range_setpoints(env: Env):
    # climate.hvac supported_features 943 has bits 1 and 2
    assert await actions_of(env, "living_room.ac") == [
        "set_mode", "set_target_temp", "set_target_temp_range", "set_fan_mode",
    ]


def test_single_setpoint_in_range_mode_is_invalid_params():
    """A device that has the single-target bit but is in heat_cool: set_target_temp is refused
    with a message pointing at the range action (no HA call is ever made for it)."""
    raw = EntityState(
        "climate.x", "heat_cool",
        {"supported_features": 3, "target_temp_low": 20, "target_temp_high": 24, "hvac_modes": ["heat_cool"]},
    )
    with pytest.raises(ActionError) as info:
        ClimateCapability().build_call("set_target_temp", {"temperature": 22}, "climate.x", {}, raw)
    assert info.value.code == "invalid_params"
    assert "set_target_temp_range" in info.value.message


# ---------------------------------------------------------------------------- fan type
async def test_fan_actions_filtered_by_supported_features(env: Env):
    # fan.living_room_fan 55 = speed, oscillate, direction, on, off (no preset)
    assert await actions_of(env, "living_room.fan") == [
        "turn_on", "turn_off", "toggle", "set_percentage", "oscillate", "set_direction",
    ]
    # fan.preset_only_limited_fan 56 = preset, on, off
    assert await actions_of(env, "bedroom.preset_fan") == ["turn_on", "turn_off", "toggle", "set_preset_mode"]
    # fan.ceiling_fan 49 = speed, on, off
    assert await actions_of(env, "kitchen.ceiling_fan") == ["turn_on", "turn_off", "toggle", "set_percentage"]


async def test_every_fan_action_on_living_room_fan(env: Env):
    fan = "fan.living_room_fan"
    dev = "living_room.fan"

    r = await post(env, dev, "turn_on", {"percentage": 50})
    assert r.status_code == 200 and r.json()["ok"] is True
    st = env.state(fan)
    assert st["state"] == "on" and st["attributes"]["percentage"] == 50
    await wait_until(lambda: env.app.state.services.store.device_state(dev)["on"] is True, message="fan on")
    assert (await env.http.get(f"/api/devices/{dev}", headers=AUTH)).json()["percentage"] == 50

    assert (await post(env, dev, "set_percentage", {"percentage": 30})).status_code == 200
    assert env.state(fan)["attributes"]["percentage"] == 30

    assert (await post(env, dev, "oscillate", {"oscillating": True})).status_code == 200
    assert env.state(fan)["attributes"]["oscillating"] is True

    assert (await post(env, dev, "set_direction", {"direction": "reverse"})).status_code == 200
    assert env.state(fan)["attributes"]["direction"] == "reverse"

    assert (await post(env, dev, "toggle")).status_code == 200  # on -> off clears percentage
    assert env.state(fan)["state"] == "off" and env.state(fan)["attributes"]["percentage"] is None

    assert (await post(env, dev, "turn_off")).status_code == 200  # already off: still ok
    assert env.state(fan)["state"] == "off"

    assert (await post(env, dev, "toggle")).status_code == 200
    assert env.state(fan)["state"] == "on"

    assert (await post(env, dev, "turn_off")).status_code == 200
    assert env.state(fan)["state"] == "off"


async def test_fan_invalid_params_and_unsupported_actions_never_reach_ha(env: Env):
    before = env.calls()
    cases = [
        ("living_room.fan", "oscillate", {"oscillating": "yes"}, "invalid_params"),
        ("living_room.fan", "set_direction", {"direction": "sideways"}, "invalid_params"),
        ("living_room.fan", "set_percentage", {"percentage": 150}, "invalid_params"),
        ("living_room.fan", "set_preset_mode", {"preset_mode": "sleep"}, "unknown_action"),
        ("kitchen.ceiling_fan", "oscillate", {"oscillating": True}, "unknown_action"),
        ("bedroom.preset_fan", "set_preset_mode", {"preset_mode": "turbo"}, "invalid_params"),
        ("bedroom.preset_fan", "set_percentage", {"percentage": 40}, "unknown_action"),
    ]
    for alias, action, body, code in cases:
        r = await post(env, alias, action, body)
        assert r.status_code == 400, (alias, action, r.text)
        assert r.json()["error"] == code, (alias, action, r.json())
    assert env.calls() == before


async def test_preset_fan_preset_mode_and_turn_on_with_preset(env: Env):
    r = await post(env, "bedroom.preset_fan", "set_preset_mode", {"preset_mode": "sleep"})
    assert r.status_code == 200
    st = env.state("fan.preset_only_limited_fan")
    assert st["state"] == "on" and st["attributes"]["preset_mode"] == "sleep"

    r = await post(env, "bedroom.preset_fan", "turn_off")
    assert r.status_code == 200 and env.state("fan.preset_only_limited_fan")["state"] == "off"

    r = await post(env, "bedroom.preset_fan", "turn_on", {"preset_mode": "auto"})
    assert r.status_code == 200
    st = env.state("fan.preset_only_limited_fan")
    assert st["state"] == "on" and st["attributes"]["preset_mode"] == "auto"


async def test_fan_device_view_has_the_fan_fields(env: Env):
    dev = (await env.http.get("/api/devices/living_room.fan", headers=AUTH)).json()
    assert dev["type"] == "fan"
    assert dev["available"] is True
    assert dev["on"] is False and dev["percentage"] is None
    assert dev["oscillating"] is False and dev["direction"] == "forward"
    assert dev["preset_modes"] == ["auto", "smart", "sleep", "on"]


def test_fan_actions_without_supported_features_return_full_list():
    raw = EntityState("fan.x", "off", {})
    assert FanCapability().actions_for(raw, {}) == FanCapability.actions


# ---------------------------------------------------------------------------- cover staleness
def test_cover_moving_is_false_after_60s_in_motion():
    now = time.time()
    fresh = EntityState("cover.x", "opening", {"current_position": 40}, last_changed=now - 5)
    stale = EntityState("cover.x", "opening", {"current_position": 40}, last_changed=now - 120)
    assert CoverCapability().state(fresh, {})["moving"] is True
    stale_view = CoverCapability().state(stale, {})
    assert stale_view["moving"] is False
    assert stale_view["state"] == "opening"  # the raw state is still reported as HA has it
    assert stale_view["position"] == 40


def test_cover_closing_within_60s_is_moving():
    raw = EntityState("cover.x", "closing", {"current_position": 10}, last_changed=time.time() - 30)
    assert CoverCapability().state(raw, {})["moving"] is True


# ---------------------------------------------------------------------------- /health
async def test_health_ok_when_connected(env: Env):
    body = (await env.http.get("/health")).json()
    assert body["status"] == "ok"
    assert body["ha_connected"] is True
    assert body["ha_auth_failed"] is False


async def test_health_degraded_and_auth_failed_with_rejected_token(fake_ha: FakeHA, config_dir):
    app = create_app(make_settings(config_dir, fake_ha.http_url, ha_token=INVALID_TOKEN))
    async with app.router.lifespan_context(app):
        client = app.state.services.client
        await wait_until(lambda: client.auth_failed, timeout=TIMEOUT, message="auth failure seen")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            body = (await http.get("/health")).json()
    assert body["status"] == "degraded"
    assert body["ha_connected"] is False
    assert body["ha_auth_failed"] is True
    assert "auth failed" in (body["ha_last_error"] or "")
    assert fake_ha.errors == []


async def test_health_degraded_while_ha_is_down(fake_ha: FakeHA, config_dir):
    app = create_app(make_settings(config_dir, fake_ha.http_url, ha_backoff_base=0.5, ha_backoff_max=1.0))
    async with app.router.lifespan_context(app):
        store = app.state.services.store
        await wait_until(lambda: store.ha_connected, timeout=TIMEOUT, message="connected")
        fake_ha.set_accepting_connections(False)
        await fake_ha.drop_all_connections()
        await wait_until(lambda: not store.ha_connected, timeout=TIMEOUT, message="disconnect seen")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            body = (await http.get("/health")).json()
        fake_ha.set_accepting_connections(True)
    assert body["status"] == "degraded" and body["ha_connected"] is False and body["ha_auth_failed"] is False
