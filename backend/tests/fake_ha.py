"""Fake Home Assistant WebSocket API server for backend tests.

Imitates the subset of HA's WebSocket API used by the backend (see PLAN.md 7.3-7.5):

* ``auth_required`` -> ``auth`` -> ``auth_ok`` / ``auth_invalid``
* ``ping`` -> ``pong``
* ``get_states``
* ``subscribe_entities`` (optional ``entity_ids`` filter): result, then a snapshot
  event ``{"a": {...}}``, then diffs ``{"c": {...}}`` / additions ``{"a": {...}}`` /
  removals ``{"r": [...]}``
* ``subscribe_trigger`` (native HA triggers): the trigger config is stored per subscription id,
  events are sent only by ``fire_trigger``; ``unsubscribe_events`` removes it
* ``subscribe_events`` (only ``state_changed`` is ever emitted) / ``unsubscribe_events``
* ``call_service`` for light/switch/climate/cover (result carries ``context``; the
  resulting state change carries the same context id, as HA does)
* ``config/{area,device,entity}_registry/list`` with canned data

Also serves a tiny REST subset on the same port (``GET /api/``, ``/api/states``,
``/api/states/{entity_id}``) with ``Authorization: Bearer <token>``.

* ``history/history_during_period`` (``entity_ids``, ``start_time``, ``end_time``, ``minimal_response``,
  ``no_attributes``): result is ``{entity_id: [...]}`` as HA returns it. Sensors get synthetic
  readings every 15 minutes over the window (deterministic in absolute time); other entities
  get their current state only.

Options (constructor keyword arguments, all off by default so tests stay deterministic):

* ``port=0`` (ephemeral) or a fixed port, e.g. for the dev stack
* ``simulate=True``: every ``simulate_interval`` (3s) the outdoor temperature/humidity drift a
  little and ``binary_sensor.movement_backyard`` toggles now and then, as physical changes
* ``cover_step_seconds=1.0``: a cover moves in 10-point steps, one step per second (as the real demo
  cover does): ``closing``/``opening`` at once, the positions step down/up, the final state arrives
  with the last step. All steps carry the call's context id.
* ``seed``: seeds the simulation random generator

Requires ``websockets>=13`` (``websockets.asyncio`` API).

Dev HTTP endpoints, on the same port as HA, for curl and frontend development. They take
query parameters only (the handshake path does not read bodies), and any HTTP method works, so
use ``curl -X POST -G --data-urlencode ...``. Examples:

* ``POST /_dev/drop`` drop all websocket connections (HA restart)
* ``POST /_dev/set_state?entity_id=light.bed_light&state=on&attrs={"brightness":40}`` physical change
  (``replace_attrs=1`` replaces the attributes instead of merging)
* ``POST /_dev/remove_state?entity_id=...``
* ``POST /_dev/fail_next_call?message=...&code=home_assistant_error&times=1`` (``times=all``: until cleared)
* ``POST /_dev/clear_failures``
* ``POST /_dev/accepting?enabled=0`` refuse websocket handshakes with 503 (``1`` to accept again)
* ``POST /_dev/respond_to_pings?enabled=0``
* ``POST /_dev/delay?seconds=2&command=call_service`` (omit ``command`` for all; ``seconds=0`` clears)
* ``GET /_dev/states`` all states; ``GET /_dev/status`` counters and flags

Control API (test hooks), all on the ``FakeHA`` instance:

* ``await start()`` / ``await stop()`` (also usable as ``async with FakeHA() as fake``)
* ``url`` / ``http_url``: set by ``start()``
* ``await set_state(entity_id, state, attrs=None, *, replace_attrs=False)``:
  physical change, context ``user_id`` is None
* ``await remove_state(entity_id)``: entity removal (sends ``{"r": [...]}``)
* ``await drop_all_connections()``: close every client with 1012 (HA restart)
* ``set_accepting_connections(enabled)``: while False, new websocket handshakes get 503
* ``set_respond_to_pings(enabled)``: while False, ``ping`` gets no ``pong``
* ``set_response_delay(seconds, command_types=None)``: delay handling of the given
  command types (all commands when None); the whole command, including its state
  change, is deferred. ``seconds=0`` clears the delay.
* ``fail_call_service(message, *, code, times=1)``: next ``times`` call_service
  commands return an error result and change nothing (``times=None`` = until cleared)
* ``clear_call_service_failures()``
* ``received_messages(msg_type=None)``: every decoded client message, in order
* ``clear_received()``
* ``state_of(entity_id)``: current state in ``get_states`` format, or None
* ``connection_count`` (handshakes accepted), ``active_connections``, ``errors``
  (exceptions raised inside the fake; tests should expect this to be empty)
"""

from __future__ import annotations

import asyncio
import copy
import inspect
import json
import math
import random
import secrets
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from http import HTTPStatus
from typing import Any, Callable, Iterable
from urllib.parse import parse_qs, urlsplit

from websockets.asyncio.server import Server, ServerConnection, serve
from websockets.exceptions import ConnectionClosed

VALID_TOKEN = "fake-ha-valid-token"
INVALID_TOKEN = "fake-ha-invalid-token"
FAKE_USER_ID = "3f0c9d2a8b7e4c1d9a6f5e4d3c2b1a00"
DEFAULT_HA_VERSION = "2026.11.3"
WS_PATH = "/api/websocket"

REGISTRY_COMMANDS = (
    "config/area_registry/list",
    "config/device_registry/list",
    "config/entity_registry/list",
)

# (domain, service) pairs the fake understands.
SUPPORTED_SERVICES = frozenset(
    {
        ("light", "turn_on"),
        ("light", "turn_off"),
        ("light", "toggle"),
        ("switch", "turn_on"),
        ("switch", "turn_off"),
        ("switch", "toggle"),
        ("climate", "set_temperature"),
        ("climate", "set_hvac_mode"),
        ("cover", "open_cover"),
        ("cover", "close_cover"),
        ("cover", "set_cover_position"),
        ("cover", "stop_cover"),
        ("fan", "turn_on"),
        ("fan", "turn_off"),
        ("fan", "toggle"),
        ("fan", "set_percentage"),
        ("fan", "set_preset_mode"),
        ("fan", "oscillate"),
        ("fan", "set_direction"),
        ("media_player", "play_media"),
        ("media_player", "media_play"),
        ("media_player", "media_pause"),
        ("media_player", "media_play_pause"),
        ("media_player", "volume_set"),
    }
)

# HA supported_features bits (CoverEntityFeature, ClimateEntityFeature, FanEntityFeature)
_REQUIRED_FEATURE = {
    ("cover", "open_cover"): 1,
    ("cover", "close_cover"): 2,
    ("cover", "set_cover_position"): 4,
    ("cover", "stop_cover"): 8,
    ("fan", "set_percentage"): 1,
    ("fan", "oscillate"): 2,
    ("fan", "set_direction"): 4,
    ("fan", "set_preset_mode"): 8,
    ("media_player", "media_play"): 16384,
    ("media_player", "media_pause"): 1,
    ("media_player", "volume_set"): 4,
}

_MISSING = object()


# ---------------------------------------------------------------------------
# Seed data (modelled on HA's demo integration)
# ---------------------------------------------------------------------------

def _seed_states() -> dict[str, tuple[str, dict[str, Any]]]:
    return {
        "light.bed_light": (
            "off",
            {
                "friendly_name": "Bed Light",
                "supported_features": 4,
                "supported_color_modes": ["color_temp", "hs"],
                "min_color_temp_kelvin": 2000,
                "max_color_temp_kelvin": 6535,
            },
        ),
        "light.ceiling_lights": (
            "on",
            {
                "friendly_name": "Ceiling Lights",
                "brightness": 180,
                "color_temp_kelvin": 2631,
                "hs_color": [28.55, 67.974],
                "rgb_color": [255, 164, 82],
                "supported_features": 0,
                "supported_color_modes": ["color_temp", "hs"],
                "min_color_temp_kelvin": 2000,
                "max_color_temp_kelvin": 6535,
            },
        ),
        "light.kitchen_lights": (
            "on",
            {
                "friendly_name": "Kitchen Lights",
                "brightness": 180,
                "hs_color": [345, 75],
                "rgb_color": [255, 64, 112],
                "supported_features": 0,
                "supported_color_modes": ["color_temp", "hs"],
                "min_color_temp_kelvin": 2000,
                "max_color_temp_kelvin": 6535,
            },
        ),
        "climate.hvac": (
            "cool",
            {
                "friendly_name": "Hvac",
                "supported_features": 943,  # target temp, range, fan mode (+ on/off, aux, ...)
                "current_temperature": 22,
                "temperature": 21,
                "target_temp_low": None,
                "target_temp_high": None,
                "hvac_modes": ["off", "heat", "cool", "auto", "dry", "fan_only"],
                "hvac_action": "cooling",
                "fan_mode": "on_high",
                "fan_modes": ["on_low", "on_high", "auto_low", "auto_high", "off"],
                "min_temp": 7,
                "max_temp": 35,
                "target_temp_step": 1,
                "temperature_unit": "°C",
            },
        ),
        "cover.kitchen_window": (
            "closed",  # the demo window has no position: supported_features 11 = open/close/stop
            {"friendly_name": "Kitchen Window", "supported_features": 11},
        ),
        "cover.living_room_window": (
            "open",
            {"friendly_name": "Living Room Window", "current_position": 70, "supported_features": 255},
        ),
        "climate.ecobee": (
            "heat_cool",
            {
                "friendly_name": "Ecobee",
                "supported_features": 442,  # range (2), fan (8), preset (16), on/off: NO single target bit
                "current_temperature": 23,
                "target_temp_low": 21,
                "target_temp_high": 24,
                "preset_mode": "home",
                "preset_modes": ["home", "eco", "away"],
                "hvac_modes": ["off", "cool", "heat_cool", "auto", "dry", "fan_only"],
                "hvac_action": None,
                "fan_mode": "auto_low",
                "fan_modes": ["on_low", "on_high", "auto_low", "auto_high", "off"],
                "min_temp": 7,
                "max_temp": 35,
                "target_temp_step": 0.5,
                "temperature_unit": "°C",
            },
        ),
        "fan.ceiling_fan": (
            "off",
            {"friendly_name": "Ceiling Fan", "supported_features": 49, "percentage": None,
             "percentage_step": 33.333333333333336, "preset_mode": None, "preset_modes": None},
        ),
        "fan.living_room_fan": (
            "off",
            {"friendly_name": "Living Room Fan", "supported_features": 55, "percentage": None,
             "percentage_step": 33.333333333333336, "preset_mode": None,
             "preset_modes": ["auto", "smart", "sleep", "on"], "oscillating": False, "direction": "forward"},
        ),
        "fan.percentage_full_fan": (
            "off",
            {"friendly_name": "Percentage Full Fan", "supported_features": 55, "percentage": None,
             "percentage_step": 33.333333333333336, "preset_mode": None,
             "preset_modes": ["auto", "smart", "sleep", "on"], "oscillating": False, "direction": "forward"},
        ),
        "fan.percentage_limited_fan": (
            "off",
            {"friendly_name": "Percentage Limited Fan", "supported_features": 49, "percentage": None,
             "percentage_step": 33.333333333333336, "preset_mode": None,
             "preset_modes": ["auto", "smart", "sleep", "on"]},
        ),
        "fan.preset_only_limited_fan": (
            "off",
            {"friendly_name": "Preset Only Limited Fan", "supported_features": 56, "preset_mode": None,
             "preset_modes": ["auto", "smart", "sleep", "on"]},
        ),
        # validation fixtures for the turn_on parameter checks (see tests/test_param_validation.py)
        "light.standalone_onoff_light": ("off", {"friendly_name": "Onoff Light", "supported_features": 0,
                                                  "supported_color_modes": ["onoff"]}),
        "light.ct_only_light": ("off", {"friendly_name": "Color Temp Only Light", "supported_features": 0,
                                         "supported_color_modes": ["color_temp"],
                                         "min_color_temp_kelvin": 2000, "max_color_temp_kelvin": 6500}),
        "light.hs_only_light": ("off", {"friendly_name": "Hue Only Light", "supported_features": 0,
                                         "supported_color_modes": ["hs"]}),
        # no supported_color_modes / supported_features at all: nothing may be rejected
        "light.legacy_light": ("off", {"friendly_name": "Legacy Light"}),
        "fan.legacy_fan": ("off", {"friendly_name": "Legacy Fan"}),
        # sun.sun as HA 2025.1.4 reports it (times are overridden by tests that need a specific sunset)
        "sun.sun": (
            "above_horizon",
            {"next_dawn": "2026-12-03T22:10:00+00:00", "next_dusk": "2026-12-03T10:40:00+00:00",
             "next_midnight": "2026-12-02T16:00:00+00:00", "next_noon": "2026-12-02T04:00:00+00:00",
             "next_rising": "2026-12-03T22:20:00+00:00", "next_setting": "2026-12-02T10:30:00+00:00",
             "elevation": 35.0, "friendly_name": "Sun"},
        ),
        "sensor.outside_temperature": (
            "15.6",
            {
                "friendly_name": "Outside Temperature",
                "unit_of_measurement": "°C",
                "device_class": "temperature",
                "state_class": "measurement",
            },
        ),
        "sensor.outside_humidity": (
            "54",
            {
                "friendly_name": "Outside Humidity",
                "unit_of_measurement": "%",
                "device_class": "humidity",
                "state_class": "measurement",
            },
        ),
        "switch.decorative_lights": (
            "on",
            {"friendly_name": "Decorative Lights", "assumed_state": True},
        ),
        "binary_sensor.movement_backyard": (
            "off",
            {"friendly_name": "Movement Backyard", "device_class": "motion"},
        ),
        # Noisy, deliberately absent from every whitelist used by the backend tests.
        "sensor.power_meter": (
            "1200",
            {
                "friendly_name": "Power Meter",
                "unit_of_measurement": "W",
                "device_class": "power",
                "state_class": "measurement",
            },
        ),
    }


def _device(device_id: str, area_id: str, name: str) -> dict[str, Any]:
    return {
        "id": device_id,
        "area_id": area_id,
        "name": name,
        "name_by_user": None,
        "manufacturer": "Demo",
        "model": "Demo device",
        "sw_version": None,
        "hw_version": None,
        "config_entries": ["fake_demo_entry"],
        "connections": [],
        "identifiers": [["demo", device_id]],
        "disabled_by": None,
        "entry_type": None,
        "via_device_id": None,
        "labels": [],
    }


def _entity(entity_id: str, device_id: str | None) -> dict[str, Any]:
    return {
        "entity_id": entity_id,
        "name": None,
        "original_name": entity_id.split(".", 1)[1].replace("_", " ").title(),
        "platform": "demo",
        "device_id": device_id,
        "area_id": None,
        "unique_id": entity_id.split(".", 1)[1],
        "disabled_by": None,
        "hidden_by": None,
        "entity_category": None,
        "icon": None,
        "original_icon": None,
        "labels": [],
        "aliases": [],
        "config_entry_id": "fake_demo_entry",
        "has_entity_name": True,
        "options": {},
    }


def _default_registry() -> dict[str, list[dict[str, Any]]]:
    def area(area_id: str, name: str) -> dict[str, Any]:
        return {
            "area_id": area_id,
            "name": name,
            "picture": None,
            "aliases": [],
            "floor_id": None,
            "icon": None,
            "labels": [],
        }

    return {
        "config/area_registry/list": [
            area("living_room", "Living Room"),
            area("kitchen", "Kitchen"),
            area("bedroom", "Bedroom"),
        ],
        "config/device_registry/list": [
            _device("dev_bed_light", "bedroom", "Bed Light"),
            _device("dev_ceiling_lights", "living_room", "Ceiling Lights"),
            _device("dev_kitchen_lights", "kitchen", "Kitchen Lights"),
            _device("dev_kitchen_window", "kitchen", "Kitchen Window"),
            _device("dev_hvac", "living_room", "Hvac"),
            _device("dev_living_window", "living_room", "Living Room Window"),
            _device("dev_ecobee", "living_room", "Ecobee"),
            _device("dev_ceiling_fan", "kitchen", "Ceiling Fan"),
            _device("dev_living_fan", "living_room", "Living Room Fan"),
            _device("dev_percentage_full_fan", "living_room", "Percentage Full Fan"),
            _device("dev_percentage_limited_fan", "bedroom", "Percentage Limited Fan"),
            _device("dev_preset_only_fan", "bedroom", "Preset Only Limited Fan"),
        ],
        "config/entity_registry/list": [
            _entity("light.bed_light", "dev_bed_light"),
            _entity("light.ceiling_lights", "dev_ceiling_lights"),
            _entity("light.kitchen_lights", "dev_kitchen_lights"),
            _entity("climate.hvac", "dev_hvac"),
            _entity("cover.living_room_window", "dev_living_window"),
            _entity("climate.ecobee", "dev_ecobee"),
            _entity("fan.ceiling_fan", "dev_ceiling_fan"),
            _entity("fan.living_room_fan", "dev_living_fan"),
            _entity("fan.percentage_full_fan", "dev_percentage_full_fan"),
            _entity("fan.percentage_limited_fan", "dev_percentage_limited_fan"),
            _entity("fan.preset_only_limited_fan", "dev_preset_only_fan"),
            _entity("cover.kitchen_window", "dev_kitchen_window"),
            _entity("sensor.outside_temperature", None),
            _entity("sensor.outside_humidity", None),
            _entity("switch.decorative_lights", None),
            _entity("binary_sensor.movement_backyard", None),
            _entity("sensor.power_meter", None),
        ],
    }


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _new_context(user_id: str | None) -> dict[str, Any]:
    # HA context ids are 26-char ULIDs; 26 hex chars is close enough for tests.
    return {"id": secrets.token_hex(13), "parent_id": None, "user_id": user_id}


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


def _ha_state(entity_id: str, st: dict[str, Any]) -> dict[str, Any]:
    """Full state object, as returned by get_states and REST /api/states."""
    return {
        "entity_id": entity_id,
        "state": st["state"],
        "attributes": dict(st["attributes"]),
        "last_changed": _iso(st["last_changed"]),
        "last_updated": _iso(st["last_updated"]),
        "context": dict(st["context"]),
    }


def _child_context(ctx: dict[str, Any]) -> dict[str, Any] | None:
    """Wire object for a user-less child context (template event of a call). Assumed, not probed on real HA: the
    parent_id must reach the backend for origin tracking. None for every other context (old shapes kept)."""
    if ctx["user_id"] is None and ctx.get("parent_id") is not None:
        return {"id": ctx["id"], "parent_id": ctx["parent_id"], "user_id": None}
    return None


def _compressed(st: dict[str, Any]) -> dict[str, Any]:
    """Compressed state used by subscribe_entities. Real HA sends ``lc`` always and ``lu`` only
    when it differs from ``lc`` (verified against HA 2026.11.3, see probe_real_ha.py)."""
    ctx = st["context"]
    # Real HA (verified on 2025.1.4 after a user toggle): "c" is an object {id, parent_id, user_id}
    # when the state's context has a user, otherwise the plain id.
    out: dict[str, Any] = {
        "s": st["state"],
        "a": dict(st["attributes"]),
        "c": _child_context(ctx) or (ctx["id"] if ctx["user_id"] is None else {"id": ctx["id"], "parent_id": ctx["parent_id"], "user_id": ctx["user_id"]}),
        "lc": st["last_changed"],
    }
    if st["last_updated"] != st["last_changed"]:
        out["lu"] = st["last_updated"]
    return out


def _diff_context(old: dict[str, Any], new: dict[str, Any]) -> Any | None:
    """Context of a state diff, as HA 2026.11.3 sends it (websocket_api/messages.py _state_diff_event): a bare id when
    only the id changed, otherwise a partial dict with just the changed keys (parent_id may be null), None when
    nothing changed (no "c" key)."""
    changed: dict[str, Any] = {}
    if new["id"] != old["id"]:
        changed["id"] = new["id"]
    if new.get("parent_id") != old.get("parent_id"):
        changed["parent_id"] = new.get("parent_id")
    if new["user_id"] != old["user_id"]:
        changed["user_id"] = new["user_id"]
    if not changed:
        return None
    return changed["id"] if set(changed) == {"id"} else changed


def _compressed_diff(old: dict[str, Any], new: dict[str, Any]) -> dict[str, Any]:
    """Diff for an entity whose state and/or attributes changed."""
    # Real HA (verified): "lc" only when the state changed; "lu" only when it differs from "lc".
    # The diff's "c" is a plain id for user-less contexts (physical/automation changes) and an
    # object {id, user_id} when a user is attached (service calls from the API). Snapshot entries
    # always carry "c" as a plain id.
    ctx = new["context"]
    plus: dict[str, Any] = {}
    context = _diff_context(old["context"], ctx)
    if context is not None:
        plus["c"] = context
    if old["state"] != new["state"]:
        plus["s"] = new["state"]
        plus["lc"] = new["last_changed"]
    if new["last_updated"] != new["last_changed"]:
        plus["lu"] = new["last_updated"]
    changed = {
        key: value
        for key, value in new["attributes"].items()
        if old["attributes"].get(key, _MISSING) != value
    }
    if changed:
        plus["a"] = changed
    out: dict[str, Any] = {"+": plus}
    removed = [key for key in old["attributes"] if key not in new["attributes"]]
    if removed:
        out["-"] = {"a": removed}
    return out


def _entity_payload(changes: list["_Change"], filt: frozenset[str] | None) -> dict[str, Any]:
    payload: dict[str, Any] = {}
    for change in changes:
        if filt is not None and change.entity_id not in filt:
            continue
        if change.old is None and change.new is not None:
            payload.setdefault("a", {})[change.entity_id] = _compressed(change.new)
        elif change.new is None and change.old is not None:
            payload.setdefault("r", []).append(change.entity_id)
        elif change.old is not None and change.new is not None:
            payload.setdefault("c", {})[change.entity_id] = _compressed_diff(change.old, change.new)
    return payload


def _result(msg_id: Any, result: Any) -> dict[str, Any]:
    return {"id": msg_id, "type": "result", "success": True, "result": result}


def _error(msg_id: Any, code: str, message: str) -> dict[str, Any]:
    return {"id": msg_id, "type": "result", "success": False, "error": {"code": code, "message": message}}


def _as_list(value: Any) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    if isinstance(value, list):
        return [item for item in value if isinstance(item, str)]
    return []


def _decode(raw: Any) -> Any:
    if isinstance(raw, bytes):
        raw = raw.decode("utf-8", "replace")
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return {"_invalid_json": raw}


def _json_response(connection: ServerConnection, status: int, payload: Any):
    response = connection.respond(status, json.dumps(payload) + "\n")
    response.headers["Content-Type"] = "application/json"
    return response


class _ServiceError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _required(data: dict[str, Any], key: str) -> Any:
    if key not in data:
        raise _ServiceError("invalid_format", f"required key not provided @ data['{key}']")
    return data[key]


def _number(data: dict[str, Any], key: str, lo: float | None, hi: float | None, cast: type = float) -> Any:
    value = _required(data, key)
    if isinstance(value, bool):
        raise _ServiceError("invalid_format", f"expected float for dictionary value @ data['{key}']")
    try:
        num = cast(value)
    except (TypeError, ValueError):
        raise _ServiceError("invalid_format", f"expected float for dictionary value @ data['{key}']") from None
    if (lo is not None and num < lo) or (hi is not None and num > hi):
        raise _ServiceError("invalid_format", f"{key} out of range: {value!r}")
    return num


def _valid_hvac(attrs: dict[str, Any], mode: Any) -> str:
    modes = list(attrs.get("hvac_modes", []))
    if mode not in modes:
        listed = ", ".join(f"'{m}'" for m in modes)
        raise _ServiceError(
            "invalid_format",
            f"expected HVACMode or one of {listed} for dictionary value @ data['hvac_mode']",
        )
    return mode


def _light_on_attrs(attrs: dict[str, Any], data: dict[str, Any]) -> dict[str, Any]:
    if "brightness" in data:
        attrs["brightness"] = _number(data, "brightness", 0, 255, int)
    elif "brightness_pct" in data:
        attrs["brightness"] = round(_number(data, "brightness_pct", 0, 100) * 255 / 100)
    elif "brightness" not in attrs:
        attrs["brightness"] = 255
    if "color_temp_kelvin" in data:
        attrs["color_temp_kelvin"] = _number(data, "color_temp_kelvin", 1, 100000, int)
    return attrs


def _apply_one(domain: str, service: str, state: str, attrs: dict[str, Any], data: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    """Return the (state, attributes) an entity ends up with after one service call."""
    key = (domain, service)
    if key == ("light", "turn_on"):
        return "on", _light_on_attrs(attrs, data)
    if key == ("light", "turn_off"):
        attrs.pop("brightness", None)
        attrs.pop("color_temp_kelvin", None)
        return "off", attrs
    if key == ("light", "toggle"):
        return _apply_one(domain, "turn_off" if state == "on" else "turn_on", state, attrs, data)
    if key == ("switch", "turn_on"):
        return "on", attrs
    if key == ("switch", "turn_off"):
        return "off", attrs
    if key == ("switch", "toggle"):
        return ("off" if state == "on" else "on"), attrs
    if key == ("climate", "set_temperature"):
        if not any(k in data for k in ("temperature", "target_temp_low", "target_temp_high")):
            raise _ServiceError(
                "invalid_format", "one of temperature, target_temp_low, target_temp_high is required"
            )
        if "temperature" in data:
            attrs["temperature"] = _number(data, "temperature", None, None)
        if "target_temp_low" in data:
            attrs["target_temp_low"] = _number(data, "target_temp_low", None, None)
        if "target_temp_high" in data:
            attrs["target_temp_high"] = _number(data, "target_temp_high", None, None)
        if "hvac_mode" in data:
            state = _valid_hvac(attrs, data["hvac_mode"])
        return state, attrs
    if key == ("climate", "set_hvac_mode"):
        return _valid_hvac(attrs, _required(data, "hvac_mode")), attrs
    if key == ("cover", "open_cover"):
        attrs["current_position"] = 100
        return "open", attrs
    if key == ("cover", "close_cover"):
        attrs["current_position"] = 0
        return "closed", attrs
    if key == ("cover", "set_cover_position"):
        position = _number(data, "position", 0, 100, int)
        attrs["current_position"] = position
        return ("open" if position > 0 else "closed"), attrs
    if key == ("cover", "stop_cover"):
        return state, attrs  # HA: stop leaves the position where it is (the demo cover then stays "moving")
    if key == ("media_player", "media_play"):
        return "playing", attrs
    if key == ("media_player", "media_pause"):
        return "paused", attrs
    if key == ("media_player", "media_play_pause"):
        return ("paused" if state == "playing" else "playing"), attrs
    if key == ("media_player", "volume_set"):
        attrs["volume_level"] = _number(data, "volume_level", 0, 1)
        return state, attrs
    if key == ("media_player", "play_media"):
        return state, attrs  # speaker playback: the state is not modelled
    if domain == "fan":
        return _apply_fan(service, state, attrs, data)
    raise _ServiceError("not_found", f"Service {domain}.{service} not found.")


def _apply_fan(service: str, state: str, attrs: dict[str, Any], data: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    """Demo fan semantics: percentage/preset are cleared when off; setting one turns the fan on."""
    if service == "turn_on":
        state = "on"
        if "percentage" in data:
            attrs["percentage"] = _number(data, "percentage", 0, 100, int)
        if "preset_mode" in data:
            attrs["preset_mode"] = _preset(attrs, data["preset_mode"])
        return state, attrs
    if service == "turn_off" or (service == "toggle" and state == "on"):
        attrs["percentage"] = None
        attrs["preset_mode"] = None
        return "off", attrs
    if service == "toggle":
        return _apply_fan("turn_on", state, attrs, {})
    if service == "set_percentage":
        pct = _number(data, "percentage", 0, 100, int)
        if pct == 0:
            return _apply_fan("turn_off", state, attrs, {})
        attrs["percentage"] = pct
        return "on", attrs
    if service == "set_preset_mode":
        attrs["preset_mode"] = _preset(attrs, _required(data, "preset_mode"))
        return "on", attrs
    if service == "oscillate":
        value = _required(data, "oscillating")
        if not isinstance(value, bool):
            raise _ServiceError("invalid_format", "expected bool for dictionary value @ data['oscillating']")
        attrs["oscillating"] = value
        return state, attrs
    if service == "set_direction":
        direction = _required(data, "direction")
        if direction not in ("forward", "reverse"):
            raise _ServiceError("invalid_format", "expected forward or reverse for dictionary value @ data['direction']")
        attrs["direction"] = direction
        return state, attrs
    raise _ServiceError("not_found", f"Service fan.{service} not found.")


def _preset(attrs: dict[str, Any], mode: Any) -> str:
    modes = list(attrs.get("preset_modes") or [])
    if mode not in modes:
        raise _ServiceError("service_validation_error", f"Preset mode {mode} is not supported")
    return mode


def _check_features(domain: str, service: str, entity_id: str, attrs: dict[str, Any], data: dict[str, Any]) -> None:
    """HA rejects actions the entity's supported_features do not allow (verified on the demo:
    cover.set_cover_position on the kitchen window -> service_validation_error, nothing changes)."""
    feats = attrs.get("supported_features")
    if not isinstance(feats, int):
        return
    needed = _REQUIRED_FEATURE.get((domain, service))
    if domain == "fan" and service == "turn_on":
        if "percentage" in data and not feats & 1:
            needed = 1
        if "preset_mode" in data and not feats & 8:
            needed = 8
    if domain == "climate" and service == "set_temperature":
        if "temperature" in data and not feats & 1:
            raise _ServiceError(
                "service_validation_error",
                "Validation error: Set temperature action was used with the target temperature parameter "
                "but the entity does not support it",
            )
        if any(k in data for k in ("target_temp_low", "target_temp_high")) and not feats & 2:
            raise _ServiceError(
                "service_validation_error",
                "Validation error: Set temperature action was used with the target temperature range "
                "parameters but the entity does not support it",
            )
        return
    if needed is not None and not feats & needed:
        raise _ServiceError(
            "service_validation_error",
            f"Validation error: Entity {entity_id} does not support action {domain}.{service}",
        )


class _DevError(Exception):
    """Bad parameters for a /_dev/ endpoint (answered with HTTP 400)."""


def _dev_required(q: dict[str, str], key: str) -> str:
    if key not in q or q[key] == "":
        raise _DevError(f"missing query parameter '{key}'")
    return q[key]


def _dev_json(q: dict[str, str], key: str, default: Any) -> Any:
    if key not in q:
        return default
    try:
        return json.loads(q[key])
    except ValueError:
        raise _DevError(f"'{key}' must be JSON") from None


def _dev_bool(q: dict[str, str], key: str, default: bool) -> bool:
    if key not in q:
        return default
    value = q[key].lower()
    if value in ("1", "true", "yes", "on"):
        return True
    if value in ("0", "false", "no", "off"):
        return False
    raise _DevError(f"'{key}' must be 0/1 (or true/false)")


def _dev_int(text: str, key: str) -> int:
    try:
        return int(text)
    except ValueError:
        raise _DevError(f"'{key}' must be an integer") from None


def _cover_position(attrs: dict[str, Any]) -> float:
    pos = attrs.get("current_position")
    return pos if isinstance(pos, (int, float)) else 0


def _cover_steps(start: float, end: float) -> list[float]:
    """Positions a cover passes through when moving from ``start`` to ``end`` in 10-point steps.
    The last element is ``end``; an empty list means the cover does not move."""
    if start == end:
        return []
    step = 10 if end > start else -10
    points: list[float] = []
    pos = start
    while True:
        pos += step
        if (step > 0 and pos >= end) or (step < 0 and pos <= end):
            points.append(end)
            return points
        points.append(pos)


def _cover_direction(old: dict[str, Any], state: str, attrs: dict[str, Any]) -> str:
    new_pos, old_pos = _cover_position(attrs), _cover_position(old["attributes"])
    if new_pos > old_pos or (new_pos == old_pos and state == "open"):
        return "opening"
    return "closing"


def _synthetic_value(entity_id: str, ts: float) -> str:
    """Deterministic plausible reading at absolute time ``ts`` (same answer on every call)."""
    hour = (ts % 86400) / 3600.0
    cycle = math.sin(2 * math.pi * (hour - 9.0) / 24.0)  # daily peak around 15:00 UTC
    noise = random.Random(f"{entity_id}:{int(ts // 900)}").gauss(0, 1)  # one sample per 15 min
    if entity_id == "sensor.outside_temperature":
        return f"{16.0 + 6.0 * cycle + 0.3 * noise:.1f}"
    if entity_id == "sensor.outside_humidity":
        return f"{round(60 - 15 * cycle + 2 * noise)}"
    if entity_id == "sensor.power_meter":
        return f"{round(800 + 400 * cycle + 50 * noise)}"
    return f"{20 + 2 * cycle + noise:.1f}"


def _parse_time(value: Any) -> float:
    """ISO 8601 string (naive means UTC) or epoch number -> epoch seconds."""
    if isinstance(value, bool):
        raise ValueError(f"invalid time: {value!r}")
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            raise ValueError(f"invalid time: {value!r}") from None
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    raise ValueError(f"invalid time: {value!r}")


@dataclass
class _Change:
    entity_id: str
    old: dict[str, Any] | None
    new: dict[str, Any] | None


class _Connection:
    def __init__(self, ws: ServerConnection) -> None:
        self.ws = ws
        self.lock = asyncio.Lock()
        # subscription id -> entity filter (None = all entities)
        self.entity_subs: dict[Any, frozenset[str] | None] = {}
        # subscription id -> event_type filter (None = all events)
        self.event_subs: dict[Any, str | None] = {}
        # subscription id -> trigger config (subscribe_trigger)
        self.trigger_subs: dict[Any, Any] = {}
        self.tasks: set[asyncio.Task] = set()


# ---------------------------------------------------------------------------
# The fake
# ---------------------------------------------------------------------------

class FakeHA:
    """Asyncio fake of the Home Assistant WebSocket API. See module docstring."""

    def __init__(
        self,
        *,
        token: str = VALID_TOKEN,
        ha_version: str = DEFAULT_HA_VERSION,
        port: int = 0,
        simulate: bool = False,
        simulate_interval: float = 3.0,
        cover_step_seconds: float = 0.0,
        seed: int | None = None,
    ) -> None:
        self.token = token
        self.ha_version = ha_version
        self.port = port  # 0 = ephemeral
        self.simulate = simulate
        self.simulate_interval = simulate_interval
        self.cover_step_seconds = cover_step_seconds
        self._rng = random.Random(seed)
        self.url: str | None = None
        self.http_url: str | None = None

        self.received: list[Any] = []
        self.errors: list[BaseException] = []
        self.connection_count = 0

        self.registry = _default_registry()

        now = time.time()
        self._states: dict[str, dict[str, Any]] = {}
        for entity_id, (state, attrs) in _seed_states().items():
            self._states[entity_id] = {
                "state": state,
                "attributes": attrs,
                "context": _new_context(None),
                "last_changed": now,
                "last_updated": now,
            }

        self._conns: set[_Connection] = set()
        self._server: Server | None = None
        self._respond_to_pings = True
        self._accepting = True
        self._delays: dict[str, float] = {}
        self._failures: list[dict[str, Any]] = []
        self._trigger_rejects: list[tuple[Any, str, str]] = []  # (match or None, code, message)
        self._trigger_delays: list[tuple[Any, float]] = []  # (match or None, seconds)
        self._bg: set[asyncio.Task[Any]] = set()  # simulation loop and cover transitions
        self._transition_gen: dict[str, int] = {}
        self._event_rejects: dict[str, tuple[str, str]] = {}  # event_type -> (code, message) for subscribe_events
        self._snapshot_holds: list[tuple[Any, float]] = []  # (match on entity-id set or None, seconds)
        self._command_errors: dict[str, tuple[str, str]] = {}  # msg type -> (code, message) error reply
        self._call_result_delay = 0.0  # seconds between a call's state changes and its result
        self._child_events: list[tuple[str, str, dict[str, Any]]] = []  # one-shot, next call_service

    # -- lifecycle ----------------------------------------------------------

    async def __aenter__(self) -> "FakeHA":
        await self.start()
        return self

    async def __aexit__(self, *exc_info: Any) -> None:
        await self.stop()

    async def start(self) -> None:
        if self._server is not None:
            return
        self._server = await serve(
            self._handle,
            "127.0.0.1",
            self.port,
            process_request=self._process_request,
            max_size=2**22,
        )
        port = self._server.sockets[0].getsockname()[1]
        self.url = f"ws://127.0.0.1:{port}{WS_PATH}"
        self.http_url = f"http://127.0.0.1:{port}"
        if self.simulate:
            self._spawn(self._simulate_loop())

    async def stop(self) -> None:
        bg = list(self._bg)
        for task in bg:
            task.cancel()
        await asyncio.gather(*bg, return_exceptions=True)
        self._bg.clear()
        if self._server is None:
            return
        server, self._server = self._server, None
        result = server.close()
        if inspect.isawaitable(result):
            await result
        await asyncio.wait_for(server.wait_closed(), timeout=5)

    # -- control hooks ------------------------------------------------------

    @property
    def active_connections(self) -> int:
        return len(self._conns)

    def state_of(self, entity_id: str) -> dict[str, Any] | None:
        st = self._states.get(entity_id)
        return None if st is None else _ha_state(entity_id, st)

    async def set_state(
        self,
        entity_id: str,
        state: str,
        attrs: dict[str, Any] | None = None,
        *,
        replace_attrs: bool = False,
        last_changed: float | None = None,
        parent_id: str | None = None,
    ) -> None:
        """Simulate a physical/out-of-band change. Context has user_id None, and ``parent_id`` when given (a child
        context, as a template event of a call has).

        ``last_changed`` (epoch seconds) overrides HA's last_changed, e.g. to put a change in the past.
        """
        old = self._states.get(entity_id)
        attributes: dict[str, Any] = {} if (old is None or replace_attrs) else dict(old["attributes"])
        attributes.update(attrs or {})
        context = {**_new_context(None), "parent_id": parent_id}
        change = self._commit(entity_id, state, attributes, context, last_changed=last_changed)
        if change is not None:
            await self._broadcast([change])

    async def remove_state(self, entity_id: str) -> None:
        old = self._states.pop(entity_id, None)
        if old is not None:
            await self._broadcast([_Change(entity_id, old, None)])

    async def drop_all_connections(self) -> None:
        """Close every client connection with 1012 (service restart)."""
        conns = list(self._conns)
        await asyncio.gather(
            *(conn.ws.close(code=1012, reason="fake HA restart") for conn in conns),
            return_exceptions=True,
        )

    def set_accepting_connections(self, enabled: bool) -> None:
        """While disabled, new websocket handshakes are answered with HTTP 503."""
        self._accepting = enabled

    def set_respond_to_pings(self, enabled: bool) -> None:
        self._respond_to_pings = enabled

    def set_response_delay(self, seconds: float, command_types: Iterable[str] | None = None) -> None:
        keys = ["*"] if command_types is None else list(command_types)
        for key in keys:
            if seconds > 0:
                self._delays[key] = seconds
            else:
                self._delays.pop(key, None)

    def fail_call_service(
        self,
        message: str = "Simulated failure",
        *,
        code: str = "home_assistant_error",
        times: int | None = 1,
    ) -> None:
        self._failures.append({"code": code, "message": message, "remaining": times})

    def clear_call_service_failures(self) -> None:
        self._failures.clear()

    def fail_command(self, msg_type: str, *, code: str = "unknown_error", message: str = "Injected failure.") -> None:
        """Answer every ``msg_type`` command with an error result (not a fake bug, so ``errors`` stays empty)."""
        self._command_errors[msg_type] = (code, message)

    def clear_command_failures(self) -> None:
        self._command_errors.clear()

    def delay_call_results(self, seconds: float) -> None:
        """Send each call_service result this many seconds after its state changes (real HA: state first)."""
        self._call_result_delay = seconds

    def emit_child_event(self, entity_id: str, state: str, attrs: dict[str, Any] | None = None) -> None:
        """The next call_service also changes ``entity_id`` in a child context (``parent_id`` = the call's context),
        broadcast after the call's own changes and before its result, as a template event entity does."""
        self._child_events.append((entity_id, state, dict(attrs or {})))

    def reject_trigger(self, match: Callable[[Any], bool] | None = None, *,
                       code: str = "invalid_format", message: str = "Unsupported trigger") -> None:
        """Answer matching ``subscribe_trigger`` requests with ``success: false`` (until cleared)."""
        self._trigger_rejects.append((match, code, message))

    def delay_trigger_results(self, seconds: float, match: Callable[[Any], bool] | None = None) -> None:
        """Delay the result of matching ``subscribe_trigger`` requests. The subscription starts when
        the result is sent, so events for it cannot arrive earlier."""
        self._trigger_delays.append((match, seconds))

    def clear_trigger_hooks(self) -> None:
        self._trigger_rejects.clear()
        self._trigger_delays.clear()

    def active_triggers(self) -> list[tuple[Any, Any]]:
        """``(subscription id, trigger config)`` of every live subscription on every connection."""
        return [(sid, cfg) for conn in self._conns for sid, cfg in conn.trigger_subs.items()]

    async def fire_trigger(self, trigger: dict[str, Any], *, match: Callable[[Any], bool] | None = None) -> int:
        """Send ``{"type": "event", ...variables: {"trigger": trigger}}`` on each matching live
        subscription (``match`` gets the stored trigger config). Returns how many were sent."""
        sent = 0
        for conn in list(self._conns):
            for sid, cfg in list(conn.trigger_subs.items()):
                if match is None or match(cfg):
                    await self._send(conn, {"id": sid, "type": "event", "event": {"variables": {"trigger": trigger}}})
                    sent += 1
        return sent

    def reject_event_subscriptions(self, event_type: str, *, code: str = "invalid_format",
                                   message: str = "Event subscription not allowed") -> None:
        """Answer ``subscribe_events`` for ``event_type`` with ``success: false`` (until cleared)."""
        self._event_rejects[event_type] = (code, message)

    def clear_event_rejects(self) -> None:
        self._event_rejects.clear()

    def hold_entity_snapshots(self, seconds: float, match: Callable[[frozenset[str]], bool] | None = None) -> None:
        """Send the initial snapshot event of matching ``subscribe_entities`` requests ``seconds`` after the result
        (the result itself is immediate). Until it arrives the entities have no state on the client."""
        self._snapshot_holds.append((match, seconds))

    def clear_entity_snapshot_holds(self) -> None:
        self._snapshot_holds.clear()

    async def fire_event(self, event_type: str, data: dict[str, Any] | None = None) -> int:
        """Push a bus event (e.g. ``entity_registry_updated``) to each live ``subscribe_events`` subscription
        for that type. Returns how many were sent."""
        sent = 0
        for conn in list(self._conns):
            for sid, et in list(conn.event_subs.items()):
                if et == event_type:
                    event = {
                        "event_type": event_type,
                        "data": dict(data or {}),
                        "origin": "LOCAL",
                        "time_fired": _iso(time.time()),
                        "context": _new_context(None),
                    }
                    await self._send(conn, {"id": sid, "type": "event", "event": event})
                    sent += 1
        return sent

    def received_messages(self, msg_type: str | None = None) -> list[Any]:
        return [
            msg
            for msg in self.received
            if msg_type is None or (isinstance(msg, dict) and msg.get("type") == msg_type)
        ]

    def clear_received(self) -> None:
        self.received.clear()

    # -- HTTP (REST subset) -------------------------------------------------

    async def _process_request(self, connection: ServerConnection, request: Any):
        path = request.path.split("?", 1)[0]
        if path == WS_PATH:
            if not self._accepting:
                return connection.respond(HTTPStatus.SERVICE_UNAVAILABLE, "Home Assistant is restarting\n")
            return None  # proceed with the websocket handshake
        if path == "/api" or path.startswith("/api/"):
            return self._http_api(connection, request, path)
        if path.startswith("/_dev/"):
            return await self._dev_http(connection, request)
        return connection.respond(HTTPStatus.NOT_FOUND, "404: Not Found\n")

    # -- dev endpoints (for curl / frontend development, see module docstring) -----------

    async def _dev_http(self, connection: ServerConnection, request: Any):
        parts = urlsplit(request.path)
        query = {key: values[-1] for key, values in parse_qs(parts.query, keep_blank_values=True).items()}
        try:
            status, body = await self._dev_action(parts.path[len("/_dev/") :], query)
        except _DevError as exc:
            return _json_response(connection, HTTPStatus.BAD_REQUEST, {"ok": False, "error": str(exc)})
        except Exception as exc:  # noqa: BLE001 - report instead of dropping the HTTP connection
            return _json_response(connection, HTTPStatus.INTERNAL_SERVER_ERROR, {"ok": False, "error": repr(exc)})
        return _json_response(connection, status, body)

    async def _dev_action(self, action: str, q: dict[str, str]) -> tuple[int, Any]:
        if action == "drop":
            dropped = len(self._conns)
            await self.drop_all_connections()
            return 200, {"ok": True, "dropped": dropped}
        if action == "set_state":
            entity_id = _dev_required(q, "entity_id")
            attrs = _dev_json(q, "attrs", {})
            if not isinstance(attrs, dict):
                raise _DevError("attrs must be a JSON object")
            await self.set_state(
                entity_id,
                _dev_required(q, "state"),
                attrs,
                replace_attrs=_dev_bool(q, "replace_attrs", False),
            )
            return 200, {"ok": True, "state": self.state_of(entity_id)}
        if action == "remove_state":
            await self.remove_state(_dev_required(q, "entity_id"))
            return 200, {"ok": True}
        if action == "fail_next_call":
            raw_times = q.get("times", "1")
            times = None if raw_times == "all" else _dev_int(raw_times, "times")
            self.fail_call_service(
                q.get("message", "Simulated failure"), code=q.get("code", "home_assistant_error"), times=times
            )
            return 200, {"ok": True, "armed": len(self._failures)}
        if action == "clear_failures":
            self.clear_call_service_failures()
            return 200, {"ok": True}
        if action == "accepting":
            self.set_accepting_connections(_dev_bool(q, "enabled", True))
            return 200, {"ok": True, "accepting": self._accepting}
        if action == "respond_to_pings":
            self.set_respond_to_pings(_dev_bool(q, "enabled", True))
            return 200, {"ok": True, "respond_to_pings": self._respond_to_pings}
        if action == "delay":
            try:
                seconds = float(_dev_required(q, "seconds"))
            except ValueError:
                raise _DevError("seconds must be a number") from None
            command = q.get("command")
            self.set_response_delay(seconds, [command] if command else None)
            return 200, {"ok": True}
        if action == "states":
            return 200, [_ha_state(eid, st) for eid, st in self._states.items()]
        if action == "status":
            return 200, {
                "ok": True,
                "ha_version": self.ha_version,
                "connection_count": self.connection_count,
                "active_connections": self.active_connections,
                "accepting": self._accepting,
                "respond_to_pings": self._respond_to_pings,
                "simulate": self.simulate,
                "cover_step_seconds": self.cover_step_seconds,
                "errors": [repr(e) for e in self.errors],
            }
        return 404, {"ok": False, "error": f"unknown dev endpoint '{action}'"}

    # -- simulation and cover transitions ------------------------------------------------

    def _spawn(self, coro: Any) -> asyncio.Task[Any]:
        task = asyncio.ensure_future(coro)
        self._bg.add(task)
        task.add_done_callback(self._bg.discard)
        return task

    async def _simulate_loop(self) -> None:
        while True:
            await asyncio.sleep(self.simulate_interval)
            try:
                await self._simulate_tick()
            except Exception as exc:  # noqa: BLE001 - keep simulating; surfaced via self.errors
                self.errors.append(exc)

    async def _simulate_tick(self) -> None:
        """Small physical drifts on the outdoor sensors; the backyard motion sensor toggles now and then."""
        rng = self._rng
        for entity_id, step, lo, hi, digits in (
            ("sensor.outside_temperature", 0.2, 5.0, 35.0, 1),
            ("sensor.outside_humidity", 1.0, 20.0, 95.0, 0),
        ):
            cur = self._states.get(entity_id)
            if cur is None:
                continue
            value = min(hi, max(lo, float(cur["state"]) + rng.uniform(-step, step)))
            await self.set_state(entity_id, f"{value:.{digits}f}")
        if rng.random() < 0.15:
            cur = self._states.get("binary_sensor.movement_backyard")
            if cur is not None:
                await self.set_state("binary_sensor.movement_backyard", "off" if cur["state"] == "on" else "on")

    def _spawn_cover_steps(
        self,
        entity_id: str,
        state: str,
        attrs: dict[str, Any],
        steps: list[float],
        direction: str,
        context: dict[str, Any],
    ) -> None:
        gen = self._transition_gen.get(entity_id, 0) + 1
        self._transition_gen[entity_id] = gen
        self._spawn(self._run_cover_steps(entity_id, gen, state, attrs, steps, direction, context))

    async def _run_cover_steps(
        self,
        entity_id: str,
        gen: int,
        state: str,
        attrs: dict[str, Any],
        steps: list[float],
        direction: str,
        context: dict[str, Any],
    ) -> None:
        """One 10-point step every ``cover_step_seconds``; the final step carries the final state.
        A newer command for the same cover (higher generation) takes over and this stops."""
        for pos in steps[:-1]:
            await asyncio.sleep(self.cover_step_seconds)
            cur = self._states.get(entity_id)
            if self._transition_gen.get(entity_id) != gen or cur is None:
                return
            change = self._commit(entity_id, direction, {**cur["attributes"], "current_position": pos}, dict(context))
            if change is not None:
                await self._broadcast([change])
        await asyncio.sleep(self.cover_step_seconds)
        if self._transition_gen.get(entity_id) != gen:
            return
        change = self._commit(entity_id, state, attrs, dict(context))
        if change is not None:
            await self._broadcast([change])

    # -- history ---------------------------------------------------------------------------

    def _history(self, msg: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
        """``history/history_during_period``: ``{entity_id: [{"s", "lu", "a"?}, ...]}``.

        Entry shape is verified against real HA. The data is NOT: real HA only returns recorded
        state changes (a demo sensor that never changed gives a single entry), while the fake
        synthesises a reading every 15 minutes for sensors so the dev frontend has a curve.
        Other entities get their current state only. Unknown entities are omitted, as HA does.
        """
        end = _parse_time(msg["end_time"]) if msg.get("end_time") is not None else time.time()
        start = _parse_time(msg["start_time"]) if msg.get("start_time") is not None else end - 86400
        if end < start:
            raise ValueError("end_time is before start_time")
        minimal = bool(msg.get("minimal_response"))
        no_attributes = bool(msg.get("no_attributes"))
        out: dict[str, list[dict[str, Any]]] = {}
        for entity_id in _as_list(msg.get("entity_ids")):
            st = self._states.get(entity_id)
            if st is None:
                continue
            points = self._history_points(entity_id, st, start, end)
            out[entity_id] = [
                self._history_entry(entity_id, point, index, minimal, no_attributes)
                for index, point in enumerate(points)
            ]
        return out

    def _history_points(self, entity_id: str, st: dict[str, Any], start: float, end: float) -> list[dict[str, Any]]:
        current_ts = st["last_updated"]
        points: list[dict[str, Any]] = []
        if entity_id.split(".", 1)[0] == "sensor":
            step = 900
            ts = math.ceil(start / step) * step
            while ts < min(end, current_ts):
                points.append(
                    {"ts": float(ts), "state": _synthetic_value(entity_id, ts), "attributes": st["attributes"]}
                )
                ts += step
        points.append({"ts": min(current_ts, end), "state": st["state"], "attributes": st["attributes"]})
        return points

    @staticmethod
    def _history_entry(
        entity_id: str, point: dict[str, Any], index: int, minimal: bool, no_attributes: bool
    ) -> dict[str, Any]:
        """Real HA (verified 2026.11.3, minimal_response and full): every entry is compressed,
        ``{"s": state, "lu": epoch}`` plus ``"a"`` unless ``no_attributes``. No entity_id, no ISO times."""
        entry: dict[str, Any] = {"s": point["state"], "lu": point["ts"]}
        if not no_attributes:
            entry["a"] = dict(point["attributes"])
        return entry

    def _http_api(self, connection: ServerConnection, request: Any, path: str):
        if request.headers.get("Authorization") != f"Bearer {self.token}":
            return _json_response(connection, HTTPStatus.UNAUTHORIZED, {"message": "401: Unauthorized"})
        if path in ("/api", "/api/"):
            return _json_response(connection, HTTPStatus.OK, {"message": "API running."})
        if path == "/api/states":
            states = [_ha_state(eid, st) for eid, st in self._states.items()]
            return _json_response(connection, HTTPStatus.OK, states)
        if path.startswith("/api/states/"):
            entity_id = path[len("/api/states/"):]
            st = self._states.get(entity_id)
            if st is None:
                return _json_response(connection, HTTPStatus.NOT_FOUND, {"message": "Entity not found."})
            return _json_response(connection, HTTPStatus.OK, _ha_state(entity_id, st))
        return _json_response(connection, HTTPStatus.NOT_FOUND, {"message": "404: Not Found"})

    # -- websocket connection ------------------------------------------------

    async def _handle(self, ws: ServerConnection) -> None:
        conn = _Connection(ws)
        self.connection_count += 1
        self._conns.add(conn)
        try:
            await ws.send(json.dumps({"type": "auth_required", "ha_version": self.ha_version}))
            if not await self._authenticate(conn):
                return
            async for raw in ws:
                msg = _decode(raw)
                self.received.append(msg)
                if not isinstance(msg, dict):
                    continue
                task = asyncio.ensure_future(self._dispatch(conn, msg))
                conn.tasks.add(task)
                task.add_done_callback(conn.tasks.discard)
        except ConnectionClosed:
            pass
        except Exception as exc:  # pragma: no cover - surfaced via fixture teardown
            self.errors.append(exc)
        finally:
            for task in list(conn.tasks):
                task.cancel()
            self._conns.discard(conn)

    async def _authenticate(self, conn: _Connection) -> bool:
        try:
            raw = await conn.ws.recv()
        except ConnectionClosed:
            return False
        msg = _decode(raw)
        self.received.append(msg)
        if isinstance(msg, dict) and msg.get("type") == "auth" and msg.get("access_token") == self.token:
            await conn.ws.send(json.dumps({"type": "auth_ok", "ha_version": self.ha_version}))
            return True
        await conn.ws.send(
            json.dumps({"type": "auth_invalid", "message": "Invalid access token or password"})
        )
        return False  # returning from the handler closes the connection

    async def _send(self, conn: _Connection, payload: dict[str, Any]) -> None:
        async with conn.lock:
            await self._send_locked(conn, payload)

    async def _send_locked(self, conn: _Connection, payload: dict[str, Any]) -> None:
        try:
            await conn.ws.send(json.dumps(payload))
        except ConnectionClosed:
            pass

    def _delay_for(self, msg_type: Any) -> float:
        return self._delays.get(msg_type, self._delays.get("*", 0.0))

    async def _dispatch(self, conn: _Connection, msg: dict[str, Any]) -> None:
        msg_id = msg.get("id")
        msg_type = msg.get("type")
        try:
            delay = self._delay_for(msg_type)
            if delay > 0:
                await asyncio.sleep(delay)

            if msg_type in self._command_errors:
                code, message = self._command_errors[msg_type]
                await self._send(conn, _error(msg_id, code, message))
            elif msg_type == "ping":
                if self._respond_to_pings:
                    await self._send(conn, {"id": msg_id, "type": "pong"})
            elif msg_type == "get_states":
                states = [_ha_state(eid, st) for eid, st in self._states.items()]
                await self._send(conn, _result(msg_id, states))
            elif msg_type == "subscribe_entities":
                await self._subscribe_entities(conn, msg)
            elif msg_type == "subscribe_events":
                await self._subscribe_events(conn, msg)
            elif msg_type == "unsubscribe_events":
                sub = msg.get("subscription")
                conn.entity_subs.pop(sub, None)
                conn.event_subs.pop(sub, None)
                conn.trigger_subs.pop(sub, None)
                await self._send(conn, _result(msg_id, None))
            elif msg_type == "subscribe_trigger":
                await self._subscribe_trigger(conn, msg)
            elif msg_type == "history/history_during_period":
                try:
                    body = self._history(msg)
                except ValueError as exc:
                    await self._send(conn, _error(msg_id, "invalid_format", str(exc)))
                else:
                    await self._send(conn, _result(msg_id, body))
            elif msg_type == "call_service":
                await self._call_service(conn, msg)
            elif msg_type in REGISTRY_COMMANDS:
                await self._send(conn, _result(msg_id, copy.deepcopy(self.registry[msg_type])))
            else:
                await self._send(conn, _error(msg_id, "unknown_command", "Unknown command."))
        except ConnectionClosed:
            pass
        except Exception as exc:
            self.errors.append(exc)
            await self._send(conn, _error(msg_id, "unknown_error", repr(exc)))

    async def _subscribe_entities(self, conn: _Connection, msg: dict[str, Any]) -> None:
        msg_id = msg.get("id")
        entity_ids = msg.get("entity_ids")
        filt = None if entity_ids is None else frozenset(_as_list(entity_ids))
        hold = max((sec for match, sec in self._snapshot_holds if match is None or match(filt)), default=0.0)
        async with conn.lock:
            # Register and snapshot before any concurrent broadcast can be sent
            # to this connection (broadcasts wait on conn.lock).
            conn.entity_subs[msg_id] = filt
            await self._send_locked(conn, _result(msg_id, None))
            if hold > 0:
                self._spawn(self._late_snapshot(conn, msg_id, filt, hold))
                return
            await self._send_locked(conn, self._snapshot_event(msg_id, filt))

    def _snapshot_event(self, msg_id: Any, filt: frozenset[str] | None) -> dict[str, Any]:
        snapshot = {"a": {eid: _compressed(st) for eid, st in self._states.items() if filt is None or eid in filt}}
        return {"id": msg_id, "type": "event", "event": snapshot}

    async def _late_snapshot(self, conn: _Connection, msg_id: Any, filt: frozenset[str] | None, delay: float) -> None:
        await asyncio.sleep(delay)
        if msg_id not in conn.entity_subs:  # unsubscribed meanwhile
            return
        async with conn.lock:
            await self._send_locked(conn, self._snapshot_event(msg_id, filt))

    async def _subscribe_trigger(self, conn: _Connection, msg: dict[str, Any]) -> None:
        msg_id, trigger = msg.get("id"), msg.get("trigger")
        delays = [seconds for match, seconds in self._trigger_delays if match is None or match(trigger)]
        if delays and max(delays) > 0:
            await asyncio.sleep(max(delays))
        rejects = [(code, message) for match, code, message in self._trigger_rejects if match is None or match(trigger)]
        async with conn.lock:
            if rejects:
                code, message = rejects[-1]
                await self._send_locked(conn, _error(msg_id, code, message))
                return
            # registered under the lock: an event fired meanwhile waits behind this result
            conn.trigger_subs[msg_id] = trigger
            await self._send_locked(conn, _result(msg_id, None))

    async def _subscribe_events(self, conn: _Connection, msg: dict[str, Any]) -> None:
        msg_id = msg.get("id")
        event_type = msg.get("event_type")
        async with conn.lock:
            if event_type in self._event_rejects:
                code, message = self._event_rejects[event_type]
                await self._send_locked(conn, _error(msg_id, code, message))
                return
            conn.event_subs[msg_id] = event_type
            await self._send_locked(conn, _result(msg_id, None))

    async def _call_service(self, conn: _Connection, msg: dict[str, Any]) -> None:
        msg_id = msg.get("id")
        domain = msg.get("domain")
        service = msg.get("service")
        if not isinstance(domain, str) or not isinstance(service, str):
            await self._send(
                conn, _error(msg_id, "invalid_format", "required key not provided @ data['domain']. Got None")
            )
            return
        if (domain, service) not in SUPPORTED_SERVICES:
            await self._send(conn, _error(msg_id, "not_found", f"Service {domain}.{service} not found."))
            return

        failure = self._take_failure()
        if failure is not None:
            await self._send(conn, _error(msg_id, failure["code"], failure["message"]))
            return

        data = msg.get("service_data") or {}
        target = msg.get("target") or {}
        entity_ids = list(
            dict.fromkeys(_as_list(target.get("entity_id")) + _as_list(data.get("entity_id")))
        )
        if not entity_ids:
            await self._send(
                conn,
                _error(
                    msg_id,
                    "invalid_format",
                    "must contain at least one of entity_id, device_id, area_id, floor_id, label_id.",
                ),
            )
            return
        context = _new_context(FAKE_USER_ID)

        try:
            plans = self._plan_service(domain, service, entity_ids, data)
        except _ServiceError as exc:
            await self._send(conn, _error(msg_id, exc.code, exc.message))
            return

        changes: list[_Change] = []
        moving: list[tuple[str, str, dict[str, Any], list[float], str]] = []
        for eid, state, attrs in plans:
            old = self._states.get(eid)
            steps: list[float] = []
            if domain == "cover" and self.cover_step_seconds > 0 and old is not None:
                steps = _cover_steps(_cover_position(old["attributes"]), _cover_position(attrs))
            if steps:
                # the cover starts moving now; it reaches the final state step by step
                direction = _cover_direction(old, state, attrs)
                change = self._commit(eid, direction, dict(old["attributes"]), dict(context))
                moving.append((eid, state, attrs, steps, direction))
            else:
                change = self._commit(eid, state, attrs, dict(context))
            if change is not None:
                changes.append(change)
        # Real HA (verified): the state change is pushed before the command result, so the
        # result is sent after the broadcast.
        await self._broadcast(changes)
        while self._child_events:
            eid, state, attrs = self._child_events.pop(0)
            child = self._commit(eid, state, attrs, {**_new_context(None), "parent_id": context["id"]})
            if child is not None:
                await self._broadcast([child])
        if self._call_result_delay > 0:
            await asyncio.sleep(self._call_result_delay)
        await self._send(conn, _result(msg_id, {"context": context}))
        for eid, state, attrs, steps, direction in moving:
            self._spawn_cover_steps(eid, state, attrs, steps, direction, context)

    def _plan_service(
        self, domain: str, service: str, entity_ids: list[str], data: dict[str, Any]
    ) -> list[tuple[str, str, dict[str, Any]]]:
        """Compute new (state, attrs) for every target without mutating anything."""
        plans = []
        for eid in entity_ids:
            st = self._states.get(eid)
            if st is None or eid.split(".", 1)[0] != domain:
                continue
            _check_features(domain, service, eid, st["attributes"], data)
            state, attrs = _apply_one(domain, service, st["state"], dict(st["attributes"]), data)
            plans.append((eid, state, attrs))
        return plans

    def _take_failure(self) -> dict[str, Any] | None:
        for failure in self._failures:
            if failure["remaining"] is None:
                return failure
            if failure["remaining"] > 0:
                failure["remaining"] -= 1
                return failure
        return None

    def _commit(
        self, entity_id: str, state: str, attributes: dict[str, Any], context: dict[str, Any],
        *, last_changed: float | None = None,
    ) -> _Change | None:
        """Store a new state. Returns None if nothing observable changed (HA fires no event)."""
        now = time.time()
        old = self._states.get(entity_id)
        if old is not None and old["state"] == state and old["attributes"] == attributes:
            return None
        if last_changed is None:
            last_changed = now if (old is None or old["state"] != state) else old["last_changed"]
        new = {
            "state": state,
            "attributes": attributes,
            "context": context,
            "last_changed": last_changed,
            "last_updated": now,
        }
        self._states[entity_id] = new
        return _Change(entity_id, old, new)

    async def _broadcast(self, changes: list[_Change]) -> None:
        if not changes:
            return
        for conn in list(self._conns):
            for sub_id, filt in list(conn.entity_subs.items()):
                payload = _entity_payload(changes, filt)
                if payload:
                    await self._send(conn, {"id": sub_id, "type": "event", "event": payload})
            for sub_id, event_type in list(conn.event_subs.items()):
                if event_type not in (None, "state_changed"):
                    continue
                for change in changes:
                    event = self._state_changed_event(change)
                    await self._send(conn, {"id": sub_id, "type": "event", "event": event})

    @staticmethod
    def _state_changed_event(change: _Change) -> dict[str, Any]:
        source = change.new if change.new is not None else change.old
        assert source is not None
        return {
            "event_type": "state_changed",
            "data": {
                "entity_id": change.entity_id,
                "old_state": None if change.old is None else _ha_state(change.entity_id, change.old),
                "new_state": None if change.new is None else _ha_state(change.entity_id, change.new),
            },
            "origin": "LOCAL",
            "time_fired": _iso(time.time()),
            "context": dict(source["context"]),
        }


async def authenticate(ws: Any, token: str = VALID_TOKEN, timeout: float = 5.0) -> dict[str, Any]:
    """Client-side helper: consume auth_required, send auth, return the reply.

    Must be called before anything else is read from ``ws``. The reply is
    ``auth_ok`` or ``auth_invalid``; the caller asserts which. Every read is
    bounded by ``timeout`` so a missing frame fails instead of hanging.
    """
    first = json.loads(await asyncio.wait_for(ws.recv(), timeout))
    if first.get("type") != "auth_required":
        raise AssertionError(f"expected auth_required, got {first!r}")
    await ws.send(json.dumps({"type": "auth", "access_token": token}))
    return json.loads(await asyncio.wait_for(ws.recv(), timeout))


__all__ = [
    "DEFAULT_HA_VERSION",
    "FAKE_USER_ID",
    "FakeHA",
    "INVALID_TOKEN",
    "VALID_TOKEN",
    "WS_PATH",
    "authenticate",
]
