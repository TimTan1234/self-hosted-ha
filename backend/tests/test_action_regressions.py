"""Regression coverage for HA action results, brightness scaling, light colour readback and the real devices.yaml.

ActionService runs against a real StateStore and DeviceMapper. The HA driver is a stub that records each
service call, optionally applies a state change (as HA's state event would) and optionally raises. No
test waits for a real call timeout or connects to HA. Every await is bounded.
"""

from __future__ import annotations

import asyncio
import math
from pathlib import Path
from typing import Any

import pytest

from app.core import actions as actions_module
from app.core.actions import ActionService
from app.core.event_bus import EventBus
from app.core.ha_client import HATimeoutError, ServiceResult
from app.core.mapper import DeviceMapper
from app.core.state_store import StateStore

TIMEOUT = 5.0
ROOT = Path(__file__).resolve().parents[2]
LIGHT = "test.light"
LIGHT_ENT = "light.test_light"
FAN = "test.fan"
FAN_ENT = "fan.test_fan"
MEDIA = "test.media"
MEDIA_ENT = "media_player.test_media"


class RecordingDriver:
    """Stands in for HAClient. ``change`` is applied to the store before the result, as in HA."""

    def __init__(self, store: StateStore, *, change: tuple[str, str, dict[str, Any]] | None = None,
                 error: Exception | None = None):
        self.store = store
        self.change = change
        self.error = error
        self.calls: list[tuple[str, str, dict[str, Any]]] = []

    async def call_service(self, domain, service, service_data=None, *, target=None, origin="user", timeout=None):
        self.calls.append((domain, service, dict(service_data or {})))
        if self.change is not None:
            entity, state, attrs = self.change
            self.store.apply_external(entity, state, attrs)
        if self.error is not None:
            raise self.error
        return ServiceResult(context_id="synthetic")


def build(entities: dict[str, tuple[str, str, dict[str, Any]]], *, error: Exception | None = None,
          change: tuple[str, str, dict[str, Any]] | None = None):
    """Real mapper + store seeded with ``entities`` (alias -> entity, type, state, attributes)."""
    mapper = DeviceMapper.from_dict({"devices": {
        alias: {"entity": ent, "name": alias, "type": kind} for alias, (ent, kind, _, _) in entities.items()
    }})
    store = StateStore(mapper, EventBus())
    for ent, _, state, attrs in entities.values():
        store.apply_external(ent, state, dict(attrs))
    driver = RecordingDriver(store, error=error, change=change)
    return ActionService(driver, mapper, None, EventBus(), store), driver, store


def light_entities(state: str = "on", **attrs: Any) -> dict[str, tuple[str, str, dict[str, Any], dict[str, Any]]]:
    base = {"supported_color_modes": ["color_temp", "hs"], "color_temp_kelvin": 3000,
            "min_color_temp_kelvin": 2000, "max_color_temp_kelvin": 6500}
    return {LIGHT: (LIGHT_ENT, "light", state, {**base, **attrs})}


def fan_entities(state: str, **attrs: Any) -> dict[str, tuple[str, str, dict[str, Any], dict[str, Any]]]:
    base = {"supported_features": 1 | 8, "percentage": 50, "preset_mode": "auto", "preset_modes": ["auto", "sleep"]}
    return {FAN: (FAN_ENT, "fan", state, {**base, **attrs})}


# ---- 1. brightness: every percent survives HA's 0-255 round trip ------------------------------

@pytest.mark.parametrize("action", ["set_brightness", "turn_on"])
async def test_every_brightness_percent_reaches_ha_as_the_same_percent(action: str):
    actions, driver, _ = build(light_entities("on", supported_color_modes=["brightness"]))
    for pct in range(101):
        result = await asyncio.wait_for(actions.execute(LIGHT, action, {"brightness": pct}), TIMEOUT)
        assert result.ok, (pct, result.error)
        domain, service, data = driver.calls[-1]
        if pct == 0:
            assert (domain, service) == ("light", "turn_off"), pct
            continue
        assert (domain, service) == ("light", "turn_on"), pct
        bri = data["brightness"]
        assert 0 < bri <= 255 and isinstance(bri, int), pct
        # Truncating and rounding readbacks both recover the requested percent.
        assert math.floor(bri * 100 / 255) == pct, pct
        assert round(bri * 100 / 255) == pct, pct


# ---- 2. timeout: the receipt is late, the reading decides ------------------------------------

async def test_receipt_timeout_is_ok_when_fan_already_off():
    actions, driver, _ = build(fan_entities("on"), error=HATimeoutError("late receipt"),
                               change=(FAN_ENT, "off", {"percentage": 50, "preset_mode": "auto"}))
    result = await asyncio.wait_for(actions.execute(FAN, "turn_off"), TIMEOUT)
    assert result.ok is True and result.error is None
    assert len(driver.calls) == 1


async def test_receipt_timeout_stays_timeout_when_fan_not_at_target():
    actions, driver, _ = build(fan_entities("on"), error=HATimeoutError("late receipt"))
    result = await asyncio.wait_for(actions.execute(FAN, "turn_off"), TIMEOUT)
    assert (result.ok, result.error) == (False, "timeout")
    assert len(driver.calls) == 1


async def test_receipt_timeout_stays_timeout_when_volume_not_reported():
    entities = {MEDIA: (MEDIA_ENT, "media_player", "playing", {"supported_features": 4})}
    actions, driver, _ = build(entities, error=HATimeoutError("late receipt"))
    result = await asyncio.wait_for(actions.execute(MEDIA, "set_volume", {"volume": 10}), TIMEOUT)
    assert (result.ok, result.error) == (False, "timeout")
    assert len(driver.calls) == 1


@pytest.mark.parametrize("params", [{"color_temp_k": 3000}, {"rgb": [255, 0, 0]}])
async def test_receipt_timeout_stays_timeout_for_light_colour_when_already_on(params: dict[str, Any]):
    actions, driver, _ = build(light_entities("on", supported_color_modes=["color_temp", "rgb"]),
                               error=HATimeoutError("late receipt"))
    result = await asyncio.wait_for(actions.execute(LIGHT, "turn_on", params), TIMEOUT)
    assert (result.ok, result.error) == (False, "timeout")
    assert len(driver.calls) == 1


# ---- 3. scene preset: unconfirmed until the device reports the target ----------------------

async def test_scene_preset_unconfirmed_when_mode_unchanged(monkeypatch):
    monkeypatch.setattr(actions_module, "STATE_WAIT_S", 0.05)
    actions, driver, _ = build(fan_entities("on", preset_mode="auto"))
    result = await asyncio.wait_for(
        actions.execute(FAN, "set_preset_mode", {"preset_mode": "sleep"}, source="scene:night"), TIMEOUT)
    assert (result.ok, result.error) == (False, "unconfirmed")
    assert len(driver.calls) == 1


async def test_scene_preset_confirmed_when_mode_reaches_target(monkeypatch):
    monkeypatch.setattr(actions_module, "STATE_WAIT_S", 0.05)
    actions, driver, _ = build(fan_entities("on", preset_mode="auto"),
                               change=(FAN_ENT, "on", {"percentage": 50, "preset_mode": "sleep",
                                                       "preset_modes": ["auto", "sleep"]}))
    result = await asyncio.wait_for(
        actions.execute(FAN, "set_preset_mode", {"preset_mode": "sleep"}, source="scene:night"), TIMEOUT)
    assert result.ok is True and result.error is None
    assert driver.calls == [("fan", "set_preset_mode", {"preset_mode": "sleep"})]


# ---- 4. rgb readback: colour only when the light reports a colour mode ---------------------

@pytest.mark.parametrize(("attrs", "expected"), [
    ({"color_mode": "color_temp", "rgb_color": [255, 180, 100]}, None),
    ({"color_mode": "hs", "rgb_color": [255, 180, 100]}, [255, 180, 100]),
    ({"color_mode": "rgb", "rgb_color": [1, 2, 3]}, [1, 2, 3]),
    ({"rgb_color": [9, 8, 7]}, [9, 8, 7]),
])
async def test_light_rgb_readback_follows_colour_mode(attrs: dict[str, Any], expected):
    _, _, store = build(light_entities("on", **attrs))
    assert store.device_state(LIGHT)["rgb"] == expected


# ---- 6. config.home/devices.yaml loads and the purifier filter is unique ------------------

def test_home_devices_yaml_loads_with_purifier_filter_unique():
    mapper = DeviceMapper.from_file(ROOT / "config.home" / "devices.yaml")
    alias = "gaming_room.purifier_filter"
    assert alias in mapper.aliases
    entity = mapper.get(alias).entity
    assert entity == "sensor.zhimi_sg_314256324_mb3_filter_life_level_p_4_3"
    assert [mapper.get(a).entity for a in mapper.aliases].count(entity) == 1
