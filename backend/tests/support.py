"""Shared helpers and config for the backend tests (imports nothing from ``app`` at module level)."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from fake_ha import VALID_TOKEN

PHONE_NAME = "phone"
PHONE_TOKEN = "phone-test-token"  # frontend device token used by the API tests

# Business aliases in devices.yaml (see DEVICES_YAML) and the HA entities they map to.
DEVICES_YAML = """\
rooms:
  - id: living_room
    name: Living room
    order: 1
  - id: kitchen
    name: Kitchen
    order: 2
  - id: bedroom
    name: Bedroom
    order: 3

devices:
  bedroom.bed_light:
    entity: light.bed_light
    name: Bed light
    room: bedroom
    type: light
    favorite: true
  living_room.ceiling:
    entity: light.ceiling_lights
    name: Ceiling
    room: living_room
    type: light
  kitchen.lights:
    entity: light.kitchen_lights
    name: Kitchen lights
    room: kitchen
    type: light
  living_room.ac:
    entity: climate.hvac
    name: AC
    room: living_room
    type: climate
    options:
      temp_range: [16, 30]
  kitchen.window:
    entity: cover.kitchen_window
    name: Window
    room: kitchen
    type: cover
  outside.temperature:
    entity: sensor.outside_temperature
    name: Outside temperature
    type: sensor
    options:
      precision: 1
  outside.humidity:
    entity: sensor.outside_humidity
    name: Outside humidity
    type: sensor
  hall.decor:
    entity: switch.decorative_lights
    name: Decorative lights
    type: switch
  yard.motion:
    entity: binary_sensor.movement_backyard
    name: Backyard motion
    type: binary_sensor
  living_room.ecobee:
    entity: climate.ecobee
    name: Ecobee
    room: living_room
    type: climate
  living_room.curtain:
    entity: cover.living_room_window
    name: Curtain
    room: living_room
    type: cover
  living_room.fan:
    entity: fan.living_room_fan
    name: Living room fan
    room: living_room
    type: fan
  bedroom.preset_fan:
    entity: fan.preset_only_limited_fan
    name: Preset fan
    room: bedroom
    type: fan
  kitchen.ceiling_fan:
    entity: fan.ceiling_fan
    name: Ceiling fan
    room: kitchen
    type: fan
  bedroom.onoff_light:
    entity: light.standalone_onoff_light
    name: On/off light
    room: bedroom
    type: light
  bedroom.ct_light:
    entity: light.ct_only_light
    name: Color temp light
    room: bedroom
    type: light
  bedroom.hs_light:
    entity: light.hs_only_light
    name: Hue light
    room: bedroom
    type: light
  kitchen.legacy_light:
    entity: light.legacy_light
    name: Legacy light
    room: kitchen
    type: light
  kitchen.legacy_fan:
    entity: fan.legacy_fan
    name: Legacy fan
    room: kitchen
    type: fan
"""

SCENES_YAML = "scenes: []\n"

#: Entities the backend subscribes to (the whitelist derived from DEVICES_YAML).
WHITELIST = (
    "binary_sensor.movement_backyard",
    "climate.ecobee",
    "climate.hvac",
    "cover.kitchen_window",
    "cover.living_room_window",
    "fan.ceiling_fan",
    "fan.living_room_fan",
    "fan.preset_only_limited_fan",
    "fan.legacy_fan",
    "light.standalone_onoff_light",
    "light.ct_only_light",
    "light.hs_only_light",
    "light.legacy_light",
    "light.bed_light",
    "light.ceiling_lights",
    "light.kitchen_lights",
    "sensor.outside_humidity",
    "sensor.outside_temperature",
    "switch.decorative_lights",
)

ALIASES = (
    "bedroom.bed_light",
    "living_room.ceiling",
    "kitchen.lights",
    "living_room.ac",
    "kitchen.window",
    "outside.temperature",
    "outside.humidity",
    "hall.decor",
    "yard.motion",
    "living_room.ecobee",
    "living_room.curtain",
    "living_room.fan",
    "bedroom.preset_fan",
    "kitchen.ceiling_fan",
    "bedroom.onoff_light",
    "bedroom.ct_light",
    "bedroom.hs_light",
    "kitchen.legacy_light",
    "kitchen.legacy_fan",
)


def write_config(root: Path) -> Path:
    """Write devices.yaml and scenes.yaml under ``root/config`` and return that folder."""
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "devices.yaml").write_text(DEVICES_YAML, encoding="utf-8")
    (cfg / "scenes.yaml").write_text(SCENES_YAML, encoding="utf-8")
    return cfg


async def wait_until(predicate: Callable[[], Any], timeout: float = 3.0, message: str = "condition") -> None:
    """Poll ``predicate`` until it is truthy; fail (never hang) after ``timeout`` seconds."""
    deadline = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() >= deadline:
            raise AssertionError(f"timed out after {timeout}s waiting for {message}")
        await asyncio.sleep(0.01)


def make_settings(config_dir: Path, ha_url: str, **overrides: Any):
    """Settings with short timings and an in-memory DB; never reads .env or the real environment."""
    from app.settings import Settings

    values: dict[str, Any] = dict(
        _env_file=None,
        ha_url=ha_url,
        ha_token=VALID_TOKEN,
        config_dir=config_dir,
        automations_demo_rules=config_dir.resolve() == Path(__file__).resolve().parents[2] / "config",
        db_path=":memory:",
        api_tokens=f"{PHONE_NAME}:{PHONE_TOKEN}",
        ha_ping_interval=5.0,
        ha_pong_timeout=2.0,
        ha_call_timeout=0.5,
        ha_connect_timeout=2.0,
        ha_backoff_base=0.05,
        ha_backoff_max=0.2,
        log_json=False,
        log_level="WARNING",
    )
    values.update(overrides)
    return Settings(**values)
