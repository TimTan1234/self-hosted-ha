"""Weekly schedules: ``at`` runs a scene/device action on given weekdays, optional ``until`` runs a second one.

Cron jobs run in the configured timezone on an APScheduler ``AsyncIOScheduler`` (injectable, like the
automation engine; by default this service owns a separate one). Jobs live in memory only, so runs missed
while the backend is down are not replayed.
"""

from __future__ import annotations

import asyncio
import logging
import re
from datetime import datetime, timedelta
from typing import Any

from pydantic import BaseModel, Field

from app.automations.clock import Clock, RealClock
from app.core.actions import ActionService, action_failures
from app.core.countdowns import CountdownService
from app.core.db import Database, log_activity_bounded
from app.core.event_bus import EventBus
from app.core.mapper import DeviceMapper
from app.core.revisions import RunScope, scene_version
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
        self.countdowns = CountdownService(db, mapper, store, actions, bus, self._lock)
        self._rev: dict[str, int] = {}  # bumped on every edit: stale job callbacks compare it
        self._running: set[asyncio.Task[Any]] = set()

    # ---- lifecycle ---------------------------------------------------------------
    async def start(self) -> None:
        await self.countdowns.start(self.clock)
        self._items = {s["id"]: s for s in await self.db.load_schedules()}
        if self._scheduler is None:
            from apscheduler.events import EVENT_JOB_MISSED
            from apscheduler.schedulers.asyncio import AsyncIOScheduler

            self._scheduler = AsyncIOScheduler(timezone=self.clock.tz, event_loop=asyncio.get_running_loop())
            self._scheduler.add_listener(self._on_missed_job, EVENT_JOB_MISSED)
        for sch in self._items.values():
            self._rev.setdefault(sch["id"], 0)
            if sch["enabled"] or sch.get("_checkpoint", {}).get("skip"):
                self._checkpoint(sch, detect=True)
                await self.db.record_schedule_state(sch)
            self._sync_jobs(sch)
        if not getattr(self._scheduler, "running", False):
            self._scheduler.start()

    async def stop(self) -> None:
        """Stop firing, wait (bounded) for in-flight runs, cancel the rest."""
        if self._scheduler is not None and getattr(self._scheduler, "running", False) and self._owns_scheduler:
            if hasattr(self._scheduler, "remove_listener"):
                self._scheduler.remove_listener(self._on_missed_job)
            self._scheduler.shutdown(wait=False)
        await self.countdowns.stop()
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

    @staticmethod
    def _next(trigger: Any, now: datetime, skipped: str | None) -> datetime | None:
        due = trigger.get_next_fire_time(None, now)
        if due and skipped and due.timestamp() == datetime.fromisoformat(skipped).timestamp():
            due = trigger.get_next_fire_time(None, due + timedelta(seconds=1))
        return due

    async def skip_next(self, sid: str, due: str, skip: bool, version: str) -> dict[str, Any]:
        """Skip exactly the start shown by the client, together with its own end."""
        async with self._lock:
            sch = self._items.get(sid)
            if sch is None:
                raise NotFound(sid)
            if version != self.fingerprint(sid):
                raise Conflict("stale: schedule")
            now = self.clock.now()
            checkpoint = dict(sch["_checkpoint"])
            current = checkpoint.get("skip")
            if skip:
                if not sch["enabled"] or self._blocked(sch) or current:
                    raise Conflict("当前无法跳过这次定时，请刷新后重试")
                triggers = self._triggers(sch)
                start = triggers[0].get_next_fire_time(None, now + timedelta(microseconds=1))
                if not start or start <= now or due != start.isoformat():
                    raise Conflict("这次定时已开始或时间已变化")
                pair = {"at": due}
                if len(triggers) == 2:
                    end = triggers[1].get_next_fire_time(None, start + timedelta(seconds=1))
                    if end is None:
                        raise Conflict("无法确定结束时间")
                    pair["until"] = end.isoformat()
                checkpoint["skip"] = pair
            else:
                if not current or current["at"] != due or datetime.fromisoformat(due) <= now:
                    raise Conflict("跳过的时段已开始或已变化")
                del checkpoint["skip"]
            updated = {**sch, "_checkpoint": checkpoint}
            await self.db.record_schedule_state(updated)
            self._items[sid] = updated
        self._broadcast()
        return self._view(updated)

    def _checkpoint(self, sch: dict[str, Any], *, detect: bool = False) -> None:
        """Watermarks for start and end advance separately. Keep one reminder per phase."""
        now = self.clock.now()
        old = sch.get("_checkpoint", {})
        missed = dict(old.get("missed", {}))
        targets = dict(old.get("missed_targets", {}))
        definition = fingerprint({k: sch[k] for k in ("enabled", "days", "at", "then", "until")})
        # In-process edits with a skip may only change the name or pause/resume.
        skip = old.get("skip", {}) if not detect or old.get("definition") == definition else {}
        # An older release may have edited a schedule without updating its
        # checkpoint. Never infer a missed event from a different definition.
        if detect and sch["enabled"] and old.get("definition") == definition:
            for phase, trigger in zip(("at", "until"), self._triggers(sch)):
                if not old.get(phase):
                    continue  # first launch / pre-upgrade history is unknown
                since = datetime.fromisoformat(old[phase]).astimezone(self.clock.tz)
                due = self._next(trigger, since + timedelta(microseconds=1), skip.get(phase))
                if due and due.timestamp() < now.timestamp():
                    missed[phase] = due.isoformat()
                    targets[phase] = sch["then"] if phase == "at" else sch["until"]["then"]
        sch["_checkpoint"] = {
            "at": now.isoformat(), "until": now.isoformat(), "definition": definition,
            "missed": missed, "missed_targets": targets,
        }
        if skip and datetime.fromisoformat(skip.get("until", skip["at"])) >= now:
            sch["_checkpoint"]["skip"] = skip

    async def acknowledge(self, sid: str, phase: str, due: str) -> dict[str, Any]:
        async with self._lock:
            sch = self._items.get(sid)
            if sch is None:
                raise NotFound(sid)
            checkpoint = sch.get("_checkpoint", {})
            missed = dict(checkpoint.get("missed", {}))
            if missed.get(phase) != due:
                raise Conflict("提醒已更新，请刷新后重试")
            del missed[phase]
            targets = dict(checkpoint.get("missed_targets", {}))
            targets.pop(phase, None)
            updated = {**sch, "_checkpoint": {**checkpoint, "missed": missed, "missed_targets": targets}}
            await self.db.record_schedule_state(updated)
            self._items[sid] = updated
        self._broadcast()
        return self._view(updated)

    def _blocked(self, sch: dict[str, Any]) -> bool:
        # A blocked end must also inhibit the start, otherwise a load could stay on.
        for target in (sch["then"], (sch["until"] or {}).get("then")):
            if not target:
                continue
            if "scene" in target:
                scene = next((s for s in self.scenes if s.id == target["scene"]), None)
                if scene and any(self.mapper.requires_power_confirmation(a.device, a.action) for a in scene.actions):
                    return True
            elif self.mapper.requires_power_confirmation(target["device"], target["action"]):
                return True
        return False

    def _view(self, sch: dict[str, Any]) -> dict[str, Any]:
        public = {k: v for k, v in sch.items() if k != "_checkpoint"}
        public["version"] = self.fingerprint(sch["id"])
        missed = sch.get("_checkpoint", {}).get("missed")
        if missed:
            public["missed"] = dict(missed)
            public["missed_targets"] = dict(sch["_checkpoint"].get("missed_targets", {}))
        skip = sch.get("_checkpoint", {}).get("skip", {})
        if skip:
            public["skip"] = dict(skip)
        times: dict[str, datetime] = {}
        if self._blocked(sch):
            public["blocked_by_power"] = True
        elif sch["enabled"]:
            now = self.clock.now()
            for phase, trigger in zip(("at", "until"), self._triggers(sch)):
                if when := self._next(trigger, now + timedelta(microseconds=1), skip.get(phase)):
                    times[phase] = when
        if sch["until"] and times:
            public["next_phases"] = {key: when.isoformat() for key, when in times.items()}
        return {**public, "next_run": min(times.values()).isoformat() if times else None}

    def list(self) -> list[dict[str, Any]]:
        return [self._view(s) for s in self._items.values()]

    def referencing_scene(self, scene_id: str) -> list[str]:
        return [
            s["id"]
            for s in self._items.values()
            if any(t.get("scene") == scene_id for t in (s["then"], (s["until"] or {}).get("then") or {}))
        ]

    def referencing_device(self, alias: str) -> list[str]:
        return (["倒计时关闭"] if self.countdowns.contains(alias) else []) + [
            s["id"]
            for s in self._items.values()
            if any(t.get("device") == alias for t in (s["then"], (s["until"] or {}).get("then") or {}))
        ]

    # ---- validation --------------------------------------------------------------
    def _check_then(self, then: ThenBody, where: str) -> list[str]:
        if then.scene is not None:
            if then.device is not None or then.action is not None or then.params:
                return [f"{where}: give either 'scene' or 'device'+'action', not both"]
            scene = next((s for s in self.scenes if s.id == then.scene), None)
            if scene is None:
                return [f"{where}: unknown scene '{then.scene}'"]
            if any(self.mapper.requires_power_confirmation(a.device, a.action) for a in scene.actions):
                return [f"{where}: 场景「{scene.name}」包含受保护的断电操作，请先修改场景"]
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
            await self._save(sch)
        self._broadcast()
        return self._view(sch)

    def fingerprint(self, schedule_id: str) -> str | None:
        sch = self._items.get(schedule_id)
        if sch is None:
            return None
        definition = {k: v for k, v in sch.items() if not k.startswith(("last_", "_"))}
        if skip := sch.get("_checkpoint", {}).get("skip"):
            definition["skip"] = skip
        return fingerprint(definition)

    async def update(self, schedule_id: str, body: ScheduleBody, *, expect: str | None = None) -> dict[str, Any]:
        async with self._lock:
            data = self._check(body)
            old = self._items.get(schedule_id)
            if old is None:
                raise NotFound(schedule_id)
            if expect is not None and self.fingerprint(schedule_id) != expect:
                raise Conflict("stale: the schedule changed after it was proposed")
            skip = old.get("_checkpoint", {}).get("skip")
            if (skip and datetime.fromisoformat(skip.get("until", skip["at"])) >= self.clock.now()
                    and any(old[k] != data[k] for k in ("days", "at", "until", "then"))):
                raise Conflict("请先撤销本次跳过，或等跳过的时段结束后再修改时间和动作。")
            sch = {**old, **data}
            await self._save(sch)
        self._broadcast()
        return self._view(sch)

    async def _save(self, sch: dict[str, Any]) -> None:
        sid = sch["id"]
        self._checkpoint(sch)
        await self.db.save_schedule(sch)
        self._items[sid] = sch
        self._rev[sid] = self._rev.get(sid, 0) + 1
        self._sync_jobs(sch)

    async def set_enabled(self, schedule_id: str, enabled: bool) -> dict[str, Any]:
        """Update only the flag on the current definition. Even a legacy unsafe job can be paused."""
        async with self._lock:
            old = self._items.get(schedule_id)
            if old is None:
                raise NotFound(schedule_id)
            if old["enabled"] == enabled:
                return self._view(old)
            sch = {**old, "enabled": enabled}
            if enabled:
                self._check(ScheduleBody.model_validate(sch))
            await self._save(sch)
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

    def _on_missed_job(self, event: Any) -> None:
        """APScheduler omits the callback after a long sleep. Record the decision without sending an action."""
        prefix, _, key = event.job_id.partition(":")
        sid, _, phase = key.partition(":")
        if prefix != "schedule" or phase not in ("at", "until") or sid not in self._items:
            return
        task = asyncio.create_task(self._record_missed(sid, phase, event.scheduled_run_time))
        self._running.add(task)
        task.add_done_callback(self._running.discard)

    @staticmethod
    def _retire_skip(checkpoint: dict[str, Any]) -> None:
        # A delayed start notification can arrive after the end of the same skipped span.
        skip = checkpoint.pop("skip")
        for phase, due in skip.items():
            if datetime.fromisoformat(checkpoint[phase]) < datetime.fromisoformat(due):
                checkpoint[phase] = due

    async def _record_missed(self, sid: str, phase: str, due: datetime) -> None:
        try:
            async with self._lock:
                sch = self._items.get(sid)
                if not sch or not sch["enabled"] or (phase == "until" and not sch["until"]):
                    return
                cp = dict(sch["_checkpoint"])
                if due <= datetime.fromisoformat(cp[phase]):
                    return  # already handled, or an edit replaced the schedule
                stamp = due.astimezone(self.clock.tz).isoformat()
                cp[phase] = stamp
                skip = cp.get("skip", {})
                if skip.get(phase) != stamp:
                    target = sch["then"] if phase == "at" else sch["until"]["then"]
                    cp["missed"] = {**cp["missed"], phase: stamp}
                    cp["missed_targets"] = {**cp["missed_targets"], phase: target}
                if skip and due >= datetime.fromisoformat(skip.get("until", skip["at"])):
                    self._retire_skip(cp)
                updated = {**sch, "_checkpoint": cp}
                await self.db.record_schedule_state(updated)
                self._items[sid] = updated
            self._broadcast()
        except Exception:
            log.exception("could not record missed %s for schedule %s", phase, sid)

    # ---- execution ---------------------------------------------------------------
    async def run_now(
        self, sid: str, user: str, version: str | None, scope: RunScope | None,
    ) -> dict[str, Any] | None:
        """Check the approval against the current start target without locking during device I/O."""
        async with self._lock:
            sch = self._items.get(sid)
            if not sch:
                return None
            if version is not None and version != self.fingerprint(sid):
                raise Conflict("stale: schedule")
            if scope is not None:
                target = sch["then"]
                if "scene" in target:
                    scene = next((s for s in self.scenes if s.id == target["scene"]), None)
                    if not scene or scene_version(scene) != scope.scene_version:
                        raise Conflict("stale: linked scene")
                    aliases = {a.device for a in scene.actions}
                else:
                    aliases = {target["device"]}
                if not scope.matches(self.mapper, aliases):
                    raise Conflict("stale: target rooms")
        return await self.fire(sid, "at", user=user)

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
        if rev is not None:
            async with self._lock:
                sch = self._items.get(schedule_id)
                if sch is None or self._rev.get(schedule_id) != rev:
                    return None
                checkpoint = dict(sch.get("_checkpoint", {}))
                skip = checkpoint.get("skip", {})
                if phase in skip:
                    now = self.clock.now()
                    due = datetime.fromisoformat(skip[phase]).astimezone(self.clock.tz)
                    trigger = self._triggers(sch)[0 if phase == "at" else 1]
                    following = trigger.get_next_fire_time(None, due + timedelta(seconds=1))
                    # Even a delayed callback must not send the skipped action. A genuinely
                    # later recurrence (e.g. after a suspended host) is independent.
                    if due <= now and (not following or now < following):
                        checkpoint[phase] = now.isoformat()
                        if phase == "until" or "until" not in skip:
                            self._retire_skip(checkpoint)
                        updated = {**sch, "_checkpoint": checkpoint}
                        await self.db.record_schedule_state(updated)
                        self._items[schedule_id] = updated
                        self._broadcast()
                        return None
        sch = self._items.get(schedule_id)
        if sch is None:
            return None
        start_rev = self._rev.get(schedule_id)
        if rev is not None and (
            rev != start_rev or not sch["enabled"] or (phase == "until" and not sch["until"])
        ):
            return None
        then = sch["until"]["then"] if phase == "until" and sch["until"] else sch["then"]
        name = sch["name"]
        origin = f"schedule:{schedule_id}"
        error: str | None = None
        try:
            if self._blocked(sch):
                error = "定时包含受保护的断电操作，请先修改定时或关联场景"
            else:
                # Stay in this task until _run_target captures the approved scene.
                async with asyncio.timeout(RUN_TIMEOUT_S):
                    error = await self._run_target(then, origin)
        except asyncio.TimeoutError:
            error = f"timed out after {RUN_TIMEOUT_S:.0f}s"
        except Exception as exc:  # noqa: BLE001
            log.exception("schedule %s failed", schedule_id)
            error = str(exc) or exc.__class__.__name__
        try:
            async with self._lock:
                cur = self._items.get(schedule_id)
                if cur is not None and self._rev.get(schedule_id) == start_rev:
                    stamp = self.clock.now().isoformat()
                    checkpoint = dict(cur.get("_checkpoint", {}))
                    if rev is not None:  # a manual run must never hide a missed cron job
                        checkpoint[phase] = stamp
                        skip = checkpoint.get("skip")
                        if skip and datetime.fromisoformat(skip.get("until", skip["at"])) < self.clock.now():
                            self._retire_skip(checkpoint)
                    updated = dict(cur, last_run=stamp, last_result="error" if error else "ok",
                                   last_error=error, _checkpoint=checkpoint)
                    await self.db.record_schedule_state(updated)
                    self._items[schedule_id] = updated
            item = await log_activity_bounded(
                self.db,
                kind="schedule",
                source=f"user:{user}" if user else origin,
                alias=then.get("device"),
                action=then.get("action") or f"scene:{then.get('scene')}",
                ok=error is None,
                error=error,
                message=f"schedule '{name}' {phase} {error or 'ok'}",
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
            return action_failures(results)
        res = await self.actions.execute_guarded(then["device"], then["action"], then["params"], source=origin)
        return None if res.ok else (res.message or res.error or "failed")

    def _broadcast(self) -> None:
        self.bus.publish("schedules", {"schedules": self.list()})
