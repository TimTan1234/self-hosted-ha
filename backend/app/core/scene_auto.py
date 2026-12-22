"""Scene auto-run: the ``auto`` block of a scene becomes a hidden rule in the automation engine.

Each enabled ``auto`` block is registered as rule ``auto:<scene id>`` (``Rule.hidden``: not listed under
``/api/automations``, no ``automation`` activity). The engine does the state handling (initial sync never
fires, ``for_`` timers are cancelled when the condition breaks and resumed like rule timers, rate cap). Numeric
thresholds use ``StateTrigger.norm`` (value -> "is above/below"), so a trigger fires on the *crossing* and
unavailable / non-numeric values count as "not above" (they reset the state).

Loop safety: the scene runs with origin ``auto:<scene id>`` and its triggers ignore that origin.
"""

from __future__ import annotations

import logging
import math
from datetime import timedelta
from typing import TYPE_CHECKING, Any

from pydantic import BaseModel, Field, model_serializer

from app.automations.base import PRIMARY_KEYS, Rule, StateTrigger, primary_value
from app.core.capabilities import build_state

if TYPE_CHECKING:  # pragma: no cover
    from app.core.mapper import DeviceMapper

log = logging.getLogger(__name__)

MAX_TRIGGERS = 10
MAX_DEVICE_CONDITIONS = 5
MAX_NUMBER = 1e12
#: fields declared numeric / boolean per device type (state keys of core/capabilities.py); everything else is a string
NUMERIC_KEYS: dict[str, frozenset[str]] = {
    "light": frozenset({"brightness", "color_temp_k", "min_color_temp_k", "max_color_temp_k"}),
    "climate": frozenset({"current_temp", "target_temp", "target_temp_low", "target_temp_high", "min_temp", "max_temp"}),
    "cover": frozenset({"position"}),
    "fan": frozenset({"percentage", "percentage_step"}),
    "sensor": frozenset({"value"}),
    "media_player": frozenset({"volume"}),
    "ev_charger": frozenset({"power_kw", "current_a", "current_limit_a", "session_energy_kwh", "charge_duration_s", "duration_limit_hours"}),
    "vehicle": frozenset({"soc", "range_km", "target_soc"}),
}
BOOL_KEYS: dict[str, frozenset[str]] = {
    "light": frozenset({"on"}), "switch": frozenset({"on"}), "fan": frozenset({"on", "oscillating"}),
    "binary_sensor": frozenset({"active", "occupied"}), "camera": frozenset({"streaming"}),
    "media_player": frozenset({"playing"}), "vehicle": frozenset({"charging"}),
}


class AutoTrigger(BaseModel):
    device: str
    kind: str  # "state" | "above" | "below" | "event"
    to: Any = None
    value: Any = None
    attr: str | None = None
    for_minutes: Any = 0
    event_type: Any = None  # kind "event" only

    @model_serializer(mode="wrap")
    def _ser(self, handler: Any) -> dict[str, Any]:
        data = handler(self)
        if data.get("event_type") is None:
            data.pop("event_type", None)
        return data


class AutoBetween(BaseModel):
    from_: str = Field(alias="from")
    to: str

    model_config = {"populate_by_name": True}

    @model_serializer
    def _ser(self) -> dict[str, str]:  # always "from" (never "from_") in the API, WS and DB
        return {"from": self.from_, "to": self.to}


class AutoDeviceCondition(BaseModel):
    device: str
    kind: str
    to: Any = None
    value: Any = None
    attr: str | None = None


class AutoConditions(BaseModel):
    between: AutoBetween | None = None
    days: list[int] | None = None
    devices: list[AutoDeviceCondition] | None = None


class AutoConfig(BaseModel):
    enabled: bool = True
    triggers: list[AutoTrigger]
    conditions: AutoConditions = Field(default_factory=AutoConditions)
    cooldown_minutes: Any = 5
    vacancy_room: str | None = None  # opt-in room and continuity guards for unattended light shutdown

    @model_serializer(mode="wrap")
    def _ser(self, handler: Any) -> dict[str, Any]:
        data = handler(self)
        if self.vacancy_room is None:
            data.pop("vacancy_room", None)  # keep existing scene versions stable
        return data


class AutoStatus(BaseModel):
    last_fired: str | None = None
    last_result: str | None = None
    last_error: str | None = None


def _is_num(v: Any) -> bool:
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return False
    try:
        return math.isfinite(v)
    except OverflowError:  # huge int
        return False


def _in_range(v: Any, lo: float, hi: float) -> bool:
    return _is_num(v) and lo <= v <= hi


def _field_kind(mapper: "DeviceMapper", store: Any, alias: str, attr: str | None) -> str:
    """"num" | "bool" | "str" from the field declared for the device type (not from the current value)."""
    cfg = mapper.get(alias)
    key = attr or PRIMARY_KEYS.get(cfg.type, "on")
    if key in NUMERIC_KEYS.get(cfg.type, ()):
        if cfg.type == "sensor" and attr is None:  # a text sensor is fine for state triggers
            live = store.device_state(alias) if store is not None else None
            if live and live.get("available") and isinstance(live.get("value"), str):
                return "str"
        return "num"
    return "bool" if key in BOOL_KEYS.get(cfg.type, ()) else "str"


def _check_event_leg(cfg: Any, leg: Any, where: str, store: Any, *, with_for: bool) -> list[str]:
    """Event devices (buttons) only have trigger kind "event", which only they have."""
    if leg.kind != "event" or cfg.type != "event":
        return [f"{where}: kind event is only for event devices, and event devices only support kind event"]
    if not with_for:
        return [f"{where}: kind event is a trigger, not a condition"]
    errs = [f"{where}: '{k}' is not allowed for kind event" for k in ("to", "value", "attr") if getattr(leg, k) is not None]
    if isinstance(leg.for_minutes, bool) or leg.for_minutes not in (0, None):
        errs.append(f"{where}: 'for_minutes' is not allowed for kind event")
    et = leg.event_type
    if et is not None:
        live = (store.device_state(leg.device) if store is not None else None) or {}
        known = live.get("event_types") or []
        if not isinstance(et, str) or not et:
            errs.append(f"{where}: 'event_type' must be a string")
        elif known and et not in known:
            errs.append(f"{where}: unknown event_type '{et}' for {leg.device} (known: {', '.join(known)})")
    return errs


def _check_leg(mapper: "DeviceMapper", store: Any, leg: Any, where: str, *, with_for: bool) -> list[str]:
    cfg = mapper.get(leg.device)
    if cfg is None:
        return [f"{where}: unknown device '{leg.device}'"]
    errs: list[str] = []
    if cfg.type == "event" or leg.kind == "event":
        return _check_event_leg(cfg, leg, where, store, with_for=with_for)
    if getattr(leg, "event_type", None) is not None:
        return [f"{where}: 'event_type' is only for kind event"]
    if leg.attr is not None and leg.attr not in build_state(cfg.type, None, cfg.options):
        return [f"{where}: unknown attr '{leg.attr}' for {leg.device} ({cfg.type})"]
    kind = _field_kind(mapper, store, leg.device, leg.attr)
    if leg.kind == "state":
        if leg.value is not None:
            errs.append(f"{where}: 'value' is only for above/below")
        if leg.to is None or not isinstance(leg.to, (bool, str)):
            errs.append(f"{where}: 'to' must be a boolean or a string")
        elif kind == "num":
            errs.append(f"{where}: {leg.device} has a numeric value, use kind above/below")
        elif kind == "bool" and not isinstance(leg.to, bool):
            errs.append(f"{where}: 'to' must be true/false for {leg.device}")
        elif kind == "str" and not isinstance(leg.to, str):
            errs.append(f"{where}: 'to' must be a string for {leg.device}")
        elif isinstance(leg.to, str) and len(leg.to) > 100:
            errs.append(f"{where}: 'to' is too long")
    elif leg.kind in ("above", "below"):
        if leg.to is not None:
            errs.append(f"{where}: 'to' is only for kind state")
        if not _in_range(leg.value, -MAX_NUMBER, MAX_NUMBER):
            errs.append(f"{where}: 'value' must be a finite number (|value| <= 1e12)")
        if kind != "num":
            errs.append(f"{where}: {leg.device}{'.' + leg.attr if leg.attr else ''} value is not numeric (not a numeric field)")
    else:
        errs.append(f"{where}: kind must be state, above, below or event")
    if with_for and not _in_range(leg.for_minutes, 0, 1440):
        errs.append(f"{where}: for_minutes must be a number 0-1440")
    return errs


def validate_auto(mapper: "DeviceMapper", store: Any, auto: AutoConfig, time_re: Any) -> list[str]:
    errs: list[str] = []
    if not 1 <= len(auto.triggers) <= MAX_TRIGGERS:
        errs.append(f"auto.triggers: need 1-{MAX_TRIGGERS} triggers")
    for i, t in enumerate(auto.triggers):
        errs += _check_leg(mapper, store, t, f"auto.triggers[{i}]", with_for=True)
    c = auto.conditions
    if c.between is not None:
        for key, v in (("from", c.between.from_), ("to", c.between.to)):
            if not time_re.fullmatch(v):
                errs.append(f"auto.conditions.between.{key}: must be HH:MM")
        if c.between.from_ == c.between.to:
            errs.append("auto.conditions.between: from and to must differ")
    if c.days is not None and (not c.days or len(set(c.days)) != len(c.days) or not all(1 <= d <= 7 for d in c.days)):
        errs.append("auto.conditions.days: distinct ISO weekdays 1-7 (1=Mon)")
    if c.devices is not None:
        if len(c.devices) > MAX_DEVICE_CONDITIONS:
            errs.append(f"auto.conditions.devices: at most {MAX_DEVICE_CONDITIONS}")
        for i, d in enumerate(c.devices):
            errs += _check_leg(mapper, store, d, f"auto.conditions.devices[{i}]", with_for=False)
    cd = auto.cooldown_minutes
    if not _in_range(cd, 0, 1440):
        errs.append("auto.cooldown_minutes: must be a number 0-1440")
    return errs


# ----------------------------------------------------------------------------- evaluation / rule building
def _predicate(leg: Any) -> Any:
    """Value -> True/False for one leg, or None when the value says nothing (missing / non-numeric)."""
    if leg.kind == "state":
        to = leg.to
        return lambda v: None if v is None else (v == to and isinstance(v, bool) == isinstance(to, bool))
    value = leg.value
    if leg.kind == "above":
        return lambda v: v > value if _is_num(v) else None
    return lambda v: v < value if _is_num(v) else None


def describe_leg(leg: Any) -> str:
    what = f"{leg.device}.{leg.attr}" if leg.attr else leg.device
    if leg.kind == "state":
        return f"{what} = {leg.to}"
    return f"{what} {'>' if leg.kind == 'above' else '<'} {leg.value:g}"


def _device_ok(engine: Any, leg: Any) -> bool:
    cfg = engine.mapper.get(leg.device)
    cur = engine.store.device_state(leg.device) or {}
    if cfg is None or not cur.get("available") or not engine.store.is_connected(cfg.entity):
        return False  # unavailable or its driver is disconnected: never matches
    v = cur.get(leg.attr) if leg.attr else primary_value(cur)
    return _predicate(leg)(v) is True


def _minutes(hhmm: str) -> int:
    return int(hhmm[:2]) * 60 + int(hhmm[3:])


def build_rule(scene_id: str, auto: AutoConfig, run: Any) -> Rule:
    """The hidden engine rule for one scene. ``run(trigger_summary)`` is awaited when the rule fires."""
    origin = f"auto:{scene_id}"
    triggers = []
    for t in auto.triggers:
        if t.kind == "event":
            triggers.append(
                StateTrigger(
                    t.device, kind="event", event_type=t.event_type, ignore_origins=frozenset({"auto:*"}),
                    label=f"auto {t.device} event" + (f" {t.event_type}" if t.event_type else ""),
                )
            )
            continue
        label = f"auto {describe_leg(t)}" + (f" for {t.for_minutes:g}min" if t.for_minutes else "")
        vacancy = auto.vacancy_room is not None
        triggers.append(
            StateTrigger(
                t.device, to=True, attr="occupied" if vacancy else t.attr, for_=t.for_minutes * 60 or None,
                ignore_origins=frozenset({"auto:*"}),  # no scene -> scene chaining at all
                norm=_predicate(t), label=label, strict_hold=vacancy,
            )
        )
    c = auto.conditions
    conditions = []
    if c.between is not None:
        a, b = _minutes(c.between.from_), _minutes(c.between.to)

        def in_window(ctx: Any) -> bool:
            now = ctx.now()
            t = now.hour * 60 + now.minute
            return a <= t < b if a <= b else (t >= a or t < b)

        conditions.append(in_window)
    if c.days is not None:
        wrap = c.between is not None and _minutes(c.between.from_) > _minutes(c.between.to)
        end = _minutes(c.between.to) if wrap else 0

        def day_ok(ctx: Any) -> bool:
            now = ctx.now()
            if wrap and now.hour * 60 + now.minute < end:  # after midnight: the window started yesterday
                now = now - timedelta(days=1)
            return now.isoweekday() in c.days

        conditions.append(day_ok)
    for d in c.devices or []:
        conditions.append(lambda ctx, d=d: _device_ok(ctx._engine, d))

    async def fire(ctx: Any) -> None:
        await run(ctx.trigger)

    return Rule(
        name=origin, fn=fire, triggers=triggers, description=f"scene {scene_id} auto-run", module="scene_auto",
        enabled_default=auto.enabled, conditions=conditions, takes_ctx=True,
        throttle=auto.cooldown_minutes * 60 or None, hidden=True,
        guard_aliases=frozenset(d.device for d in c.devices or []),
    )
