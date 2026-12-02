"""gen_devices: entity_category diagnostic/config skipped by default, the stderr summary of what was
skipped, fan entities emitted as type fan, and an end-to-end run against FakeHA's registry."""

from __future__ import annotations

import pytest

from app.tools.gen_devices import build_devices_config, fetch_and_build, format_skipped
from fake_ha import VALID_TOKEN, FakeHA

AREAS = [{"area_id": "living_room", "name": "Living Room"}, {"area_id": "kitchen", "name": "Kitchen"}]
DEVICES = [{"id": "dev_lamp", "area_id": "living_room"}]
ENTITIES = [
    {"entity_id": "light.lamp", "device_id": "dev_lamp", "area_id": None},
    {"entity_id": "sensor.wifi_signal", "device_id": None, "area_id": "living_room", "entity_category": "diagnostic"},
    {"entity_id": "switch.child_lock", "device_id": None, "area_id": "living_room", "entity_category": "config"},
    {"entity_id": "fan.kitchen_fan", "device_id": None, "area_id": "kitchen"},
    {"entity_id": "sensor.room_temp", "device_id": None, "area_id": "kitchen"},
    {"entity_id": "light.old_bulb", "device_id": None, "area_id": "kitchen", "disabled_by": "user"},
    {"entity_id": "sensor.loose_thing", "device_id": None, "area_id": None},
    {"entity_id": "update.firmware", "device_id": None, "area_id": "kitchen"},
]


def test_diagnostic_and_config_entities_are_skipped_by_default_and_reported():
    skipped: dict[str, dict[str, int]] = {}
    cfg = build_devices_config(AREAS, DEVICES, ENTITIES, None, include_unassigned=True, skipped=skipped)
    aliases = set(cfg["devices"])
    assert "living_room.wifi_signal" not in aliases
    assert "living_room.child_lock" not in aliases
    assert skipped["diagnostic/config"] == {"sensor": 1, "switch": 1}
    assert skipped["disabled/hidden"] == {"light": 1}
    assert skipped["no capability"] == {"update": 1}


def test_include_diagnostic_keeps_them():
    cfg = build_devices_config(AREAS, DEVICES, ENTITIES, None, include_unassigned=True, include_diagnostic=True)
    assert "living_room.wifi_signal" in cfg["devices"]
    assert cfg["devices"]["living_room.wifi_signal"]["type"] == "sensor"


def test_fan_entities_are_emitted_as_type_fan():
    cfg = build_devices_config(AREAS, DEVICES, ENTITIES, None, include_unassigned=True)
    assert cfg["devices"]["kitchen.kitchen_fan"]["type"] == "fan"
    assert cfg["devices"]["kitchen.kitchen_fan"]["entity"] == "fan.kitchen_fan"


def test_unassigned_entities_go_to_the_unassigned_room_only_when_asked():
    with_flag = build_devices_config(AREAS, DEVICES, ENTITIES, None, include_unassigned=True)
    without = build_devices_config(AREAS, DEVICES, ENTITIES, None, include_unassigned=False)
    assert "unassigned.loose_thing" in with_flag["devices"]
    assert "unassigned.loose_thing" not in without["devices"]
    # light.lamp has no area itself but its device is in the living room: still assigned
    assert "living_room.lamp" in without["devices"]


def test_summary_lines_describe_what_was_skipped():
    skipped: dict[str, dict[str, int]] = {}
    build_devices_config(AREAS, DEVICES, ENTITIES, None, include_unassigned=True, skipped=skipped)
    lines = format_skipped(skipped)
    assert "sensor: 1 skipped, diagnostic/config" in lines
    assert "switch: 1 skipped, diagnostic/config" in lines
    assert "light: 1 skipped, disabled/hidden" in lines
    assert "update: 1 skipped, no capability" in lines


async def test_fetch_and_build_against_fake_ha_emits_fans():
    fake = FakeHA()
    await fake.start()
    try:
        skipped: dict[str, dict[str, int]] = {}
        cfg = await fetch_and_build(fake.http_url, VALID_TOKEN, include_unassigned=True, skipped=skipped)
    finally:
        await fake.stop()
    fans = {alias: v for alias, v in cfg["devices"].items() if v["type"] == "fan"}
    assert {v["entity"] for v in fans.values()} == {
        "fan.ceiling_fan", "fan.living_room_fan", "fan.percentage_full_fan",
        "fan.percentage_limited_fan", "fan.preset_only_limited_fan",
    }
    assert "sensor.power_meter" in {v["entity"] for v in cfg["devices"].values()}
