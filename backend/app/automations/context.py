"""Objects handed to a rule function: ``ctx`` and the read/act views behind it.

Rules only ever see business aliases (PLAN.md 10.2); unknown aliases raise ``KeyError``.
"""

from __future__ import annotations

import copy
import logging
from dataclasses import dataclass, field
from datetime import datetime
from typing import TYPE_CHECKING, Any, cast

from app.automations.base import SUN_ENTITY, primary_value

if TYPE_CHECKING:  # pragma: no cover
    from app.automations.aliases import TypedDeviceRegistry
    from app.automations.engine import AutomationEngine, RuleRuntime


class ActionFailed(Exception):
    """An action issued from a rule failed (HA error, timeout, unsupported action...)."""

    def __init__(self, alias: str, action: str, code: str | None, message: str | None) -> None:
        super().__init__(f"{alias}.{action} failed: {code} ({message})")
        self.alias, self.action, self.code, self.message = alias, action, code, message


@dataclass
class StateEvent:
    """What an ``on_state`` trigger saw. ``old``/``new`` are the compared values."""

    alias: str
    entity_id: str
    old: Any
    new: Any
    old_state: dict[str, Any]
    new_state: dict[str, Any]
    origin: str | None  # user:<name> | scene:<id> | rule:<name> | None (physical / external)
    context_id: str | None = None
    user_id: str | None = None


@dataclass
class HATriggerEvent:
    """Variables supplied by HA for a native trigger."""

    data: dict[str, Any]
    origin: None = None

    @property
    def trigger(self) -> dict[str, Any]:
        return self.data.get("trigger", {})


class DeviceView:
    """Read view of one device (trigger-time snapshot, see ``ctx.refresh()``) plus action helpers.

    ``view.state`` is the business state dict; any state key is also an attribute
    (``view.on``, ``view.brightness``, ``view.mode``...). Any action of the device is awaitable:
    ``await view.turn_on(brightness=40)`` == ``await ctx.act(alias, "turn_on", brightness=40)``.
    """

    def __init__(self, ctx: "RuleContext", alias: str) -> None:
        self._ctx = ctx
        self.alias = alias

    @property
    def state(self) -> dict[str, Any]:
        return dict(self._ctx._snapshot.get(self.alias) or {})

    @property
    def value(self) -> Any:
        """Primary value (``on`` / ``active`` / cover state / climate mode / sensor value); None if unavailable."""
        return primary_value(self.state)

    @property
    def last_origin(self) -> str | None:
        """Origin of the latest state change in the context snapshot."""
        return self._ctx._origins.get(self.alias)

    def __getattr__(self, name: str) -> Any:
        if name.startswith("_"):
            raise AttributeError(name)
        state = self.state
        if name in state:
            return state[name]
        if name in (state.get("actions") or ()):
            async def call(**params: Any) -> Any:
                return await self._ctx.act(self.alias, name, **params)

            return call
        raise AttributeError(f"device '{self.alias}' ({state.get('type')}) has no state field or action '{name}'")

    # explicit helpers (IDE friendly)
    async def turn_on(self, **params: Any) -> Any:
        return await self._ctx.act(self.alias, "turn_on", **params)

    async def turn_off(self, **params: Any) -> Any:
        return await self._ctx.act(self.alias, "turn_off", **params)

    async def toggle(self, **params: Any) -> Any:
        return await self._ctx.act(self.alias, "toggle", **params)

    def __repr__(self) -> str:
        return f"<Device {self.alias} {self.value!r}>"


class DeviceRegistry:
    def __init__(self, ctx: "RuleContext") -> None:
        self._ctx = ctx

    def __getitem__(self, alias: str) -> DeviceView:
        if self._ctx._engine.mapper.get(alias) is None:
            raise KeyError(f"unknown device alias '{alias}'")
        return DeviceView(self._ctx, alias)

    def __contains__(self, alias: object) -> bool:
        return isinstance(alias, str) and self._ctx._engine.mapper.get(alias) is not None

    def __iter__(self):
        return iter(self._ctx._engine.mapper.aliases)

    def get(self, alias: str) -> DeviceView | None:
        return self[alias] if alias in self else None


class SceneRunner:
    def __init__(self, ctx: "RuleContext") -> None:
        self._ctx = ctx

    async def run(self, scene_id: str) -> None:
        """Run a scene from scenes.yaml; raises ``KeyError`` (unknown) or :class:`ActionFailed`."""
        eng = self._ctx._engine
        scene = next((s for s in eng.scenes if s.id == scene_id), None)
        if scene is None:
            raise KeyError(f"unknown scene '{scene_id}'")
        results = await eng.actions.run_scene(
            scene, source=f"rule:{self._ctx.rule_name}", origin=f"rule:{self._ctx.rule_name}"
        )
        for r in results:
            if not r.ok:
                raise ActionFailed(r.alias or "?", r.action or "?", r.error, r.message)


class SunView:
    """Sun information from HA's ``sun.sun`` entity (no own astronomy)."""

    def __init__(self, ctx: "RuleContext") -> None:
        self._ctx = ctx

    def _raw(self):
        return self._ctx._engine.store.get_raw(SUN_ENTITY)

    @property
    def known(self) -> bool:
        return self._raw() is not None

    def is_up(self) -> bool:
        raw = self._raw()
        return raw is not None and raw.state == "above_horizon"

    def is_down(self) -> bool:
        """True when ``sun.sun`` says below_horizon. False if the sun state is unknown (check ``known``)."""
        raw = self._raw()
        return raw is not None and raw.state == "below_horizon"

    def _dt(self, key: str) -> datetime | None:
        raw = self._raw()
        value = raw.attributes.get(key) if raw is not None else None
        try:
            return datetime.fromisoformat(value).astimezone(self._ctx._engine.clock.tz) if value else None
        except (TypeError, ValueError):
            return None

    @property
    def next_rising(self) -> datetime | None:
        return self._dt("next_rising")

    @property
    def next_setting(self) -> datetime | None:
        return self._dt("next_setting")

    @property
    def elevation(self) -> float | None:
        raw = self._raw()
        return raw.attributes.get("elevation") if raw is not None else None


@dataclass
class RuleContext:
    rule_name: str
    trigger: str  # trigger summary, e.g. "state outdoor.temp to=<lambda>"
    event: StateEvent | HATriggerEvent | None  # None for time triggers and manual runs
    _engine: "AutomationEngine" = field(repr=False, default=None)  # type: ignore[assignment]
    devices: TypedDeviceRegistry = field(init=False, repr=False)
    scenes: SceneRunner = field(init=False, repr=False)
    sun: SunView = field(init=False, repr=False)
    log: logging.Logger = field(init=False, repr=False)
    _snapshot: dict[str, dict[str, Any]] = field(init=False, repr=False)
    _origins: dict[str, str | None] = field(init=False, repr=False)
    _wait_owner: tuple[RuleRuntime, int] | None = field(init=False, repr=False, default=None)

    def __post_init__(self) -> None:
        self.refresh()
        devices = DeviceRegistry(self)
        self.devices = cast("TypedDeviceRegistry", devices)
        self.scenes = SceneRunner(self)
        self.sun = SunView(self)
        self.log = logging.getLogger(f"automation.{self.rule_name}")

    def refresh(self) -> None:
        """Re-read current device states; ``ctx.devices`` otherwise keeps the trigger-time snapshot."""
        self._snapshot = copy.deepcopy(self._engine.store.device_states())
        self._origins = {
            alias: self._engine.store.last_origin(self._engine.mapper.get(alias).entity)
            for alias in self._snapshot
        }

    def now(self) -> datetime:
        """Current time in the configured timezone."""
        return self._engine.clock.now()

    async def wait_for(self, alias: str, *, to: Any, attr: str | None = None, timeout: float) -> bool:
        """Wait for a current or newly changed business value; return False on timeout."""
        return await self._engine.wait_for_state(self.rule_name, alias, to, attr, timeout, owner=self._wait_owner)

    async def act(self, alias: str, action: str, **params: Any) -> Any:
        """Run a device action as ``rule:<name>``; raises :class:`ActionFailed` on failure."""
        result = await self._engine.actions.execute(alias, action, params, source=f"rule:{self.rule_name}")
        if not result.ok:
            raise ActionFailed(alias, action, result.error, result.message)
        return result
