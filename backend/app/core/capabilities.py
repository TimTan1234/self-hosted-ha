"""Capability model (PLAN.md section 5.2).

For every device ``type`` this module defines
* how a raw HA entity state is turned into business state fields (``state``), and
* how a business action is turned into an HA service call (``build_call``).

Every device additionally gets ``available``, ``last_changed`` and ``pending`` (added by
:func:`common_fields`). ``pending`` is tracked by the frontend (optimistic UI), the backend
always reports ``False``.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:  # pragma: no cover
    from app.core.state_store import EntityState

UNAVAILABLE_STATES = frozenset({"unavailable", "unknown"})

# --- HA supported_features bit flags -------------------------------------------------------------
# Copied from Home Assistant core (homeassistant/components/<domain>/__init__.py, IntFlag classes
# CoverEntityFeature, ClimateEntityFeature, FanEntityFeature, MediaPlayerEntityFeature). They are
# part of HA's stable entity API (values have not changed since introduction).
COVER_OPEN, COVER_CLOSE, COVER_SET_POSITION, COVER_STOP = 1, 2, 4, 8
CLIMATE_TARGET_TEMPERATURE, CLIMATE_TARGET_TEMPERATURE_RANGE, CLIMATE_FAN_MODE = 1, 2, 8
FAN_SET_SPEED, FAN_OSCILLATE, FAN_DIRECTION, FAN_PRESET_MODE = 1, 2, 4, 8
MEDIA_PAUSE, MEDIA_VOLUME_SET, MEDIA_PLAY = 1, 4, 16384
# Light uses supported_color_modes (ColorMode enum strings) instead of feature bits.

#: opening/closing for longer than this since last_changed is reported as not moving
COVER_MOVING_STALE_S = 60.0


#: never allowed in scenes / schedules (an unattended start/stop/schedule of the charger is unsafe)
FORBIDDEN_SCENE_ACTIONS = frozenset({("ev_charger", "start"), ("ev_charger", "stop"), ("ev_charger", "schedule")})

#: parameter names each (type, action) accepts; anything else is rejected when saving scenes / schedules
ACCEPTED_PARAMS: dict[tuple[str, str], frozenset[str]] = {
    ("light", "turn_on"): frozenset({"brightness", "color_temp_k", "rgb"}),
    ("light", "set_brightness"): frozenset({"brightness"}),
    ("light", "set_color_temp"): frozenset({"color_temp_k"}),
    ("climate", "set_mode"): frozenset({"mode"}),
    ("climate", "set_fan_mode"): frozenset({"fan_mode"}),
    ("climate", "set_target_temp"): frozenset({"temperature"}),
    ("climate", "set_target_temp_range"): frozenset({"target_temp_low", "target_temp_high"}),
    ("cover", "set_position"): frozenset({"position"}),
    ("fan", "turn_on"): frozenset({"percentage", "preset_mode"}),
    ("fan", "set_percentage"): frozenset({"percentage"}),
    ("fan", "set_preset_mode"): frozenset({"preset_mode"}),
    ("fan", "oscillate"): frozenset({"oscillating"}),
    ("fan", "set_direction"): frozenset({"direction"}),
    ("media_player", "set_volume"): frozenset({"volume"}),
    ("ev_charger", "set_current"): frozenset({"current_a"}),
    ("ev_charger", "schedule"): frozenset({"delay_minutes"}),
    ("ev_charger", "set_duration_limit"): frozenset({"hours"}),
    ("vehicle", "set_target_soc"): frozenset({"target_soc"}),
}


class ActionError(Exception):
    """Invalid action or parameters. ``code`` is machine readable."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class ServiceCall:
    domain: str
    service: str
    data: dict[str, Any] = field(default_factory=dict)


# ----------------------------------------------------------------------------- helpers
def is_available(raw: "EntityState | None", type_: str | None = None) -> bool:
    if type_ == "event":  # "unknown" = never pressed yet; only "unavailable" means offline
        return raw is not None and raw.state != "unavailable"
    return raw is not None and raw.state not in UNAVAILABLE_STATES


def iso_ts(ts: float | None) -> str | None:
    if ts is None:
        return None
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


def _num(
    params: dict[str, Any],
    key: str,
    lo: float | None = None,
    hi: float | None = None,
    *,
    integer: bool = False,
) -> float | int:
    if key not in params or params[key] is None:
        raise ActionError("invalid_params", f"missing parameter '{key}'")
    value = params[key]
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ActionError("invalid_params", f"parameter '{key}' must be a number")
    if lo is not None and value < lo or hi is not None and value > hi:
        raise ActionError("invalid_params", f"parameter '{key}' must be between {lo} and {hi}")
    return int(round(value)) if integer else value


def _str_param(params: dict[str, Any], key: str) -> str:
    value = params.get(key)
    if not isinstance(value, str) or not value:
        raise ActionError("invalid_params", f"parameter '{key}' must be a non-empty string")
    return value


def _features(raw: "EntityState | None") -> int | None:
    """HA ``supported_features`` bitmask, or None when unknown (then nothing is filtered)."""
    if raw is None:
        return None
    value = raw.attributes.get("supported_features")
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _filter(actions: tuple[str, ...], raw: "EntityState | None", required: dict[str, int | None]) -> tuple[str, ...]:
    """Keep actions whose required feature bit is set (``None`` = always available)."""
    feats = _features(raw)
    if feats is None:
        return actions
    return tuple(a for a in actions if (bit := required.get(a)) is None or feats & bit)


# ----------------------------------------------------------------------------- base
class Capability:
    type: str = ""
    domains: tuple[str, ...] = ()
    actions: tuple[str, ...] = ()
    #: actions that are typically driven by sliders; per-device latest-wins coalescing (7.4)
    continuous: frozenset[str] = frozenset()

    def empty(self) -> dict[str, Any]:
        """Type specific fields for an unavailable device."""
        return {}

    def state(self, raw: "EntityState", options: dict[str, Any]) -> dict[str, Any]:
        raise NotImplementedError

    def actions_for(self, raw: "EntityState | None", options: dict[str, Any]) -> tuple[str, ...]:
        """Actions this device supports *right now* (filtered by HA supported_features)."""
        return self.actions

    def build_call(
        self,
        action: str,
        params: dict[str, Any],
        entity_id: str,
        options: dict[str, Any],
        raw: "EntityState | None" = None,
    ) -> ServiceCall:
        raise ActionError("unknown_action", f"type '{self.type}' has no action '{action}'")

    def _check(self, action: str) -> None:
        if action not in self.actions:
            raise ActionError(
                "unknown_action",
                f"type '{self.type}' has no action '{action}' (available: {', '.join(self.actions) or 'none'})",
            )


def _domain(entity_id: str) -> str:
    return entity_id.split(".", 1)[0]


class SwitchCapability(Capability):
    type = "switch"
    domains = ("switch", "input_boolean")
    actions = ("turn_on", "turn_off", "toggle")

    def empty(self) -> dict[str, Any]:
        return {"on": False}

    def state(self, raw, options):
        return {"on": raw.state == "on"}

    def build_call(self, action, params, entity_id, options, raw=None):
        self._check(action)
        return ServiceCall(_domain(entity_id), action, {})


def _ha_brightness(pct: int) -> int:
    """Percent to HA's 0-255, rounded up so a device that truncates on the way back still reports ``pct``."""
    return -(-pct * 255 // 100)


class LightCapability(Capability):
    type = "light"
    domains = ("light",)
    actions = ("turn_on", "turn_off", "toggle", "set_brightness", "set_color_temp")
    continuous = frozenset({"set_brightness", "set_color_temp"})

    def actions_for(self, raw, options):
        modes = raw.attributes.get("supported_color_modes") if raw is not None else None
        if not isinstance(modes, (list, tuple)):
            return self.actions
        dimmable = any(m != "onoff" for m in modes)
        return tuple(
            a
            for a in self.actions
            if not (a == "set_brightness" and not dimmable) and not (a == "set_color_temp" and "color_temp" not in modes)
        )

    def empty(self):
        return {
            "on": False,
            "brightness": None,
            "color_temp_k": None,
            "rgb": None,
            "min_color_temp_k": None,
            "max_color_temp_k": None,
            "color_modes": [],
        }

    def state(self, raw, options):
        a = raw.attributes
        on = raw.state == "on"
        bri = a.get("brightness")
        # HA also derives rgb_color for white modes; only a colour mode (or none reported) means a colour.
        rgb = None if a.get("color_mode") in ("color_temp", "brightness", "white", "onoff") else a.get("rgb_color")
        return {
            "on": on,
            "brightness": round(bri * 100 / 255) if on and isinstance(bri, (int, float)) else None,
            "color_temp_k": a.get("color_temp_kelvin") if on else None,
            "rgb": list(rgb) if on and rgb else None,
            "min_color_temp_k": a.get("min_color_temp_kelvin"),
            "max_color_temp_k": a.get("max_color_temp_kelvin"),
            "color_modes": list(a.get("supported_color_modes") or []),
        }

    def build_call(self, action, params, entity_id, options, raw=None):
        self._check(action)
        if action == "turn_on":
            data: dict[str, Any] = {}
            modes = raw.attributes.get("supported_color_modes") if raw is not None else None
            if isinstance(modes, (list, tuple)):  # known capabilities: reject unsupported params
                if params.get("brightness") is not None and not any(m != "onoff" for m in modes):
                    raise ActionError("invalid_params", "light does not support 'brightness' (on/off only)")
                if params.get("color_temp_k") is not None and "color_temp" not in modes:
                    raise ActionError("invalid_params", "light does not support 'color_temp_k'")
                if params.get("rgb") is not None and not set(modes) & {"hs", "xy", "rgb", "rgbw", "rgbww"}:
                    raise ActionError("invalid_params", "light does not support 'rgb' colors")
            if params.get("brightness") is not None:
                data["brightness"] = _ha_brightness(_num(params, "brightness", 0, 100, integer=True))
            if params.get("color_temp_k") is not None:
                data["color_temp_kelvin"] = _num(params, "color_temp_k", 1000, 40000, integer=True)
            if params.get("rgb") is not None:
                rgb = params["rgb"]
                if (
                    not isinstance(rgb, (list, tuple))
                    or len(rgb) != 3
                    or not all(isinstance(c, int) and not isinstance(c, bool) and 0 <= c <= 255 for c in rgb)
                ):
                    raise ActionError("invalid_params", "parameter 'rgb' must be [r, g, b] with 0-255 ints")
                data["rgb_color"] = list(rgb)
            if data.get("brightness") == 0:
                return ServiceCall("light", "turn_off", {})
            return ServiceCall("light", "turn_on", data)
        if action in ("turn_off", "toggle"):
            return ServiceCall("light", action, {})
        if action == "set_brightness":
            pct = _num(params, "brightness", 0, 100, integer=True)
            if pct == 0:
                return ServiceCall("light", "turn_off", {})
            return ServiceCall("light", "turn_on", {"brightness": _ha_brightness(pct)})
        # set_color_temp
        return ServiceCall(
            "light", "turn_on", {"color_temp_kelvin": _num(params, "color_temp_k", 1000, 40000, integer=True)}
        )


class ClimateCapability(Capability):
    type = "climate"
    domains = ("climate",)
    actions = ("set_mode", "set_target_temp", "set_target_temp_range", "set_fan_mode")
    continuous = frozenset({"set_target_temp", "set_target_temp_range"})

    def actions_for(self, raw, options):
        return _filter(
            self.actions,
            raw,
            {
                "set_target_temp": CLIMATE_TARGET_TEMPERATURE,
                "set_target_temp_range": CLIMATE_TARGET_TEMPERATURE_RANGE,
                "set_fan_mode": CLIMATE_FAN_MODE,
            },
        )

    def empty(self):
        return {
            "mode": None,
            "current_temp": None,
            "target_temp": None,
            "target_temp_low": None,
            "target_temp_high": None,
            "fan_mode": None,
            "hvac_action": None,
            "modes": [],
            "fan_modes": [],
            "min_temp": None,
            "max_temp": None,
        }

    def state(self, raw, options):
        a = raw.attributes
        rng = options.get("temp_range")
        min_t, max_t = a.get("min_temp"), a.get("max_temp")
        if isinstance(rng, (list, tuple)) and len(rng) == 2:
            min_t, max_t = rng
        return {
            "mode": raw.state,
            "current_temp": a.get("current_temperature"),
            "target_temp": a.get("temperature"),
            "target_temp_low": a.get("target_temp_low"),
            "target_temp_high": a.get("target_temp_high"),
            "fan_mode": a.get("fan_mode"),
            "hvac_action": a.get("hvac_action"),
            "modes": list(a.get("hvac_modes") or []),
            "fan_modes": list(a.get("fan_modes") or []),
            "min_temp": min_t,
            "max_temp": max_t,
        }

    def build_call(self, action, params, entity_id, options, raw=None):
        self._check(action)
        if action == "set_mode":
            return ServiceCall("climate", "set_hvac_mode", {"hvac_mode": _str_param(params, "mode")})
        if action == "set_fan_mode":
            return ServiceCall("climate", "set_fan_mode", {"fan_mode": _str_param(params, "fan_mode")})
        lo = hi = None
        rng = options.get("temp_range")
        if isinstance(rng, (list, tuple)) and len(rng) == 2:
            lo, hi = rng
        if action == "set_target_temp_range":
            low = _num(params, "target_temp_low", lo, hi)
            high = _num(params, "target_temp_high", lo, hi)
            if low > high:
                raise ActionError("invalid_params", "'target_temp_low' must not exceed 'target_temp_high'")
            return ServiceCall("climate", "set_temperature", {"target_temp_low": low, "target_temp_high": high})
        if raw is not None and self._is_range_mode(raw):
            raise ActionError(
                "invalid_params",
                f"device is in range mode ('{raw.state}'): use 'set_target_temp_range' with "
                "'target_temp_low' and 'target_temp_high' instead of 'set_target_temp'",
            )
        temp = _num(params, "temperature", lo, hi)
        return ServiceCall("climate", "set_temperature", {"temperature": temp})

    @staticmethod
    def _is_range_mode(raw: "EntityState") -> bool:
        """heat_cool (or any mode where HA exposes a low/high pair instead of one setpoint)."""
        a = raw.attributes
        if raw.state == "heat_cool":
            return True
        return a.get("temperature") is None and (a.get("target_temp_low") is not None or a.get("target_temp_high") is not None)


class CoverCapability(Capability):
    type = "cover"
    domains = ("cover",)
    actions = ("open", "close", "stop", "set_position")
    continuous = frozenset({"set_position"})

    def actions_for(self, raw, options):
        return _filter(
            self.actions,
            raw,
            {"open": COVER_OPEN, "close": COVER_CLOSE, "stop": COVER_STOP, "set_position": COVER_SET_POSITION},
        )

    def empty(self):
        return {"position": None, "moving": False, "state": None}

    def state(self, raw, options):
        pos = raw.attributes.get("current_position")
        in_motion = raw.state in ("opening", "closing")
        # Some covers (and HA's demo cover after stop_cover) stay in opening/closing forever.
        if in_motion and raw.last_changed is not None and time.time() - raw.last_changed > COVER_MOVING_STALE_S:
            in_motion = False
        if not isinstance(pos, (int, float)):
            pos = {"open": 100, "closed": 0}.get(raw.state)
            if pos is None and in_motion:
                pos = 100 if raw.state == "opening" else 0
        return {"position": pos, "moving": in_motion, "state": raw.state}

    def build_call(self, action, params, entity_id, options, raw=None):
        self._check(action)
        if action == "open":
            return ServiceCall("cover", "open_cover", {})
        if action == "close":
            return ServiceCall("cover", "close_cover", {})
        if action == "stop":
            return ServiceCall("cover", "stop_cover", {})
        return ServiceCall("cover", "set_cover_position", {"position": _num(params, "position", 0, 100, integer=True)})


class FanCapability(Capability):
    type = "fan"
    domains = ("fan",)
    actions = ("turn_on", "turn_off", "toggle", "set_percentage", "set_preset_mode", "oscillate", "set_direction")
    continuous = frozenset({"set_percentage"})

    def actions_for(self, raw, options):
        return _filter(
            self.actions,
            raw,
            {
                "set_percentage": FAN_SET_SPEED,
                "set_preset_mode": FAN_PRESET_MODE,
                "oscillate": FAN_OSCILLATE,
                "set_direction": FAN_DIRECTION,
            },
        )

    def empty(self):
        return {
            "on": False,
            "percentage": None,
            "percentage_step": None,
            "preset_mode": None,
            "preset_modes": [],
            "oscillating": None,
            "direction": None,
        }

    def state(self, raw, options):
        a = raw.attributes
        return {
            "on": raw.state == "on",
            "percentage": a.get("percentage"),
            "percentage_step": a.get("percentage_step"),
            "preset_mode": a.get("preset_mode"),
            "preset_modes": list(a.get("preset_modes") or []),
            "oscillating": a.get("oscillating"),
            "direction": a.get("direction"),
        }

    @staticmethod
    def _check_preset(mode: str, raw: "EntityState | None") -> str:
        known = raw.attributes.get("preset_modes") if raw is not None else None
        if isinstance(known, (list, tuple)) and known and mode not in known:
            raise ActionError("invalid_params", f"unknown preset_mode '{mode}' (available: {', '.join(known)})")
        return mode

    def build_call(self, action, params, entity_id, options, raw=None):
        self._check(action)
        if action in ("turn_off", "toggle"):
            return ServiceCall("fan", action, {})
        if action == "turn_on":
            data: dict[str, Any] = {}
            feats = _features(raw)
            if params.get("percentage") is not None:
                if feats is not None and not feats & FAN_SET_SPEED:
                    raise ActionError("invalid_params", "fan does not support 'percentage' (no SET_SPEED)")
                data["percentage"] = _num(params, "percentage", 0, 100, integer=True)
            if params.get("preset_mode") is not None:
                if feats is not None and not feats & FAN_PRESET_MODE:
                    raise ActionError("invalid_params", "fan does not support 'preset_mode' (no PRESET_MODE)")
                data["preset_mode"] = self._check_preset(_str_param(params, "preset_mode"), raw)
            return ServiceCall("fan", "turn_on", data)
        if action == "set_percentage":
            return ServiceCall("fan", "set_percentage", {"percentage": _num(params, "percentage", 0, 100, integer=True)})
        if action == "set_preset_mode":
            return ServiceCall("fan", "set_preset_mode", {"preset_mode": self._check_preset(_str_param(params, "preset_mode"), raw)})
        if action == "oscillate":
            value = params.get("oscillating")
            if not isinstance(value, bool):
                raise ActionError("invalid_params", "parameter 'oscillating' must be a boolean")
            return ServiceCall("fan", "oscillate", {"oscillating": value})
        direction = params.get("direction")
        if direction not in ("forward", "reverse"):
            raise ActionError("invalid_params", "parameter 'direction' must be 'forward' or 'reverse'")
        return ServiceCall("fan", "set_direction", {"direction": direction})


class SensorCapability(Capability):
    type = "sensor"
    domains = ("sensor",)

    def empty(self):
        return {"value": None, "unit": None, "device_class": None}

    def state(self, raw, options):
        value: Any = raw.state
        try:
            num = float(value)
            if math.isfinite(num):
                precision = options.get("precision")
                if isinstance(precision, int) and not isinstance(precision, bool):
                    num = round(num, precision)
                    value = int(num) if precision <= 0 else num
                else:
                    value = num
        except (TypeError, ValueError):
            pass
        return {
            "value": value,
            "unit": options.get("unit", raw.attributes.get("unit_of_measurement")),
            "device_class": raw.attributes.get("device_class"),
        }


class BinarySensorCapability(Capability):
    type = "binary_sensor"
    domains = ("binary_sensor",)

    def empty(self):
        return {"active": False, "device_class": None, "occupied": None}

    def state(self, raw, options):
        # The mapper sets occupied only for known presence sources with a valid on/off state.
        return {"active": raw.state == "on", "device_class": raw.attributes.get("device_class"), "occupied": None}


class EventCapability(Capability):
    """HA ``event`` entity (e.g. a wireless button): state = ISO timestamp of the last event. No actions."""

    type = "event"
    domains = ("event",)

    def empty(self):
        return {"last_event": None, "last_event_at": None, "event_types": [], "device_class": None}

    def state(self, raw, options):
        a = raw.attributes
        try:
            datetime.fromisoformat(raw.state)
            at: str | None = raw.state
        except (TypeError, ValueError):  # "unknown": never pressed
            at = None
        last = a.get("event_type")
        types = a.get("event_types")
        return {
            "last_event": last if isinstance(last, str) else None,
            "last_event_at": at,
            "event_types": [t for t in types if isinstance(t, str)] if isinstance(types, list) else [],
            "device_class": a.get("device_class"),
        }


class MediaPlayerCapability(Capability):
    type = "media_player"
    domains = ("media_player",)
    actions = ("play", "pause", "set_volume", "play_pause")
    continuous = frozenset({"set_volume"})

    def actions_for(self, raw, options):
        return _filter(self.actions, raw, {
            "play": MEDIA_PLAY, "pause": MEDIA_PAUSE, "set_volume": MEDIA_VOLUME_SET,
            "play_pause": MEDIA_PAUSE | MEDIA_PLAY,
        })

    def empty(self):
        return {"playing": False, "volume": None, "title": None, "state": None}

    def state(self, raw, options):
        vol = raw.attributes.get("volume_level")
        title = raw.attributes.get("media_title")
        return {
            "playing": raw.state == "playing",
            "volume": round(vol * 100) if type(vol) in (int, float) and 0 <= vol <= 1 else None,
            "title": title if isinstance(title, str) else None,
            "state": raw.state,
        }

    def build_call(self, action, params, entity_id, options, raw=None):
        self._check(action)
        if action in ("play", "pause", "play_pause"):
            return ServiceCall("media_player", f"media_{action}", {})
        return ServiceCall(
            "media_player", "volume_set", {"volume_level": _num(params, "volume", 0, 100) / 100}
        )


class CameraCapability(Capability):
    type = "camera"
    domains = ("camera",)

    def empty(self):
        return {"streaming": False}

    def state(self, raw, options):
        return {"streaming": raw.state in ("streaming", "recording", "idle")}


class EVChargerCapability(Capability):
    """Feyree charger service (drivers/feyree.py). Entity state = charger status, attributes = its state dict."""

    type = "ev_charger"
    domains = ("ev_charger",)
    actions = ("start", "stop", "set_current", "schedule", "cancel_schedule", "set_duration_limit")

    def empty(self):
        return {
            "status": None, "power_kw": None, "current_a": None, "current_limit_a": None,
            "session_energy_kwh": None, "charge_duration_s": None, "duration_limit_hours": None, "schedule": None, "faults": [],
        }

    def state(self, raw, options):
        a = raw.attributes
        return {
            "status": raw.state,
            "power_kw": a.get("power_kw"),
            "current_a": a.get("current_a"),
            "current_limit_a": a.get("current_limit_a"),
            "session_energy_kwh": a.get("session_energy_kwh"),
            "charge_duration_s": a.get("charge_duration_s"),
            "duration_limit_hours": a.get("duration_limit_hours"),
            "schedule": a.get("schedule"),
            "faults": list(a.get("faults") or []),
        }

    def build_call(self, action, params, entity_id, options, raw=None):
        self._check(action)
        if action == "set_current":
            data = {"current_a": _num(params, "current_a", 1, 80, integer=True)}
        elif action == "schedule":
            data = {"delay_minutes": _num(params, "delay_minutes", 1, 24 * 60, integer=True)}
        elif action == "set_duration_limit":
            data = {"hours": _num(params, "hours", 0, 24, integer=True)}
        else:
            data = {}
        return ServiceCall("ev_charger", action, data)


class VehicleCapability(Capability):
    """Car telemetry from the Feyree charger service. Entity state is `available` once a reading with SoC exists; attributes = soc etc."""

    type = "vehicle"
    domains = ("vehicle",)
    actions = ("set_target_soc",)

    def empty(self):
        return {"soc": None, "range_km": None, "target_soc": None, "charging": None}

    def state(self, raw, options):
        a = raw.attributes
        return {
            "soc": a.get("soc"),
            "range_km": a.get("range_km"),
            "target_soc": a.get("target_soc"),
            "charging": a.get("charging"),  # True/False, None = unknown
        }

    def build_call(self, action, params, entity_id, options, raw=None):
        self._check(action)
        # null switches the charger's auto-stop off
        target = None if params.get("target_soc") is None and "target_soc" in params else _num(params, "target_soc", 50, 100, integer=True)
        return ServiceCall("vehicle", action, {"target_soc": target})


CAPABILITIES: dict[str, Capability] = {
    c.type: c
    for c in (
        SwitchCapability(),
        LightCapability(),
        ClimateCapability(),
        CoverCapability(),
        FanCapability(),
        SensorCapability(),
        BinarySensorCapability(),
        EventCapability(),
        MediaPlayerCapability(),
        CameraCapability(),
        EVChargerCapability(),
        VehicleCapability(),
    )
}

#: HA domain -> device type (used by gen_devices)
DOMAIN_TO_TYPE: dict[str, str] = {
    "switch": "switch",
    "input_boolean": "switch",
    "light": "light",
    "climate": "climate",
    "cover": "cover",
    "fan": "fan",
    "sensor": "sensor",
    "binary_sensor": "binary_sensor",
    "event": "event",
    "media_player": "media_player",
    "camera": "camera",
}


def get_capability(type_: str) -> Capability:
    try:
        return CAPABILITIES[type_]
    except KeyError:
        raise ValueError(f"unknown device type '{type_}' (known: {', '.join(CAPABILITIES)})") from None


def common_fields(raw: "EntityState | None", type_: str | None = None) -> dict[str, Any]:
    return {
        "available": is_available(raw, type_),
        "last_changed": iso_ts(raw.last_changed) if raw is not None else None,
        "pending": False,
    }


def build_state(type_: str, raw: "EntityState | None", options: dict[str, Any]) -> dict[str, Any]:
    cap = get_capability(type_)
    ok = is_available(raw, type_)
    fields = cap.state(raw, options) if ok else cap.empty()  # type: ignore[arg-type]
    if not ok and raw is not None and type_ == "event":  # an offline button keeps what the entity declares
        a = raw.attributes
        types = a.get("event_types")
        fields = {**fields, "event_types": [t for t in types if isinstance(t, str)] if isinstance(types, list) else [], "device_class": a.get("device_class")}
    if not ok and raw is not None and type_ == "sensor":
        fields = {**fields, "unit": options.get("unit", raw.attributes.get("unit_of_measurement"))}
    return {**common_fields(raw, type_), **fields}
