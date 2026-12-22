"""Automation engine: rule discovery, bus/scheduler wiring, guarded and isolated rule runs.

* ``discover_rules()`` imports AUTOMATIONS_DIR/*.py plus explicitly enabled examples.
* ``AutomationEngine`` subscribes to the bus ``state_changed`` event and to an APScheduler 3.x
  ``AsyncIOScheduler`` (cron jobs for ``at``/``cron``, one-shot date jobs for sun triggers that are
  rescheduled whenever ``sun.sun`` changes).
* Every run is isolated (own try/except, timeout), logged as an activity entry (kind
  "automation") and broadcast as bus topic ``automation``.
* Testability: inject ``clock`` (``ManualClock``) and ``scheduler``; fire triggers by hand with
  :meth:`fire_trigger` / :meth:`run_manual`; ``await engine.wait_idle()`` waits for running rules.
  Missed runs (backend down at trigger time) are not replayed.
"""

from __future__ import annotations

import asyncio
import fnmatch
import importlib
import importlib.util
import inspect
import logging
import random
import sys
import time
from collections import deque
from collections.abc import Callable, Coroutine
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from app.automations.base import (
    REGISTRY,
    SUN_ENTITY,
    HATrigger,
    Rule,
    StateTrigger,
    TimeTrigger,
    _UNSET,
    compared_value,
    trigger_value,
    matches,
    rules_from_registry,
)
from app.automations.clock import Clock, RealClock
from app.automations.context import HATriggerEvent, RuleContext, StateEvent
from app.core.capabilities import build_state
from app.core.db import log_activity_bounded
from app.core.ha_client import HAError, TriggerSubscription

log = logging.getLogger(__name__)
RELOAD_INTERVAL = 1.0


# --------------------------------------------------------------------------- discovery
def _rule_files(extra_dir: Path | str | None, *, include_demo: bool) -> dict[str, Path]:
    directories = []
    if include_demo:
        pkg = importlib.import_module("app.automations.rules")
        directories = [(Path(path), f"{pkg.__name__}.") for path in pkg.__path__]
    if extra_dir is not None:
        directories.append((Path(extra_dir), "automations_user_"))
    return {
        prefix + path.stem: path
        for directory, prefix in directories
        for path in sorted(directory.glob("*.py"))
        if not path.name.startswith("_")
    }


def _load_rule_module(name: str, path: Path) -> list[Rule]:
    previous = {key: fn for key, fn in REGISTRY.items() if fn.__module__ == name}
    for key in previous:
        del REGISTRY[key]
    old_module = sys.modules.get(name)
    try:
        spec = importlib.util.spec_from_file_location(name, path)
        assert spec is not None
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        # Read source directly so rapid edits of equal size can't reuse stale bytecode.
        exec(compile(path.read_bytes(), str(path), "exec"), module.__dict__)
        rules = rules_from_registry([name])
    except BaseException:
        for key in [key for key, fn in REGISTRY.items() if fn.__module__ == name]:
            del REGISTRY[key]
        REGISTRY.update(previous)
        if old_module is None:
            sys.modules.pop(name, None)
        else:
            sys.modules[name] = old_module
        raise
    parent, _, child = name.rpartition(".")
    if parent:
        setattr(sys.modules[parent], child, module)
    return rules


def _forget_rule_module(name: str) -> None:
    module = sys.modules.pop(name, None)
    parent, _, child = name.rpartition(".")
    if module is not None and parent and getattr(sys.modules[parent], child, None) is module:
        delattr(sys.modules[parent], child)
    for key in [key for key, fn in REGISTRY.items() if fn.__module__ == name]:
        del REGISTRY[key]


def discover_rules(extra_dir: Path | str | None = None, *, include_demo: bool = False) -> list[Rule]:
    """Import rule modules and return their rules. Import errors are logged, never raised."""
    rules: list[Rule] = []
    for name, path in _rule_files(extra_dir, include_demo=include_demo).items():
        try:
            rules.extend(_load_rule_module(name, path))
        except Exception:  # noqa: BLE001
            log.exception("could not import rule module %s", name)
    return rules


def required_entities(rules: list[Rule], *, reload_enabled: bool = False) -> set[str]:
    """Entities the engine needs subscribed beyond devices.yaml (``sun.sun`` for sun/darkness logic)."""
    return {SUN_ENTITY} if rules or reload_enabled else set()


# --------------------------------------------------------------------------- runtime
def _same_instant(a: Any, b: Any) -> bool:
    """Equal timestamps compared as instants ("Z" and "+00:00" are the same); unparsable values compare as text."""
    try:
        return datetime.fromisoformat(a) == datetime.fromisoformat(b)
    except (TypeError, ValueError):
        return a == b


@dataclass
class RunResult:
    rule: str
    trigger: str
    ok: bool
    error: str | None = None
    duration_ms: float = 0.0


@dataclass(eq=False)
class RuleRuntime:
    rule: Rule
    enabled: bool = True
    load_error: str | None = None
    last_run: float | None = None
    last_result: str | None = None  # "ok" | "error"
    last_error: str | None = None
    last_duration_ms: float | None = None
    run_count: int = 0
    error_count: int = 0
    skipped_count: int = 0
    last_start: float | None = None  # for throttle
    recent: deque = field(default_factory=lambda: deque(maxlen=1000))
    debounce_handle: Any = None
    rate_limited: bool = False
    ha_subscriptions: list[TriggerSubscription] = field(default_factory=list)
    tasks: set[asyncio.Task[Any]] = field(default_factory=set)
    jitter_handles: set[Any] = field(default_factory=set)
    wait_epoch: int = 0


class AutomationEngine:
    def __init__(
        self,
        *,
        store: Any,
        mapper: Any,
        actions: Any,
        db: Any,
        bus: Any,
        scenes: list[Any] | None = None,
        rules: list[Rule] | None = None,
        timezone: str = "UTC",
        clock: Clock | None = None,
        scheduler: Any = None,
        default_timeout: float = 30.0,
        max_runs_per_minute: int = 60,
        rules_dir: Path | str | None = None,
        reload_enabled: bool = False,
        include_demo: bool = False,
    ) -> None:
        self.store, self.mapper, self.actions, self.db, self.bus = store, mapper, actions, db, bus
        self.scenes = scenes if scenes is not None else []
        self.clock: Clock = clock or RealClock(timezone)
        self.default_timeout = default_timeout
        self.max_runs_per_minute = max_runs_per_minute
        self.random = random.Random()
        self._rules_dir = rules_dir
        self._include_demo = include_demo
        self._reload_enabled = reload_enabled
        self._reload_task: asyncio.Task[None] | None = None
        self._rule_mtimes = self._scan_rule_files()
        self._control_lock = asyncio.Lock()
        self._enabled_overrides: dict[str, bool] = {}
        self._scheduler = scheduler
        self._owns_scheduler = scheduler is None
        self._started = False
        self._unsub: Callable[[], None] | None = None
        client = getattr(actions, "client", None)
        self._ha_client = client if hasattr(client, "subscribe_trigger") else None
        self._ha_trigger_lock = asyncio.Lock()
        self._tasks: set[asyncio.Task[Any]] = set()
        self._state_waits: dict[str, set[Callable[[], None]]] = {}
        self._timers: dict[tuple[str, int], Any] = {}  # for_ timers
        self._preds: dict[tuple[str, int], bool] = {}  # last real predicate of scene (norm) triggers
        self._expired: set[tuple[str, int]] = set()  # for_ timers that expired while HA was disconnected
        self._jobs: dict[tuple[str, int], dict[str, Any]] = {}  # bookkeeping of scheduled time jobs
        self._sun_pending: dict[tuple[str, int], tuple[datetime, datetime]] = {}  # (base, fire)
        self._sun_fired_base: dict[tuple[str, int], datetime] = {}

        self.runtimes: dict[str, RuleRuntime] = {}
        # Ordered by runtime registration and then original trigger index. State changes only
        # visit rules that listen to one of the entity's business aliases.
        self._state_index: dict[str, list[tuple[RuleRuntime, int, StateTrigger]]] = {}
        if rules is None and (rules_dir is not None or reload_enabled or include_demo):
            rules = discover_rules(rules_dir, include_demo=include_demo)
        for rule in rules or []:
            self._register_rule(rule)

    def _register_rule(self, rule: Rule) -> RuleRuntime | None:
        if rule.name in self.runtimes:
            log.error("duplicate rule name '%s' (%s): ignored", rule.name, rule.module)
            return None
        rt = RuleRuntime(
            rule, enabled=rule.enabled_default if rule.hidden else self._enabled_overrides.get(rule.name, rule.enabled_default),
            load_error=self._validate(rule),
        )
        self.runtimes[rule.name] = rt
        if rt.load_error is None:
            self._index_rule(rt)
        if rt.load_error:
            log.warning("rule '%s' not active: %s", rule.name, rt.load_error)
        return rt

    def _index_rule(self, rt: RuleRuntime) -> None:
        for idx, trigger in enumerate(rt.rule.triggers):
            if isinstance(trigger, StateTrigger):
                self._state_index.setdefault(trigger.alias, []).append((rt, idx, trigger))

    def _unindex_rule(self, rt: RuleRuntime) -> None:
        for alias in rt.rule.referenced_aliases():
            entries = self._state_index.get(alias)
            if entries is None:
                continue
            kept = [entry for entry in entries if entry[0] is not rt]
            if kept:
                self._state_index[alias] = kept
            else:
                self._state_index.pop(alias, None)

    def _rebuild_state_index(self) -> None:
        """Rebuild lifecycle ordering from the authoritative runtime dict order."""
        index: dict[str, list[tuple[RuleRuntime, int, StateTrigger]]] = {}
        for rt in self.runtimes.values():
            if rt.load_error is None:
                for idx, trigger in enumerate(rt.rule.triggers):
                    if isinstance(trigger, StateTrigger):
                        index.setdefault(trigger.alias, []).append((rt, idx, trigger))
        self._state_index = index

    def _validate(self, rule: Rule) -> str | None:
        if rule.name.startswith("auto:") and not rule.hidden:
            return "rule names starting with 'auto:' are reserved for scene auto-run"
        for alias in sorted(rule.referenced_aliases()):
            if self.mapper.get(alias) is None:
                return f"unknown device alias '{alias}'"
        for t in rule.triggers:
            if isinstance(t, TimeTrigger) and t.cron is not None:
                from apscheduler.triggers.cron import CronTrigger

                try:
                    CronTrigger.from_crontab(t.cron, timezone=self.clock.tz)
                except ValueError as exc:
                    return f"invalid cron '{t.cron}': {exc}"
            if isinstance(t, StateTrigger):
                cfg = self.mapper.get(t.alias)
                if t.attr is not None:
                    keys = build_state(cfg.type, None, cfg.options)
                    if t.attr not in keys:
                        return (
                            f"unknown attr '{t.attr}' for {t.alias} ({cfg.type}); "
                            f"on_state attr is a business state key: {', '.join(sorted(keys))}"
                        )
        return None

    async def replace_rule(self, name: str, rule: Rule | None) -> None:
        """Add, replace or (``rule=None``) remove one rule at runtime without touching the others."""
        if rule is not None and not rule.hidden:
            raise ValueError("replace_rule only manages hidden rules")
        async with self._control_lock:
            old = self.runtimes.get(name)
            carry = None
            if old is not None:
                if not old.rule.hidden:
                    if old.load_error is None:
                        log.error("rule name '%s' is taken by a Python rule: not replaced", name)
                        return
                    log.warning("rejected Python rule '%s' gives way to the scene auto rule", name)
                    del self.runtimes[name]  # it never runs; the name belongs to the scene rule
                else:
                    carry = old.last_start  # cooldown survives an edit
                    await self._retire_rule(old)
            if rule is None:
                return
            rt = self._register_rule(rule)
            self._rebuild_state_index()
            if rt is not None:
                rt.last_start = carry
            if rt is not None and rt.load_error is None and self._started:
                self._resume_holds([rt])
                await self._sync_ha_triggers(rt)

    async def forget_alias(self, alias: str) -> None:
        """A device was removed: rules using it go inactive and lose their for_ holds, debounce and state waits,
        so a later device with the same alias cannot inherit them."""
        async with self._control_lock:
            for rt in list(self.runtimes.values()):
                if rt.load_error is None and alias in rt.rule.referenced_aliases():
                    rt.load_error = self._validate(rt.rule) or f"unknown device alias '{alias}'"
                    self._unindex_rule(rt)
                    for key in [k for k in self._preds if k[0] == rt.rule.name]:
                        del self._preds[key]
                    self._cancel_pending(rt)
                    if self._started:
                        await self._sync_ha_triggers(rt)

    async def revalidate_rules(self) -> None:
        """A device was added or merged: rules rejected for an unknown alias are validated again and activated."""
        async with self._control_lock:
            revived: list[RuleRuntime] = []
            for rt in self.runtimes.values():
                if rt.load_error and rt.load_error.startswith("unknown device alias"):
                    rt.load_error = self._validate(rt.rule)
                    if rt.load_error is None:
                        revived.append(rt)
            if revived:
                self._rebuild_state_index()
            if self._started and revived:
                self._schedule_time_jobs(revived)
                self.reschedule_sun()
                self._resume_holds(revived)
                for rt in revived:
                    await self._sync_ha_triggers(rt)

    def _active(self):
        return [rt for rt in self.runtimes.values() if rt.load_error is None]

    def _scan_rule_files(self) -> dict[str, tuple[Path, int]]:
        files = {}
        for name, path in _rule_files(self._rules_dir, include_demo=self._include_demo).items():
            try:
                files[name] = (path, path.stat().st_mtime_ns)
            except FileNotFoundError:
                pass  # Atomic saves can replace a file between glob and stat.
        return files

    async def _poll_rules(self) -> None:
        while True:
            await asyncio.sleep(RELOAD_INTERVAL)
            try:
                await self.reload()
            except Exception:  # noqa: BLE001
                log.exception("could not reload automations")

    async def reload(self) -> list[str]:
        """Reload added, edited and removed rule files; return the affected module names."""
        async with self._control_lock:
            files = self._scan_rule_files()
            changed = sorted(
                name for name in files.keys() | self._rule_mtimes.keys()
                if files.get(name) != self._rule_mtimes.get(name)
            )
            previous: dict[str, list[RuleRuntime]] = {name: [] for name in changed}
            for rt in list(self.runtimes.values()):
                if rt.rule.module in previous:
                    previous[rt.rule.module].append(rt)
                    await self._retire_rule(rt)

            loaded: list[Rule] = []
            for name in changed:
                if name not in files:
                    _forget_rule_module(name)
                    continue
                try:
                    loaded.extend(_load_rule_module(name, files[name][0]))
                except Exception as exc:  # noqa: BLE001 - keep the last known entries visible
                    log.exception("could not reload rule module %s", name)
                    for rt in previous[name]:
                        rt.load_error = f"{type(exc).__name__}: {exc}"
                        self.runtimes[rt.rule.name] = rt
            added: list[RuleRuntime] = []
            for rule in loaded:
                rt = self._register_rule(rule)
                if rt is not None and rt.load_error is None:
                    added.append(rt)

            if changed:
                self._rebuild_state_index()

            if self._started and added:
                self._schedule_time_jobs(added)
                self.reschedule_sun()
                self._resume_holds(added)
                for rt in added:
                    await self._sync_ha_triggers(rt)
            self._rule_mtimes = files
            return changed

    # ------------------------------------------------------------------ lifecycle
    async def start(self) -> None:
        async with self._control_lock:
            await self._start()

    async def _start(self) -> None:
        if self._started:
            return
        self._started = True
        try:
            persisted = await self.db.load_automation_states() if self.db is not None else {}
        except Exception:  # noqa: BLE001
            log.exception("could not load automation states")
            persisted = {}
        self._enabled_overrides.update(persisted)
        for name, enabled in self._enabled_overrides.items():
            if name in self.runtimes and not self.runtimes[name].rule.hidden:
                self.runtimes[name].enabled = enabled
        self._unsub = self.bus.subscribe("state_changed", self.handle_state_changed)
        if self._scheduler is None:
            from apscheduler.schedulers.asyncio import AsyncIOScheduler

            self._scheduler = AsyncIOScheduler(timezone=self.clock.tz, event_loop=asyncio.get_running_loop())
        self._schedule_time_jobs()
        self.reschedule_sun()
        if not getattr(self._scheduler, "running", False):
            self._scheduler.start()
        self._resume_holds(self._active())
        for rt in self._active():
            await self._sync_ha_triggers(rt)
        if self._reload_enabled:
            self._reload_task = asyncio.create_task(self._poll_rules())
        log.info("automation engine started: %d rules", len(self.runtimes))

    async def stop(self) -> None:
        async with self._control_lock:
            await self._stop()

    async def _stop(self) -> None:
        if not (self._started or self._tasks or self._state_waits):
            return
        self._started = False
        if self._reload_task is not None:
            self._reload_task.cancel()
            await asyncio.gather(self._reload_task, return_exceptions=True)
            self._reload_task = None
        if self._unsub:
            self._unsub()
            self._unsub = None
        for rt in self.runtimes.values():
            self._cancel_pending(rt)
        for name in list(self._state_waits):
            self._cancel_waits(name)
        if self._scheduler is not None and getattr(self._scheduler, "running", False):
            self._scheduler.shutdown(wait=False)
        for t in list(self._tasks):
            t.cancel()
        await asyncio.gather(*list(self._tasks), return_exceptions=True)
        for rt in self.runtimes.values():
            await self._sync_ha_triggers(rt)
        self._jobs.clear()
        self._sun_pending.clear()
        self._sun_fired_base.clear()
        if self._owns_scheduler:
            self._scheduler = None

    def _spawn(self, rt: RuleRuntime, coro: Coroutine[Any, Any, Any]) -> asyncio.Task[Any]:
        task = asyncio.get_running_loop().create_task(coro)
        self._tasks.add(task)
        rt.tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        task.add_done_callback(rt.tasks.discard)
        return task

    def _cancel_pending(self, rt: RuleRuntime) -> None:
        name = rt.rule.name
        rt.wait_epoch += 1
        if rt.debounce_handle is not None:
            rt.debounce_handle.cancel()
            rt.debounce_handle = None
        for key in [k for k in self._timers if k[0] == name]:
            self._timers.pop(key).cancel()
        self._expired -= {k for k in self._expired if k[0] == name}
        for handle in rt.jitter_handles:
            handle.cancel()
        rt.jitter_handles.clear()
        self._cancel_waits(name)

    async def _retire_rule(self, rt: RuleRuntime) -> None:
        from apscheduler.jobstores.base import JobLookupError

        name = rt.rule.name
        self._unindex_rule(rt)
        del self.runtimes[name]
        for key in [k for k in self._preds if k[0] == name]:
            del self._preds[key]
        self._cancel_pending(rt)
        if self._started:
            for idx, trigger in enumerate(rt.rule.triggers):
                if not isinstance(trigger, TimeTrigger):
                    continue
                key = (name, idx)
                self._jobs.pop(key, None)
                self._sun_pending.pop(key, None)
                self._sun_fired_base.pop(key, None)
                try:
                    self._scheduler.remove_job(f"{name}:{idx}")
                except JobLookupError:
                    pass  # A one-shot job may already have been submitted by the scheduler.
        tasks = tuple(rt.tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await self._sync_ha_triggers(rt)

    async def wait_idle(self) -> None:
        """Wait for rule runs in progress (pending timers / debounces are not awaited)."""
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)
            await asyncio.sleep(0)  # let done-callbacks drop finished tasks (else this can busy-loop)

    # ------------------------------------------------------------------ introspection / control
    def _next_time(self, rt: RuleRuntime) -> str | None:
        """Return a nominal future check, never a promise that conditions will pass."""
        if not rt.enabled or rt.load_error or not self._started:
            return None
        now = self.clock.now()
        times = []
        for idx, trig in enumerate(rt.rule.triggers):
            if not isinstance(trig, TimeTrigger) or trig.jitter_minutes:
                continue
            if trig.sun:
                pending = self._sun_pending.get((rt.rule.name, idx))
                when = pending[1] if pending else None
            else:
                # The diagnostics table stores the initial job time. Recompute
                # after each fire and honour the extra weekday guard.
                ap = self._cron_trigger(trig)
                when = ap.get_next_fire_time(None, now)
                for _ in range(7):
                    if not when or trig.days is None or when.weekday() in trig.days:
                        break
                    tomorrow = (when + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
                    when = ap.get_next_fire_time(None, tomorrow)
            if when and when >= now and (trig.days is None or when.weekday() in trig.days):
                times.append(when)
        return min(times).isoformat() if times else None

    def describe(self, rt: RuleRuntime) -> dict[str, Any]:
        from app.core.control_review import rule_targets

        actions, scenes = rule_targets(rt.rule.fn)
        return {
            "name": rt.rule.name,
            "description": rt.rule.description,
            "module": rt.rule.module,
            "triggers": rt.rule.summaries(),
            "target_aliases": sorted({alias for alias, _ in actions}),
            "target_scenes": sorted(scenes),
            "references": sorted(rt.rule.referenced_aliases()),
            "next_run": self._next_time(rt),
            "enabled": rt.enabled,
            "last_run": datetime.fromtimestamp(rt.last_run, tz=self.clock.tz).isoformat() if rt.last_run else None,
            "last_result": rt.last_result,
            "last_error": rt.last_error,
            "last_duration_ms": rt.last_duration_ms,
            "run_count": rt.run_count,
            "error_count": rt.error_count,
            "skipped_count": rt.skipped_count,
            "load_error": rt.load_error,
        }

    def list(self) -> list[dict[str, Any]]:
        return [self.describe(rt) for rt in sorted(self.runtimes.values(), key=lambda r: r.rule.name) if not rt.rule.hidden]

    def get(self, name: str) -> dict[str, Any] | None:
        rt = self.runtimes.get(name)
        return self.describe(rt) if rt and not rt.rule.hidden else None

    async def set_enabled(self, name: str, enabled: bool) -> dict[str, Any]:
        async with self._control_lock:
            return await self._set_enabled(name, enabled)

    async def _set_enabled(self, name: str, enabled: bool) -> dict[str, Any]:
        rt = self.runtimes[name]  # KeyError -> 404 in the API
        if rt.rule.hidden:
            raise KeyError(name)
        rt.enabled = enabled
        self._enabled_overrides[name] = enabled
        if not enabled:
            self._cancel_pending(rt)
        if self.db is not None:
            await self.db.set_automation_enabled(name, enabled)
        await self._sync_ha_triggers(rt)
        info = self.describe(rt)
        self.bus.publish("automation", {
            "rule": name, "change": "enabled", "enabled": rt.enabled, "next_run": info["next_run"],
        })
        return info

    def scheduled_jobs(self) -> list[dict[str, Any]]:
        """Time jobs as ``{rule, index, kind, summary, next_run}`` (for tests and diagnostics)."""
        return [dict(v, rule=k[0], index=k[1]) for k, v in sorted(self._jobs.items())]

    # ------------------------------------------------------------------ manual firing
    async def run_manual(self, name: str) -> RunResult:
        """Run a rule now, bypassing enabled state, debounce, throttle and conditions."""
        rt = self.runtimes[name]
        if rt.rule.hidden:
            raise KeyError(name)
        if rt.load_error is not None:
            return RunResult(name, "manual", False, rt.load_error)
        return await self._spawn(rt, self._execute(rt, "manual", None, manual=True))

    async def fire_trigger(self, name: str, index: int = 0) -> RunResult | None:
        """Fire time trigger ``index`` of a rule as the scheduler would (guards and days apply)."""
        rt = self.runtimes[name]
        trig = rt.rule.triggers[index]
        if not isinstance(trig, TimeTrigger):
            raise ValueError(f"trigger {index} of '{name}' is not a time trigger")
        return await self._on_time_job(name, index)

    # ------------------------------------------------------------------ native HA triggers
    async def _sync_ha_triggers(self, rt: RuleRuntime) -> None:
        client = self._ha_client
        triggers = [trig for trig in rt.rule.triggers if isinstance(trig, HATrigger)]
        if client is None or not triggers:
            return
        async with self._ha_trigger_lock:
            if not (self._started and self.runtimes.get(rt.rule.name) is rt and rt.enabled and rt.load_error is None):
                while rt.ha_subscriptions:
                    await client.unsubscribe_trigger(rt.ha_subscriptions.pop())
                return
            if rt.ha_subscriptions:
                return

            def on_error(exc: HAError) -> None:
                rt.last_error = f"HA trigger subscription failed: {exc}"
                log.warning("rule '%s': %s", rt.rule.name, rt.last_error)

            for trig in triggers:
                def on_event(variables: dict[str, Any], summary: str = trig.summary()) -> None:
                    if self._started:
                        self._dispatch(rt, summary, HATriggerEvent(variables))

                try:
                    handle = await client.subscribe_trigger(trig.trigger, on_event, on_error=on_error)
                except HAError as exc:
                    on_error(exc)
                else:
                    rt.ha_subscriptions.append(handle)

    # ------------------------------------------------------------------ state triggers
    async def wait_for_state(
        self, name: str, alias: str, to: Any, attr: str | None, timeout: float,
        *, owner: tuple[RuleRuntime, int] | None = None,
    ) -> bool:
        if owner is not None:
            rt, epoch = owner
            if rt.wait_epoch != epoch:
                raise asyncio.CancelledError
        cfg = self.mapper.get(alias)
        if cfg is None:
            raise KeyError(f"unknown device alias '{alias}'")
        if attr is not None and attr not in build_state(cfg.type, None, cfg.options):
            raise ValueError(f"unknown attr '{attr}' for {alias} ({cfg.type})")
        current = self.store.device_state(alias) or {}
        if current.get("available") and matches(to, compared_value(current, attr)):
            return True
        if timeout <= 0:
            return False

        future = asyncio.get_running_loop().create_future()

        def finish(matched: bool) -> None:
            if not future.done():
                future.set_result(matched)

        def on_change(payload: dict[str, Any]) -> None:
            if future.done() or payload.get("sync") or payload["entity_id"] != cfg.entity:
                return
            new = self.mapper.device_state(alias, payload.get("new_state"))
            if new.get("available"):
                old = self.mapper.device_state(alias, payload.get("old_state"))
                value = compared_value(new, attr)
                if (not old.get("available") or value != compared_value(old, attr)) and matches(to, value):
                    finish(True)

        unsub = self.bus.subscribe("state_changed", on_change)
        timer = self.clock.call_later(timeout, lambda: finish(False))
        waits = self._state_waits.setdefault(name, set())

        def cleanup() -> None:
            unsub()
            timer.cancel()
            waits.discard(cancel)
            if not waits and self._state_waits.get(name) is waits:
                self._state_waits.pop(name)

        def cancel() -> None:
            future.cancel()
            cleanup()

        waits.add(cancel)
        try:
            return await future
        finally:
            cleanup()

    def _cancel_waits(self, name: str) -> None:
        for cancel in tuple(self._state_waits.get(name, ())):
            cancel()

    def _resume_holds(self, runtimes: list[RuleRuntime]) -> None:
        for entity_id, raw in self.store.raw_states().items():
            self._handle_state_changed({"entity_id": entity_id, "new_state": raw, "sync": True}, runtimes)

    def handle_state_changed(self, payload: dict[str, Any]) -> None:
        """Bus handler (sync, never raises)."""
        try:
            self._handle_state_changed(payload)
        except Exception:  # noqa: BLE001
            log.exception("automation state handler failed")

    def _handle_state_changed(self, p: dict[str, Any], runtimes: list[RuleRuntime] | None = None) -> None:
        entity_id = p["entity_id"]
        if runtimes is None and entity_id == SUN_ENTITY and self._started:
            self.reschedule_sun()
        aliases = self.mapper.aliases_for_entity(entity_id)
        old_raw, new_raw = p.get("old_state"), p.get("new_state")
        sync = bool(p.get("sync"))  # (re)subscribe snapshot: never fires, may start/resume a for_ timer
        if aliases and new_raw is None:  # entity removed: pending for_ timers are void
            for alias in aliases:
                for rt, idx, trig in self._state_index.get(alias, ()):
                    if runtimes is not None and not any(candidate is rt for candidate in runtimes):
                        continue
                    if trig.strict_hold:
                        self._preds.pop((rt.rule.name, idx), None)
                    self._expired.discard((rt.rule.name, idx))
                    timer = self._timers.pop((rt.rule.name, idx), None)
                    if timer is not None:
                        timer.cancel()
            return
        if not aliases or (old_raw is None and not sync):  # initial sync never triggers
            return
        fired_events: set[tuple[str, str]] = set()  # one press fires each rule once, even with repeated triggers
        allowed = None if runtimes is None else {id(candidate) for candidate in runtimes}
        for alias in aliases:
            entries = self._state_index.get(alias, ())
            if not entries:
                continue
            old_s = self.mapper.device_state(alias, old_raw)
            new_s = self.mapper.device_state(alias, new_raw)
            for rt, idx, trig in entries:
                # A subset is used by hold resumption; stale runtimes can never be dispatched.
                if (allowed is not None and id(rt) not in allowed) or self.runtimes.get(rt.rule.name) is not rt or rt.load_error is not None:
                    continue
                if trig.kind == "event" and (rt.rule.name, alias) in fired_events:
                    continue
                if self._on_state_trigger(rt, idx, trig, entity_id, old_s, new_s, p, sync) is True:
                    fired_events.add((rt.rule.name, alias))

    def _on_norm_trigger(self, rt, idx, trig, entity_id, old_s, new_s, p, sync) -> None:
        """Scene auto triggers: fire when the predicate goes False -> True across real values.

        Normally an indeterminate value preserves a pending hold. A strict hold requires a new
        observed transition after a gap, even if a reconnect snapshot has the same value."""
        key = (rt.rule.name, idx)
        new_p = trigger_value(trig, new_s) if new_s.get("available") else None
        if trig.strict_hold and (sync or new_p is None or trigger_value(trig, old_s) is None):
            self._preds.pop(key, None)
            self._expired.discard(key)
            timer = self._timers.pop(key, None)
            if timer is not None:
                timer.cancel()
            return
        if new_p is None:
            return
        prev = self._preds.get(key)
        if prev is None and not sync and old_s.get("available"):
            prev = trig.norm(compared_value(old_s, trig.attr))
        self._preds[key] = new_p
        fire_expired = key in self._expired
        self._expired.discard(key)
        if not new_p:
            timer = self._timers.pop(key, None)
            if timer is not None:
                timer.cancel()
            return
        if not rt.enabled:
            return
        if prev is True:
            if not (sync and fire_expired):
                return  # unchanged: a pending hold keeps running, a completed one stays completed
        elif prev is None:
            return  # first value we ever see for this trigger: never fires and never arms a hold
        origin = None if sync else p.get("origin")
        if any(fnmatch.fnmatchcase(origin or "physical", pat) for pat in trig.ignore_origins):
            return
        event = StateEvent(
            trig.alias, entity_id, prev, new_p, old_s, new_s, origin, p.get("context_id"), p.get("user_id")
        )
        summary = trig.summary()
        timer = self._timers.pop(key, None)
        if timer is not None:
            timer.cancel()
        if sync and prev is True:  # hold elapsed while the driver was blind
            self._dispatch(rt, summary, event)
        elif trig.for_:
            self._timers[key] = self.clock.call_later(trig.for_, lambda: self._after_for(key, rt, trig, summary, event))
        elif not sync:
            self._dispatch(rt, summary, event)

    def _on_event_trigger(self, rt, trig, entity_id, old_s, new_s, p, sync) -> bool:
        """Fire when ``last_event_at`` changes to a new timestamp. Never on a snapshot (``sync``: initial / resync),
        and never when the previous state was unavailable (HA restart restores the old timestamp)."""
        if sync or p.get("old_state") is None or not rt.enabled:
            return False
        if not old_s.get("available") or not new_s.get("available"):
            return False
        at = new_s.get("last_event_at")
        if at is None or _same_instant(at, old_s.get("last_event_at")):
            return False
        if trig.event_type is not None and new_s.get("last_event") != trig.event_type:
            return False
        origin = p.get("origin")
        if any(fnmatch.fnmatchcase(origin or "physical", pat) for pat in trig.ignore_origins):
            return False
        event = StateEvent(
            trig.alias, entity_id, old_s.get("last_event_at"), at, old_s, new_s, origin, p.get("context_id"), p.get("user_id")
        )
        self._dispatch(rt, trig.summary(), event)
        return True

    def _on_state_trigger(self, rt, idx, trig, entity_id, old_s, new_s, p, sync=False) -> None:
        if trig.kind == "event":
            return self._on_event_trigger(rt, trig, entity_id, old_s, new_s, p, sync)  # type: ignore[return-value]
        if trig.norm is not None:
            return self._on_norm_trigger(rt, idx, trig, entity_id, old_s, new_s, p, sync)
        key = (rt.rule.name, idx)
        old_v, new_v = trigger_value(trig, old_s), trigger_value(trig, new_s)
        changed = p.get("old_state") is not None and old_v != new_v
        if sync:
            # snapshot never fires a plain change; for_ rules with a plain `to` resume from HA's last_changed
            if not trig.for_:
                return
            valid = new_s.get("available") and matches(trig.to, new_v)
            fire_expired = key in self._expired and not changed and p.get("old_state") is not None and valid
            self._expired.discard(key)
            if not changed and p.get("old_state") is not None and valid and key in self._timers:
                return  # unchanged across reconnect: pending timer stays
            timer = self._timers.pop(key, None)  # invalidated by the snapshot (or none): decide afresh
            if timer is not None:
                timer.cancel()
            if trig.to is _UNSET or trig.from_ is not _UNSET:
                return
        elif old_v == new_v:
            return
        timer = self._timers.pop(key, None)  # any change of the watched value restarts for_
        if timer is not None:
            timer.cancel()
        if not rt.enabled or not new_s.get("available") or not (sync or old_s.get("available")):
            return
        origin = None if sync else p.get("origin")
        if trig.ignore_self and origin == f"rule:{rt.rule.name}":
            return
        if any(fnmatch.fnmatchcase(origin or "physical", pat) for pat in trig.ignore_origins):
            return
        if not (matches(trig.from_, old_v) and matches(trig.to, new_v)):
            return
        delay = trig.for_
        if sync and trig.attr is None and trig.norm is None:  # last_changed tracks the primary state only; attr rules hold afresh
            last_changed = getattr(p["new_state"], "last_changed", None)
            if last_changed:
                delay = trig.for_ - (self.clock.now().timestamp() - last_changed)
            if fire_expired:
                delay = 0
        event = StateEvent(
            trig.alias, entity_id, old_v, new_v, old_s, new_s, origin, p.get("context_id"), p.get("user_id")
        )
        summary = trig.summary()
        if sync and delay <= 0:
            if changed or fire_expired:  # changed while disconnected and already elapsed: rule never saw it
                self._dispatch(rt, summary, event)
            # else startup: assume it fired before shutdown
        elif trig.for_:
            self._timers[key] = self.clock.call_later(delay, lambda: self._after_for(key, rt, trig, summary, event))
        else:
            self._dispatch(rt, summary, event)

    def _after_for(self, key, rt: RuleRuntime, trig: StateTrigger, summary: str, event: StateEvent) -> None:
        self._timers.pop(key, None)
        if not self.store.is_connected(event.entity_id):
            if not trig.strict_hold:  # only ordinary holds can be resumed by the next snapshot
                self._expired.add(key)
            return
        cur = self.store.device_state(trig.alias) or {}
        if not cur.get("available") or not matches(trig.to, trigger_value(trig, cur)):
            return
        self._dispatch(rt, summary, event)

    # ------------------------------------------------------------------ dispatch / guards
    def _dispatch(self, rt: RuleRuntime, summary: str, event: StateEvent | HATriggerEvent | None) -> None:
        """Apply trailing debounce, then run in a task."""
        if not rt.enabled or rt.load_error is not None or self.runtimes.get(rt.rule.name) is not rt:
            return
        if rt.rule.debounce:
            if rt.debounce_handle is not None:
                rt.debounce_handle.cancel()
            rt.debounce_handle = self.clock.call_later(
                rt.rule.debounce, lambda: self._debounced(rt, summary, event)
            )
            return
        self._spawn(rt, self._execute(rt, summary, event))

    def _debounced(self, rt: RuleRuntime, summary: str, event: StateEvent | HATriggerEvent | None) -> None:
        rt.debounce_handle = None
        self._spawn(rt, self._execute(rt, summary, event))

    def _make_ctx(self, rt: RuleRuntime, summary: str, event: StateEvent | HATriggerEvent | None) -> RuleContext:
        ctx = RuleContext(rt.rule.name, summary, event, self)
        ctx._wait_owner = (rt, rt.wait_epoch)
        return ctx

    async def _execute(
        self, rt: RuleRuntime, summary: str, event: StateEvent | HATriggerEvent | None, *, manual: bool = False
    ) -> RunResult | None:
        rule = rt.rule
        ctx = self._make_ctx(rt, summary, event)
        started = time.perf_counter()
        timeout = rule.timeout or self.default_timeout
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        error: str | None = None
        called = False  # only runs that call the rule body count in run_count
        if not manual:
            if not rt.enabled:
                return None
            budget = asyncio.timeout_at(deadline)
            try:
                async with budget:
                    for cond in rule.conditions:
                        res = cond(ctx)
                        if inspect.isawaitable(res):
                            res = await res
                        if not res:
                            rt.skipped_count += 1
                            return None
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                if budget.expired():
                    error = f"timeout after {timeout:g}s"
                    log.error("rule '%s' %s", rule.name, error)
                else:
                    log.exception("condition of rule '%s' failed", rule.name)
                    error = f"condition failed: {type(exc).__name__}: {exc}"
            if not rt.enabled:  # disabled while (async) conditions ran
                return None
            now = self.clock.now().timestamp()
            if error is None:
                if rule.throttle and rt.last_start is not None and now - rt.last_start < rule.throttle:
                    rt.skipped_count += 1
                    return None
                window = rt.recent
                while window and now - window[0] > 60:
                    window.popleft()
                if len(window) >= self.max_runs_per_minute:
                    rt.skipped_count += 1
                    if not rt.rate_limited:
                        rt.rate_limited = True
                        log.error("rule '%s' exceeded %d runs/min: suppressing (possible loop)", rule.name, self.max_runs_per_minute)
                        error = f"rate limit exceeded ({self.max_runs_per_minute}/min), possible loop"
                    else:
                        return None
                else:
                    rt.rate_limited = False
                    window.append(now)
                    rt.last_start = now
        if error is None:
            called = True
            try:
                call = rule.fn(ctx) if rule.takes_ctx else rule.fn()
                if inspect.isawaitable(call):
                    await asyncio.wait_for(call, deadline - loop.time())
            except asyncio.CancelledError:
                raise
            except asyncio.TimeoutError:
                error = f"timeout after {timeout:g}s"
                log.error("rule '%s' %s", rule.name, error)
            except Exception as exc:  # noqa: BLE001 - never affects other rules
                error = f"{type(exc).__name__}: {exc}"
                log.exception("rule '%s' failed", rule.name)
        duration = (time.perf_counter() - started) * 1000
        return await self._record(rt, summary, event, error, duration, executed=called)

    async def _record(self, rt, summary, event, error, duration_ms, executed=True) -> RunResult:
        rule = rt.rule
        if executed:
            rt.run_count += 1
        rt.last_run = self.clock.now().timestamp()
        rt.last_result = "ok" if error is None else "error"
        if not rt.rate_limited or (error or "").startswith("rate limit exceeded"):  # in-flight runs keep the rate-limit message
            rt.last_error = error
        rt.last_duration_ms = round(duration_ms, 1)
        if error:
            rt.error_count += 1
        result = RunResult(rule.name, summary, error is None, error, round(duration_ms, 1))
        item = None
        if rule.hidden:
            return result
        if self.db is not None:
            try:
                item = await log_activity_bounded(
                    self.db,
                    kind="automation",
                    source=f"rule:{rule.name}",
                    alias=event.alias if isinstance(event, StateEvent) else None,
                    action=summary,
                    params={"trigger": summary},
                    ok=error is None,
                    error="rule_error" if error else None,
                    message=error or f"rule '{rule.name}' ran ({summary})",
                    latency_ms=round(duration_ms, 1),
                )
            except Exception:  # noqa: BLE001
                log.exception("could not write automation activity")
        if item is not None:
            self.bus.publish("activity", {"item": item})
        self.bus.publish(
            "automation",
            {
                "rule": rule.name,
                "change": "run",
                "enabled": rt.enabled,
                "trigger": summary,
                "ok": error is None,
                "error": error,
                "duration_ms": result.duration_ms,
                "run_count": rt.run_count,
                "last_run": datetime.fromtimestamp(rt.last_run, tz=self.clock.tz).isoformat(),
                "next_run": self._next_time(rt),
            },
        )
        return result

    # ------------------------------------------------------------------ time triggers
    def _cron_trigger(self, trig: TimeTrigger) -> Any:
        from apscheduler.triggers.cron import CronTrigger

        if trig.at:
            h, m = trig.at.split(":")
            return CronTrigger(hour=int(h), minute=int(m), timezone=self.clock.tz)
        return CronTrigger.from_crontab(trig.cron, timezone=self.clock.tz)

    def _schedule_time_jobs(self, runtimes: list[RuleRuntime] | None = None) -> None:
        for rt in self._active() if runtimes is None else runtimes:
            for idx, trig in enumerate(rt.rule.triggers):
                if not isinstance(trig, TimeTrigger) or trig.sun:
                    continue
                ap = self._cron_trigger(trig)
                key = (rt.rule.name, idx)
                self._scheduler.add_job(
                    self._on_time_job, ap, args=[rt.rule.name, idx, rt], id=f"{key[0]}:{idx}",
                    replace_existing=True, misfire_grace_time=60, coalesce=True,
                )
                nxt = ap.get_next_fire_time(None, self.clock.now())
                self._jobs[key] = {"kind": "cron", "summary": trig.summary(), "next_run": nxt}

    async def _on_time_job(self, name: str, idx: int, expected: RuleRuntime | None = None) -> RunResult | None:
        rt = self.runtimes.get(name)
        if rt is None or rt.load_error is not None or (expected is not None and (rt is not expected or not self._started)):
            return None
        trig = rt.rule.triggers[idx]
        nominal_day = self.clock.now().weekday()
        key = (name, idx)
        if isinstance(trig, TimeTrigger) and trig.sun:
            pend = self._sun_pending.pop(key, None)
            if pend:
                self._sun_fired_base[key] = pend[0]
                nominal_day = pend[1].weekday()
            self._jobs.pop(key, None)
            self.reschedule_sun()
        if not rt.enabled:
            return None
        if trig.days is not None and nominal_day not in trig.days:
            return None
        if trig.jitter_minutes:
            delay = self.random.uniform(0, trig.jitter_minutes) * 60
            if delay > 0:
                def fire() -> None:
                    rt.jitter_handles.discard(handle)
                    self._dispatch(rt, trig.summary(), None)

                handle = self.clock.call_later(delay, fire)
                rt.jitter_handles.add(handle)
                return None
        if rt.rule.debounce:
            self._dispatch(rt, trig.summary(), None)
            return None
        return await self._spawn(rt, self._execute(rt, trig.summary(), None))

    def _sun_dt(self, attr: str) -> datetime | None:
        raw = self.store.get_raw(SUN_ENTITY)
        value = raw.attributes.get(attr) if raw is not None else None
        try:
            return datetime.fromisoformat(value).astimezone(self.clock.tz) if value else None
        except (TypeError, ValueError):
            return None

    def reschedule_sun(self) -> None:
        """(Re)schedule sun triggers from sun.sun's next_rising / next_setting.

        A pending job is kept when HA already flipped to the next day's time (positive offsets);
        the next day is scheduled right after the pending job fires. Times already in the past
        (e.g. sunset-15min after backend start at sunset-10min) are skipped, not replayed.
        """
        if self._scheduler is None:
            return
        from apscheduler.triggers.date import DateTrigger

        now = self.clock.now()
        for rt in self._active():
            for idx, trig in enumerate(rt.rule.triggers):
                if not isinstance(trig, TimeTrigger) or not trig.sun:
                    continue
                key = (rt.rule.name, idx)
                base = self._sun_dt("next_rising" if trig.sun == "sunrise" else "next_setting")
                if base is None or base == self._sun_fired_base.get(key):
                    continue
                fire = base + timedelta(minutes=trig.offset_minutes)
                pend = self._sun_pending.get(key)
                if pend and pend[1] > now and base - pend[0] > timedelta(hours=12):
                    continue
                if fire <= now:
                    continue
                if pend and pend == (base, fire):
                    continue
                self._scheduler.add_job(
                    self._on_time_job, DateTrigger(run_date=fire, timezone=self.clock.tz),
                    args=[rt.rule.name, idx, rt], id=f"{key[0]}:{idx}", replace_existing=True, misfire_grace_time=60,
                )
                self._sun_pending[key] = (base, fire)
                self._jobs[key] = {"kind": "sun", "summary": trig.summary(), "next_run": fire}
