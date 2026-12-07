"""Weekly schedules: ``at`` runs a scene/device action on given weekdays, optional ``until`` runs a second one.

Cron jobs run in the configured timezone on an APScheduler ``AsyncIOScheduler`` (injectable, like the
automation engine; by default this service owns a separate one). Jobs live in memory only, so runs missed
while the backend is down are not replayed.
"""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any

from pydantic import BaseModel, Field

from app.automations.clock import Clock, RealClock
from app.core.actions import ActionService
from app.core.db import Database, log_activity_bounded
from app.core.event_bus import EventBus
from app.core.mapper import DeviceMapper
from app.core.scenes import ID_RE, fingerprint, TIME_RE, ActionBody, Conflict, InvalidInput, NotFound, slugify, validate_action

log = logging.getLogger(__name__)

RUN_TIMEOUT_S = 30.0
MISFIRE_GRACE_S = 60
STOP_WAIT_S = 5.0
DAY_NAMES = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")  # index = ISO weekday - 1


class ThenBody(BaseModel):
    scene: str | None = None
    device: str | None = None
    action: str | None = None
    params: dict[str, Any] = Field(default_factory=dict)


class UntilBody(BaseModel):
    at: str
    then: ThenBody


class ScheduleBody(BaseModel):
    id: str | None = None  # only used on create
    name: str
    enabled: bool = True
    days: list[int]
    at: str
    then: ThenBody
    until: UntilBody | None = None


def _then_dict(t: ThenBody) -> dict[str, Any]:
    if t.scene is not None:
        return {"scene": t.scene}
    return ActionBody(device=t.device or "", action=t.action or "", params=t.params).model_dump()


def _trigger(days: list[int], at: str, tz: Any, shift: int = 0) -> Any:
    from apscheduler.triggers.cron import CronTrigger

    h, m = at.split(":")
    names = ",".join(DAY_NAMES[(d - 1 + shift) % 7] for d in sorted(days))
    return CronTrigger(day_of_week=names, hour=int(h), minute=int(m), timezone=tz)


class ScheduleService:
    def __init__(
        self,
        db: Database,
        mapper: DeviceMapper,
        store: Any,
        actions: ActionService,
        bus: EventBus,
        scenes: list[Any],
        *,
        timezone: str = "UTC",
        clock: Clock | None = None,
        scheduler: Any = None,
        lock: asyncio.Lock | None = None,
    ) -> None:
        self.db, self.mapper, self.store, self.actions, self.bus = db, mapper, store, actions, bus
        self.scenes = scenes  # live list (shared with SceneService)
        self.clock: Clock = clock or RealClock(timezone)
        self._scheduler = scheduler
        self._owns_scheduler = scheduler is None
        self._items: dict[str, dict[str, Any]] = {}
        self._lock = lock or asyncio.Lock()  # shared with SceneService
        self._rev: dict[str, int] = {}  # bumped on every edit: stale job callbacks compare it
        self._running: set[asyncio.Task[Any]] = set()

    # ---- lifecycle ---------------------------------------------------------------
    async def start(self) -> None:
        self._items = {s["id"]: s for s in await self.db.load_schedules()}
        if self._scheduler is None:
            from apscheduler.schedulers.asyncio import AsyncIOScheduler

            self._scheduler = AsyncIOScheduler(timezone=self.clock.tz, event_loop=asyncio.get_running_loop())
        for sch in self._items.values():
            self._rev.setdefault(sch["id"], 0)
            self._sync_jobs(sch)
        if not getattr(self._scheduler, "running", False):
            self._scheduler.start()

    async def stop(self) -> None:
        """Stop firing, wait (bounded) for in-flight runs, cancel the rest."""
        if self._scheduler is not None and getattr(self._scheduler, "running", False) and self._owns_scheduler:
            self._scheduler.shutdown(wait=False)
        running = list(self._running)
        if running:
            _, pending = await asyncio.wait(running, timeout=STOP_WAIT_S)
            for t in pending:
                t.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
        if self._owns_scheduler:
            self._scheduler = None

    # ---- queries -----------------------------------------------------------------
    def _triggers(self, sch: dict[str, Any]) -> list[Any]:
        tz = self.clock.tz
        out = [_trigger(sch["days"], sch["at"], tz)]
        if sch["until"]:
            shift = 1 if sch["until"]["at"] < sch["at"] else 0  # crosses midnight: fires the next day
            out.append(_trigger(sch["days"], sch["until"]["at"], tz, shift))
        return out

    def _next_run(self, sch: dict[str, Any]) -> str | None:
        if not sch["enabled"]:
            return None
        now = self.clock.now()
        times = [t for t in (tr.get_next_fire_time(None, now) for tr in self._triggers(sch)) if t is not None]
        return min(times).isoformat() if times else None

    def _view(self, sch: dict[str, Any]) -> dict[str, Any]:
        return {**sch, "next_run": self._next_run(sch)}

    def list(self) -> list[dict[str, Any]]:
        return [self._view(s) for s in self._items.values()]

    def referencing_scene(self, scene_id: str) -> list[str]:
        return [
            s["id"]
            for s in self._items.values()
            if any(t.get("scene") == scene_id for t in (s["then"], (s["until"] or {}).get("then") or {}))
        ]

    def referencing_device(self, alias: str) -> list[str]:
        return [
            s["id"]
            for s in self._items.values()
            if any(t.get("device") == alias for t in (s["then"], (s["until"] or {}).get("then") or {}))
        ]

    # ---- validation --------------------------------------------------------------
    def _check_then(self, then: ThenBody, where: str) -> list[str]:
        if then.scene is not None:
            if then.device is not None or then.action is not None or then.params:
                return [f"{where}: give either 'scene' or 'device'+'action', not both"]
            if not any(s.id == then.scene for s in self.scenes):
                return [f"{where}: unknown scene '{then.scene}'"]
            return []
        if not then.device or not then.action:
            return [f"{where}: needs 'scene' or both 'device' and 'action'"]
        err = validate_action(self.mapper, self.store, then.device, then.action, then.params, where)
        return [err] if err else []

    def _check(self, body: ScheduleBody) -> dict[str, Any]:
        errors: list[str] = []
        name = body.name.strip()
        if not 1 <= len(name) <= 40:
            errors.append("name must be 1-40 characters")
        if not body.days or len(set(body.days)) != len(body.days) or not all(1 <= d <= 7 for d in body.days):
            errors.append("days must be a non-empty list of distinct ISO weekdays 1-7 (1=Mon)")
        if not TIME_RE.fullmatch(body.at):
            errors.append("at must be HH:MM")
        errors += self._check_then(body.then, "then")
        until = None
        if body.until is not None:
            if not TIME_RE.fullmatch(body.until.at):
                errors.append("until.at must be HH:MM")
            elif body.until.at == body.at:
                errors.append("until.at must differ from at")
            errors += self._check_then(body.until.then, "until.then")
            until = {"at": body.until.at, "then": _then_dict(body.until.then)}
        if errors:
            raise InvalidInput("; ".join(errors))
        return {
            "name": name, "enabled": body.enabled, "days": sorted(body.days), "at": body.at,
            "then": _then_dict(body.then), "until": until,
        }

    # ---- CRUD --------------------------------------------------------------------
    async def create(self, body: ScheduleBody) -> dict[str, Any]:
        async with self._lock:
            data = self._check(body)  # inside the lock: a scene cannot be deleted between check and write
            if body.id is not None:
                if not ID_RE.fullmatch(body.id):
                    raise InvalidInput("id must match [a-z0-9_]{1,40}")
                if body.id in self._items:
                    raise Conflict(f"schedule '{body.id}' already exists")
                sid = body.id
            else:
                sid = slugify(data["name"], set(self._items), "schedule")
            sch = {"id": sid, **data, "last_run": None, "last_result": None, "last_error": None}
            await self.db.save_schedule(sch)
            self._items[sid] = sch
            self._rev[sid] = self._rev.get(sid, 0) + 1
            self._sync_jobs(sch)
        self._broadcast()
        return self._view(sch)

    def fingerprint(self, schedule_id: str) -> str | None:
        sch = self._items.get(schedule_id)
        return None if sch is None else fingerprint({k: v for k, v in sch.items() if not k.startswith("last_")})

    async def update(self, schedule_id: str, body: ScheduleBody, *, expect: str | None = None) -> dict[str, Any]:
        async with self._lock:
            data = self._check(body)
            old = self._items.get(schedule_id)
            if old is None:
                raise NotFound(schedule_id)
            if expect is not None and self.fingerprint(schedule_id) != expect:
                raise Conflict("stale: the schedule changed after it was proposed")
            sch = {**old, **data}
            await self.db.save_schedule(sch)
            self._items[schedule_id] = sch
            self._rev[schedule_id] = self._rev.get(schedule_id, 0) + 1
            self._sync_jobs(sch)
        self._broadcast()
        return self._view(sch)

    async def delete(self, schedule_id: str, *, expect: str | None = None) -> None:
        async with self._lock:
            if schedule_id not in self._items:
                raise NotFound(schedule_id)
            if expect is not None and self.fingerprint(schedule_id) != expect:
                raise Conflict("stale: the schedule changed after it was proposed")
            await self.db.delete_schedule(schedule_id)
            del self._items[schedule_id]
            self._rev[schedule_id] = self._rev.get(schedule_id, 0) + 1
            self._remove_jobs(schedule_id)
        self._broadcast()

    # ---- jobs --------------------------------------------------------------------
    def _remove_jobs(self, sid: str) -> None:
        from apscheduler.jobstores.base import JobLookupError

        for phase in ("at", "until"):
            try:
                self._scheduler.remove_job(f"schedule:{sid}:{phase}")
            except JobLookupError:
                pass

    def _sync_jobs(self, sch: dict[str, Any]) -> None:
        if self._scheduler is None:  # not started yet: start() syncs everything
            return
        self._remove_jobs(sch["id"])
        if not sch["enabled"]:
            return
        for phase, trigger in zip(("at", "until"), self._triggers(sch)):
            self._scheduler.add_job(
                self.fire, trigger, args=[sch["id"], phase, self._rev.get(sch["id"], 0)], id=f"schedule:{sch['id']}:{phase}",
                replace_existing=True, misfire_grace_time=MISFIRE_GRACE_S, coalesce=True, max_instances=1,
            )

    # ---- execution ---------------------------------------------------------------
    async def fire(
        self, schedule_id: str, phase: str = "at", rev: int | None = None, *, user: str | None = None
    ) -> dict[str, Any] | None:
        """Run the ``at`` (or ``until``) target now. Never raises (except cancellation).

        ``user`` marks a manual run. Job callbacks pass ``rev``: a callback made stale by an edit, a disable
        or a removed ``until`` does nothing."""
        task = asyncio.current_task()
        if task is not None:
            self._running.add(task)
        try:
            return await self._fire(schedule_id, phase, rev, user)
        finally:
            self._running.discard(task)

    async def _fire(self, schedule_id: str, phase: str, rev: int | None, user: str | None) -> dict[str, Any] | None:
        sch = self._items.get(schedule_id)
        if sch is None:
            return None
        if rev is not None and (
            rev != self._rev.get(schedule_id) or not sch["enabled"] or (phase == "until" and not sch["until"])
        ):
            return None
        then = sch["until"]["then"] if phase == "until" and sch["until"] else sch["then"]
        name = sch["name"]
        origin = f"schedule:{schedule_id}"
        error: str | None = None
        try:
            error = await asyncio.wait_for(self._run_target(then, origin), RUN_TIMEOUT_S)
        except asyncio.TimeoutError:
            error = f"timed out after {RUN_TIMEOUT_S:.0f}s"
        except Exception as exc:  # noqa: BLE001
            log.exception("schedule %s failed", schedule_id)
            error = str(exc) or exc.__class__.__name__
        try:
            async with self._lock:
                cur = self._items.get(schedule_id)
                if cur is not None:  # deleted meanwhile: do not resurrect the row
                    cur.update(last_run=self.clock.now().isoformat(), last_result="error" if error else "ok", last_error=error)
                    await self.db.update_schedule_run(schedule_id, cur["last_run"], cur["last_result"], error)
            item = await log_activity_bounded(
                self.db,
                kind="schedule",
                source=f"user:{user}" if user else origin,
                alias=then.get("device"),
                action=then.get("action") or f"scene:{then.get('scene')}",
                ok=error is None,
                error=error,
                message=f"schedule '{name}' {phase} {'ok' if error is None else 'failed'}",
            )
            if item is not None:
                self.bus.publish("activity", {"item": item})
        except Exception:  # noqa: BLE001
            log.exception("could not record schedule run")
        self._broadcast()
        return {"ok": error is None, "schedule": schedule_id, "phase": phase, "error": error}

    async def _run_target(self, then: dict[str, Any], origin: str) -> str | None:
        """Returns an error message or None."""
        if "scene" in then:
            scene = next((s for s in self.scenes if s.id == then["scene"]), None)
            if scene is None:
                return f"unknown scene '{then['scene']}'"
            results = await self.actions.run_scene(scene, source=origin, origin=origin)
            bad = [r for r in results if not r.ok]
            return f"{len(bad)}/{len(results)} actions failed: {bad[0].message or bad[0].error}" if bad else None
        res = await self.actions.execute_guarded(then["device"], then["action"], then["params"], source=origin)
        return None if res.ok else (res.message or res.error or "failed")

    def _broadcast(self) -> None:
        self.bus.publish("schedules", {"schedules": self.list()})
