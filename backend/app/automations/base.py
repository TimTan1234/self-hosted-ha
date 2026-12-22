"""Automation rule DSL (PLAN.md section 8). Importing this module / rule modules runs nothing:
decorators only attach metadata to the function and record it in :data:`REGISTRY`.

    @on_state("outdoor.backyard_motion", to=True)      # trigger
    @condition(lambda ctx: ctx.sun.is_down())           # guards (order of decorators is free)
    @debounce(2)
    async def backyard_light(ctx):
        await ctx.devices["living_room.decor_lights"].turn_on()

Triggers
    ``on_state(alias, to=None, from_=None, attr=None, for_=None, ignore_self=True, ignore_origins=())``
    ``on_time(at="HH:MM" | cron="m h dom mon dow" | sun="sunset"|"sunrise", offset_minutes=0, days=None, jitter_minutes=0)``
    ``on_ha_trigger(trigger)``
Guards
    ``debounce(seconds)`` trailing: runs once, N s after the last trigger
    ``throttle(seconds)`` leading: at most one run per N s
    ``condition(fn)``     ``fn(ctx)`` (sync or async) must be truthy
    Constraints (conditions; false = skipped): ``only_between(start, end)``, ``only_days(...)``,
    ``only_if(alias, value)``, ``only_home(alias, home=True)``
Metadata
    ``rule(name=None, description=None, enabled=True, timeout=None)``

Loop protection (``ignore_self``): the engine runs every action a rule performs with
``source="rule:<name>"``; the resulting ``state_changed`` event carries ``origin="rule:<name>"``
(app/core/origins.py holds the event back until that origin is known). An ``on_state`` trigger
skips events whose origin is its own rule, so ``@on_state("a.light") -> toggle a.light`` runs once
per *external* change instead of looping forever. Rule A -> rule B -> rule A chains are cut with
``ignore_origins={"rule:*"}`` (fnmatch patterns on the origin; ``"physical"`` matches ``None``), and
the engine additionally caps every rule at ``max_runs_per_minute``.
"""

from __future__ import annotations

import inspect
import math
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import timedelta, timezone
from typing import Any

_UNSET: Any = object()
SUN_ENTITY = "sun.sun"

_DAY_NAMES = {"mon": 0, "tue": 1, "wed": 2, "thu": 3, "fri": 4, "sat": 5, "sun": 6}


class RuleDefinitionError(ValueError):
    """Invalid rule declaration."""


# --------------------------------------------------------------------------- value helpers
PRIMARY_KEYS = {
    "light": "on",
    "switch": "on",
    "fan": "on",
    "binary_sensor": "active",
    "event": "last_event_at",
    "cover": "state",
    "climate": "mode",
    "sensor": "value",
    "media_player": "state",
    "camera": "streaming",
    "ev_charger": "status",
    "vehicle": "soc",
}


def primary_value(state: dict[str, Any] | None) -> Any:
    """The business state's primary value, or None when the device is unavailable.

    light/switch/fan -> ``on``; binary_sensor -> ``active``; cover -> ``state`` ("open", "closed",
    "opening"...); climate -> ``mode``; sensor -> ``value``; media_player -> ``state``;
    ev_charger -> ``status``; vehicle -> ``soc``.
    """
    if not state or not state.get("available"):
        return None
    return state.get(PRIMARY_KEYS.get(state.get("type"), "on"))


def matches(spec: Any, value: Any) -> bool:
    """``spec`` is unset (always), a predicate, a collection (membership) or a plain value."""
    if spec is _UNSET:
        return True
    try:
        if callable(spec):
            return bool(spec(value))
        if isinstance(spec, (list, tuple, set, frozenset)):
            return value in spec
        return value == spec
    except Exception:  # noqa: BLE001 - a predicate failing on None/odd values means "no match"
        return False


def compared_value(state: dict[str, Any], attr: str | None) -> Any:
    return state.get(attr) if attr else primary_value(state)


def trigger_value(trig: "StateTrigger", state: dict[str, Any]) -> Any:
    v = compared_value(state, trig.attr)
    return trig.norm(v) if trig.norm is not None else v


def _fmt(v: Any) -> str:
    return getattr(v, "__name__", None) or repr(v) if callable(v) else repr(v)


# --------------------------------------------------------------------------- triggers
@dataclass(frozen=True)
class StateTrigger:
    alias: str
    to: Any = _UNSET
    from_: Any = _UNSET
    attr: str | None = None
    for_: float | None = None
    ignore_self: bool = True
    ignore_origins: frozenset[str] = frozenset()
    kind: str = "state"
    #: maps the compared value before comparing (used by scene auto-triggers: numeric threshold -> bool, so
    #: a change means "crossed" and for_ is not restarted by every reading)
    norm: Callable[[Any], Any] | None = None
    label: str | None = None  # summary override
    event_type: str | None = None  # kind "event": only this event type fires (None = any)
    strict_hold: bool = False  # require a live transition and uninterrupted readings

    def summary(self) -> str:
        if self.label:
            return self.label
        parts = [f"state {self.alias}"]
        if self.attr:
            parts.append(f"attr={self.attr}")
        if self.from_ is not _UNSET:
            parts.append(f"from={_fmt(self.from_)}")
        if self.to is not _UNSET:
            parts.append(f"to={_fmt(self.to)}")
        if self.for_:
            parts.append(f"for={self.for_:g}s")
        return " ".join(parts)


@dataclass(frozen=True)
class TimeTrigger:
    at: str | None = None
    cron: str | None = None
    sun: str | None = None
    offset_minutes: float = 0
    days: frozenset[int] | None = None
    kind: str = "time"
    jitter_minutes: float = 0

    def summary(self) -> str:
        if self.at:
            s = f"time at {self.at}"
        elif self.cron:
            s = f"time cron '{self.cron}'"
        else:
            s = f"time {self.sun}" + (f" {self.offset_minutes:+g}min" if self.offset_minutes else "")
        if self.days is not None:
            names = {v: k for k, v in _DAY_NAMES.items()}
            s += " on " + ",".join(names[d] for d in sorted(self.days))
        if self.jitter_minutes:
            s += f" jitter=0..{self.jitter_minutes:g}min"
        return s


@dataclass(frozen=True)
class HATrigger:
    trigger: dict[str, Any] | list[dict[str, Any]]
    kind: str = "ha_trigger"

    def summary(self) -> str:
        return "HA trigger"


Trigger = StateTrigger | TimeTrigger | HATrigger


def _normalize_days(days: Iterable[int | str] | str | None) -> frozenset[int] | None:
    if days is None:
        return None
    if isinstance(days, str):
        days = {"weekdays": ["mon", "tue", "wed", "thu", "fri"], "weekend": ["sat", "sun"], "daily": list(_DAY_NAMES)}.get(
            days.lower(), [days]
        )
    out: set[int] = set()
    for d in days:
        if isinstance(d, str):
            key = d.strip().lower()[:3]
            if key not in _DAY_NAMES:
                raise RuleDefinitionError(f"unknown day '{d}'")
            out.add(_DAY_NAMES[key])
        elif isinstance(d, int) and not isinstance(d, bool) and 0 <= d <= 6:
            out.add(d)
        else:
            raise RuleDefinitionError(f"invalid day {d!r} (use 0=Mon..6=Sun or names)")
    if not out:
        raise RuleDefinitionError("days must not be empty")
    return frozenset(out)


# --------------------------------------------------------------------------- registry
REGISTRY: dict[str, Callable[..., Any]] = {}
_TRIGGERS = "__automation_triggers__"
_GUARDS = "__automation_guards__"
_META = "__automation_meta__"


def _register(fn: Callable[..., Any]) -> None:
    REGISTRY[f"{fn.__module__}.{fn.__qualname__}"] = fn


def _attach(fn: Callable[..., Any], attr: str, default: Any) -> Any:
    if not callable(fn):
        raise RuleDefinitionError("automation decorators must be applied to a function")
    if not hasattr(fn, attr):
        setattr(fn, attr, default)
    return getattr(fn, attr)


def on_state(
    alias: str,
    to: Any = _UNSET,
    from_: Any = _UNSET,
    attr: str | None = None,
    for_: float | None = None,
    *,
    ignore_self: bool = True,
    ignore_origins: Iterable[str] = (),
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Fire when ``alias`` changes. ``to``/``from_``: value, collection or predicate on the compared value.

    The compared value is the primary value (see :func:`primary_value`) or ``state[attr]``.
    ``for_`` (seconds): fire only if the new value is still current after N s. Transitions from an
    unavailable device, and the initial sync after (re)connect, never fire.
    """
    if for_ is not None and for_ < 0:
        raise RuleDefinitionError("for_ must be >= 0")
    trigger = StateTrigger(alias, to, from_, attr, for_ or None, ignore_self, frozenset(ignore_origins))

    def deco(fn: Callable[..., Any]) -> Callable[..., Any]:
        _attach(fn, _TRIGGERS, []).append(trigger)
        _register(fn)
        return fn

    return deco


def on_time(
    at: str | None = None,
    cron: str | None = None,
    sun: str | None = None,
    offset_minutes: float = 0,
    days: Iterable[int | str] | str | None = None,
    *,
    jitter_minutes: float = 0,
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Fire at a time of day (``at="23:30"``), on a cron schedule, or relative to sunrise/sunset.

    ``days``: ``None`` (every day), ``"weekdays"``, ``"weekend"``, or ints 0=Mon..6=Sun / names.
    ``cron`` is a 5 field crontab string interpreted by APScheduler (day_of_week: mon=0).
    Each occurrence can be delayed by up to ``jitter_minutes`` after applying ``days``.
    """
    if sum(x is not None for x in (at, cron, sun)) != 1:
        raise RuleDefinitionError("on_time needs exactly one of at=, cron=, sun=")
    if at is not None and not re.fullmatch(r"([01]?\d|2[0-3]):[0-5]\d", at):
        raise RuleDefinitionError(f"at must be HH:MM, got {at!r}")
    if sun is not None and sun not in ("sunrise", "sunset"):
        raise RuleDefinitionError("sun must be 'sunrise' or 'sunset'")
    if cron is not None and len(cron.split()) != 5:
        raise RuleDefinitionError("cron must have 5 fields")
    if offset_minutes and sun is None:
        raise RuleDefinitionError("offset_minutes only applies to sun=")
    if not math.isfinite(jitter_minutes) or jitter_minutes < 0:
        raise RuleDefinitionError("jitter_minutes must be finite and >= 0")
    if at is not None:
        h, m = at.split(":")
        at = f"{int(h):02d}:{m}"
    trigger = TimeTrigger(at, cron, sun, offset_minutes, _normalize_days(days), jitter_minutes=jitter_minutes)

    def deco(fn: Callable[..., Any]) -> Callable[..., Any]:
        _attach(fn, _TRIGGERS, []).append(trigger)
        _register(fn)
        return fn

    return deco


def on_ha_trigger(
    trigger: dict[str, Any] | list[dict[str, Any]],
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Fire when Home Assistant matches a native trigger config (dict or list)."""
    ha_trigger = HATrigger(trigger)

    def deco(fn: Callable[..., Any]) -> Callable[..., Any]:
        _attach(fn, _TRIGGERS, []).append(ha_trigger)
        _register(fn)
        return fn

    return deco


def debounce(seconds: float) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Trailing debounce: run once, ``seconds`` after the last trigger."""
    if seconds <= 0:
        raise RuleDefinitionError("debounce seconds must be > 0")

    def deco(fn: Callable[..., Any]) -> Callable[..., Any]:
        _attach(fn, _GUARDS, {})["debounce"] = float(seconds)
        return fn

    return deco


def throttle(seconds: float) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Leading throttle: run at most once per ``seconds``; extra triggers are dropped."""
    if seconds <= 0:
        raise RuleDefinitionError("throttle seconds must be > 0")

    def deco(fn: Callable[..., Any]) -> Callable[..., Any]:
        _attach(fn, _GUARDS, {})["throttle"] = float(seconds)
        return fn

    return deco


def condition(check: Callable[[Any], Any]) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Run only if ``check(ctx)`` is truthy (evaluated right before the run; may be async)."""

    def deco(fn: Callable[..., Any]) -> Callable[..., Any]:
        _attach(fn, _GUARDS, {}).setdefault("conditions", []).append(check)
        return fn

    return deco


def only_if(alias: str, value: Any = True) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Constraint: run only if the primary value of ``alias`` matches ``value`` (value, collection or predicate)."""

    def check(ctx: Any) -> bool:
        return matches(value, primary_value(ctx.devices[alias].state))

    def deco(fn: Callable[..., Any]) -> Callable[..., Any]:
        _attach(fn, _GUARDS, {}).setdefault("aliases", set()).add(alias)
        return condition(check)(fn)

    return deco


def only_home(alias: str, home: bool = True) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Constraint: presence device ``alias`` (e.g. a person/tracker mapped in devices.yaml) says home
    (``home=True``) or away. Home = True / "home" / "on"; an unavailable device passes neither."""
    return only_if(alias, lambda v: v is not None and (v is True or str(v).lower() in ("home", "on")) == home)


def only_days(*days: int | str) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Constraint: run only on these weekdays (same forms as ``on_time(days=)``: names, 0=Mon..6=Sun, "weekdays", "weekend")."""
    wanted = _normalize_days(days[0] if len(days) == 1 and isinstance(days[0], (str, list, tuple, set, frozenset)) else days)
    return condition(lambda ctx: ctx.now().weekday() in wanted)


_SUN_TIME = re.compile(r"(sunrise|sunset)\s*([+-]\s*\d+(?:\.\d+)?)?")


def _minute_of_day(spec: str, ctx: Any) -> float | None:
    """Minutes since midnight for ``"HH:MM"`` or ``"sunrise"/"sunset"[+-N]`` (None if sun unknown)."""
    if m := _SUN_TIME.fullmatch(spec):
        dt = getattr(ctx.sun, "next_rising" if m[1] == "sunrise" else "next_setting")
        if dt is None:
            return None
        offset = timedelta(minutes=float(m[2].replace(" ", "")) if m[2] else 0)
        dt = (dt.astimezone(timezone.utc) + offset).astimezone(dt.tzinfo)  # shift the instant, then local time of day
        return dt.hour * 60 + dt.minute + dt.second / 60
    h, mi = spec.split(":")
    return int(h) * 60 + int(mi)


def only_between(start: str, end: str) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Constraint: run only between ``start`` and ``end`` (start inclusive, end exclusive; crosses midnight
    when start > end). Each is ``"HH:MM"`` or ``"sunrise"``/``"sunset"`` with an offset in minutes
    (``"sunset-30"``). Sun times use the time of day of ``sun.sun`` next_rising/next_setting (<1 min/day
    drift); with the sun unknown the constraint is false."""
    for spec in (start, end):
        if not (_SUN_TIME.fullmatch(spec) or re.fullmatch(r"([01]?\d|2[0-3]):[0-5]\d", spec)):
            raise RuleDefinitionError(f"only_between: bad time {spec!r} (HH:MM or sunrise/sunset[+-min])")

    def check(ctx: Any) -> bool:
        a, b = _minute_of_day(start, ctx), _minute_of_day(end, ctx)
        if a is None or b is None:
            return False
        now = ctx.now()
        t = now.hour * 60 + now.minute + now.second / 60
        return a <= t < b if a <= b else (t >= a or t < b)

    return condition(check)


def rule(
    name: str | None = None, description: str | None = None, enabled: bool = True, timeout: float | None = None
) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    """Optional metadata: rule name (default: function name), description, default enabled, run timeout."""

    def deco(fn: Callable[..., Any]) -> Callable[..., Any]:
        _attach(fn, _META, {}).update(name=name, description=description, enabled=enabled, timeout=timeout)
        return fn

    return deco


# --------------------------------------------------------------------------- rule object
@dataclass(eq=False)
class Rule:
    name: str
    fn: Callable[..., Any]
    triggers: list[Trigger]
    description: str = ""
    module: str = ""
    enabled_default: bool = True
    timeout: float | None = None
    debounce: float | None = None
    throttle: float | None = None
    conditions: list[Callable[[Any], Any]] = field(default_factory=list)
    takes_ctx: bool = True
    guard_aliases: frozenset[str] = frozenset()
    hidden: bool = False  # engine-internal rule (scene auto): not listed, no automation activity / messages

    @classmethod
    def from_function(cls, fn: Callable[..., Any]) -> "Rule":
        triggers = list(getattr(fn, _TRIGGERS, []))
        if not triggers:
            raise RuleDefinitionError(f"{fn.__qualname__} has no trigger")
        guards = getattr(fn, _GUARDS, {})
        meta = getattr(fn, _META, {})
        doc = (inspect.getdoc(fn) or "").strip().splitlines()
        return cls(
            name=meta.get("name") or fn.__name__,
            fn=fn,
            triggers=triggers,
            description=meta.get("description") or (doc[0] if doc else ""),
            module=fn.__module__,
            enabled_default=meta.get("enabled", True),
            timeout=meta.get("timeout"),
            debounce=guards.get("debounce"),
            throttle=guards.get("throttle"),
            conditions=list(guards.get("conditions", [])),
            takes_ctx=len(inspect.signature(fn).parameters) > 0,
            guard_aliases=frozenset(guards.get("aliases", ())),
        )

    def referenced_aliases(self) -> set[str]:
        return set(self.guard_aliases) | {t.alias for t in self.triggers if isinstance(t, StateTrigger)}

    def summaries(self) -> list[str]:
        out = [t.summary() for t in self.triggers]
        if self.debounce:
            out.append(f"debounce {self.debounce:g}s")
        if self.throttle:
            out.append(f"throttle {self.throttle:g}s")
        return out


def rules_from_registry(modules: Iterable[str] | None = None) -> list[Rule]:
    """Build :class:`Rule` objects from the registry (optionally only functions from ``modules``)."""
    wanted = set(modules) if modules is not None else None
    return [Rule.from_function(fn) for fn in REGISTRY.values() if wanted is None or fn.__module__ in wanted]
