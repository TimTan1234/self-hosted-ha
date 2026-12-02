"""turn_on / set_preset_mode parameters are checked against HA's features before any call_service.

Every rejection is asserted three ways: HTTP 400, error "invalid_params", and that the fake received
no call_service. Positive cases assert HTTP 200 and that the call did reach the fake.
Missing supported_features / supported_color_modes must never reject anything.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import httpx
import pytest
import pytest_asyncio

from app.main import create_app
from fake_ha import FakeHA
from support import PHONE_TOKEN, make_settings, wait_until

TIMEOUT = 5.0
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}


@dataclass
class Env:
    http: httpx.AsyncClient
    fake: FakeHA

    def calls(self) -> int:
        return len(self.fake.received_messages("call_service"))


@pytest_asyncio.fixture(loop_scope="function")
async def env(fake_ha: FakeHA, config_dir):
    app = create_app(make_settings(config_dir, fake_ha.http_url))
    async with app.router.lifespan_context(app):
        store = app.state.services.store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="HA sync")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            yield Env(http=http, fake=fake_ha)


async def act(env: Env, alias: str, action: str, body: dict[str, Any] | None = None) -> httpx.Response:
    return await env.http.post(f"/api/devices/{alias}/actions/{action}", json=body, headers=AUTH)


def assert_rejected(env: Env, r: httpx.Response, before: int) -> None:
    assert r.status_code == 400, r.text
    assert r.json()["ok"] is False
    assert r.json()["error"] == "invalid_params", r.json()
    assert env.calls() == before, "a rejected command must not reach HA"


def assert_accepted(env: Env, r: httpx.Response, before: int) -> None:
    assert r.status_code == 200, r.text
    assert r.json()["ok"] is True
    assert env.calls() == before + 1, "an accepted command must reach HA exactly once"


# ---------------------------------------------------------------------------- fan: SET_SPEED / PRESET_MODE
async def test_fan_percentage_without_set_speed_is_rejected(env: Env):
    # bedroom.preset_fan = fan.preset_only_limited_fan, supported_features 56 (no speed bit 1)
    before = env.calls()
    assert_rejected(env, await act(env, "bedroom.preset_fan", "turn_on", {"percentage": 50}), before)


async def test_fan_preset_without_preset_mode_bit_is_rejected(env: Env):
    # living_room.fan = fan.living_room_fan, features 55 (no preset bit 8), "auto" IS a valid preset name
    before = env.calls()
    assert_rejected(env, await act(env, "living_room.fan", "turn_on", {"preset_mode": "auto"}), before)


async def test_fan_turn_on_with_unknown_preset_is_rejected(env: Env):
    before = env.calls()
    assert_rejected(env, await act(env, "bedroom.preset_fan", "turn_on", {"preset_mode": "turbo"}), before)


async def test_fan_set_preset_mode_unknown_is_rejected(env: Env):
    before = env.calls()
    assert_rejected(env, await act(env, "bedroom.preset_fan", "set_preset_mode", {"preset_mode": "turbo"}), before)


async def test_fan_turn_on_with_known_preset_is_accepted(env: Env):
    before = env.calls()
    r = await act(env, "bedroom.preset_fan", "turn_on", {"preset_mode": "sleep"})
    assert_accepted(env, r, before)
    st = env.fake.state_of("fan.preset_only_limited_fan")
    assert st["state"] == "on" and st["attributes"]["preset_mode"] == "sleep"


async def test_fan_turn_on_with_percentage_when_speed_is_supported_is_accepted(env: Env):
    before = env.calls()
    r = await act(env, "living_room.fan", "turn_on", {"percentage": 40})
    assert_accepted(env, r, before)
    st = env.fake.state_of("fan.living_room_fan")
    assert st["state"] == "on" and st["attributes"]["percentage"] == 40


async def test_fan_turn_on_without_params_is_accepted(env: Env):
    before = env.calls()
    assert_accepted(env, await act(env, "kitchen.ceiling_fan", "turn_on"), before)


async def test_fan_without_supported_features_accepts_percentage(env: Env):
    # kitchen.legacy_fan has no supported_features attribute: nothing is rejected
    before = env.calls()
    r = await act(env, "kitchen.legacy_fan", "turn_on", {"percentage": 60})
    assert_accepted(env, r, before)


# ---------------------------------------------------------------------------- light: color modes
async def test_brightness_on_onoff_only_light_is_rejected(env: Env):
    before = env.calls()
    assert_rejected(env, await act(env, "bedroom.onoff_light", "turn_on", {"brightness": 50}), before)


async def test_color_temp_on_onoff_only_light_is_rejected(env: Env):
    before = env.calls()
    assert_rejected(env, await act(env, "bedroom.onoff_light", "turn_on", {"color_temp_k": 3000}), before)


async def test_rgb_on_onoff_only_light_is_rejected(env: Env):
    before = env.calls()
    assert_rejected(env, await act(env, "bedroom.onoff_light", "turn_on", {"rgb": [255, 0, 0]}), before)


async def test_onoff_only_light_plain_turn_on_is_accepted(env: Env):
    before = env.calls()
    assert_accepted(env, await act(env, "bedroom.onoff_light", "turn_on"), before)
    assert env.fake.state_of("light.standalone_onoff_light")["state"] == "on"


async def test_color_temp_without_color_temp_mode_is_rejected(env: Env):
    # bedroom.hs_light: modes ["hs"] only
    before = env.calls()
    assert_rejected(env, await act(env, "bedroom.hs_light", "turn_on", {"color_temp_k": 3000}), before)


async def test_rgb_without_any_color_mode_is_rejected(env: Env):
    # bedroom.ct_light: modes ["color_temp"] only, no hs/xy/rgb/rgbw/rgbww
    before = env.calls()
    assert_rejected(env, await act(env, "bedroom.ct_light", "turn_on", {"rgb": [10, 20, 30]}), before)


async def test_hs_light_accepts_rgb_and_brightness(env: Env):
    before = env.calls()
    assert_accepted(env, await act(env, "bedroom.hs_light", "turn_on", {"brightness": 50, "rgb": [10, 20, 30]}), before)
    st = env.fake.state_of("light.hs_only_light")
    assert st["state"] == "on" and st["attributes"]["brightness"] == 128


async def test_color_temp_light_accepts_color_temp_and_brightness(env: Env):
    before = env.calls()
    assert_accepted(
        env, await act(env, "bedroom.ct_light", "turn_on", {"brightness": 30, "color_temp_k": 3500}), before
    )
    st = env.fake.state_of("light.ct_only_light")
    assert st["state"] == "on" and st["attributes"]["color_temp_kelvin"] == 3500


async def test_ceiling_light_accepts_color_temp_rgb_and_brightness(env: Env):
    # light.ceiling_lights: color_temp + hs (real demo modes)
    before = env.calls()
    assert_accepted(
        env,
        await act(env, "living_room.ceiling", "turn_on", {"brightness": 60, "color_temp_k": 3000, "rgb": [255, 0, 0]}),
        before,
    )


async def test_light_without_supported_color_modes_accepts_everything(env: Env):
    # kitchen.legacy_light has no supported_color_modes: nothing is rejected
    before = env.calls()
    r = await act(env, "kitchen.legacy_light", "turn_on",
                  {"brightness": 30, "color_temp_k": 3000, "rgb": [1, 2, 3]})
    assert_accepted(env, r, before)


async def test_rejections_do_not_change_device_state(env: Env):
    before_state = env.fake.state_of("light.standalone_onoff_light")
    before = env.calls()
    assert_rejected(env, await act(env, "bedroom.onoff_light", "turn_on", {"brightness": 50}), before)
    assert env.fake.state_of("light.standalone_onoff_light") == before_state
