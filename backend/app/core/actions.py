"""Action execution: business alias + action -> HA service call, with activity logging.

Implements PLAN.md 7.4: 5s timeout, failures logged to the activity table, and per-device
latest-wins coalescing for continuous (slider) actions.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass
from typing import Any

from app.core.capabilities import FORBIDDEN_SCENE_ACTIONS, ActionError, get_capability
from app.core.db import Database, log_activity_bounded
from app.core.event_bus import EventBus
from app.core.ha_client import HACommandError, HAConnectionError, HAError, HATimeoutError
from app.core.mapper import DeviceMapper, SceneConfig
from app.core.redact import redact_text
from app.drivers.base import DriverError

log = logging.getLogger(__name__)

HTTP_STATUS = {
    "unknown_device": 404,
    "unknown_scene": 404,
    "unknown_action": 400,
    "forbidden": 403,
    "invalid_params": 400,
    "ha_unavailable": 503,
    "ha_error": 502,
    "timeout": 504,
    "rate_limited": 429,  # charger relay debounce / vehicle refresh cooldown
    "driver_unavailable": 503,
    "driver_error": 502,
}


@dataclass
class ActionResult:
    ok: bool
    alias: str | None = None
    action: str | None = None
    error: str | None = None  # machine readable code, e.g. "timeout"
    message: str | None = None
    context_id: str | None = None
    superseded: bool = False  # replaced by a newer command for the same device (7.4)

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "alias": self.alias,
            "action": self.action,
            "error": self.error,
            "message": self.message,
            "context_id": self.context_id,
            "superseded": self.superseded,
        }

    @property
    def http_status(self) -> int:
        return 200 if self.ok else HTTP_STATUS.get(self.error or "", 500)


@dataclass
class _Lane:
    busy: bool = False
    queued: tuple[str, dict[str, Any], str, asyncio.Future[ActionResult]] | None = None


class ActionService:
    def __init__(
        self, client: Any, mapper: DeviceMapper, db: Database | None, bus: EventBus, store: Any = None
    ) -> None:
        """``store`` (a StateStore) lets actions be validated against the device's live capabilities."""
        self.client = client
        self.store = store
        self.mapper = mapper
        self.db = db
        self.bus = bus
        self._lanes: dict[str, _Lane] = {}

    async def execute(
        self, alias: str, action: str, params: dict[str, Any] | None = None, *, source: str = "user"
    ) -> ActionResult:
        params = params or {}
        cfg = self.mapper.get(alias)
        if cfg is None:
            return await self._finish(ActionResult(False, alias, action, "unknown_device", f"unknown device '{alias}'"), source, params, 0.0)
        cap = get_capability(cfg.type)
        if action not in cap.continuous:
            return await self._do(alias, action, params, source)

        lane = self._lanes.setdefault(alias, _Lane())
        if lane.busy:
            fut: asyncio.Future[ActionResult] = asyncio.get_running_loop().create_future()
            if lane.queued is not None:
                _, _, _, old = lane.queued
                if not old.done():
                    old.set_result(ActionResult(True, alias, action, superseded=True))
            lane.queued = (action, params, source, fut)
            return await fut

        lane.busy = True
        try:
            result = await self._do(alias, action, params, source)
            while lane.queued is not None:
                q_action, q_params, q_source, q_fut = lane.queued
                lane.queued = None
                if q_fut.done():  # its caller was cancelled while waiting: never send a stale command
                    continue
                try:
                    res = await self._do(alias, q_action, q_params, q_source)
                except BaseException as exc:  # includes cancellation of the lane owner
                    if not q_fut.done():
                        q_fut.set_exception(exc if isinstance(exc, Exception) else RuntimeError("cancelled"))
                    raise
                if not q_fut.done():
                    q_fut.set_result(res)
            return result
        finally:
            lane.busy = False
            if lane.queued is not None:  # owner cancelled mid-flight: do not strand waiters
                _, _, _, q_fut = lane.queued
                lane.queued = None
                if not q_fut.done():
                    q_fut.set_result(ActionResult(False, alias, action, "ha_error", "cancelled"))

    def forget_alias(self, alias: str) -> None:
        """The device was removed: drop its lane and fail the queued slider command (it must not reach a replacement)."""
        lane = self._lanes.pop(alias, None)
        if lane is not None and lane.queued is not None:
            action, _, _, fut = lane.queued
            lane.queued = None
            if not fut.done():
                fut.set_result(ActionResult(False, alias, action, "unknown_device", f"unknown device '{alias}'"))

    async def execute_guarded(
        self, alias: str, action: str, params: dict[str, Any] | None = None, *, source: str
    ) -> ActionResult:
        """``execute`` for scenes and schedules: refuses the actions in ``FORBIDDEN_SCENE_ACTIONS``."""
        cfg = self.mapper.get(alias)
        if cfg is not None and (cfg.type, action) in FORBIDDEN_SCENE_ACTIONS:
            msg = f"{cfg.type} '{action}' is not allowed in scenes or schedules (safety)"
            return await self._finish(ActionResult(False, alias, action, "forbidden", msg), source, params or {}, 0.0)
        return await self.execute(alias, action, params, source=source)

    async def play_media(self, alias: str, url: str, *, source: str) -> ActionResult:
        """Play an audio URL on a ``media_player`` device. The URL (it carries a signature) is never logged."""
        logged = {"media": "assistant_audio"}
        cfg = self.mapper.get(alias)
        if cfg is None:
            return await self._finish(ActionResult(False, alias, "play_media", "unknown_device", f"unknown device '{alias}'"), source, logged, 0.0)
        if cfg.type != "media_player":
            msg = f"device '{alias}' is not a media_player"
            return await self._finish(ActionResult(False, alias, "play_media", "unknown_action", msg), source, logged, 0.0)
        started = time.perf_counter()
        try:
            res = await self.client.call_service(
                "media_player", "play_media", {"media_content_id": url, "media_content_type": "music"},
                target={"entity_id": cfg.entity}, origin=source,
            )
            result = ActionResult(True, alias, "play_media", context_id=res.context_id)
        except HATimeoutError:
            result = ActionResult(False, alias, "play_media", "timeout", "Home Assistant did not answer in time")
        except HAConnectionError as exc:
            result = ActionResult(False, alias, "play_media", "ha_unavailable", redact_text(str(exc))[:200])
        except (HAError, DriverError) as exc:
            result = ActionResult(False, alias, "play_media", getattr(exc, "code", "ha_error"), redact_text(str(exc))[:200])
        return await self._finish(result, source, logged, (time.perf_counter() - started) * 1000)

    async def _do(self, alias: str, action: str, params: dict[str, Any], source: str) -> ActionResult:
        cfg = self.mapper.get(alias)
        assert cfg is not None
        cap = get_capability(cfg.type)
        started = time.perf_counter()
        raw = self.store.get_raw(cfg.entity) if self.store is not None else None
        supported = cap.actions_for(raw, cfg.options)
        if action not in supported:
            if action in cap.actions:
                msg = f"device '{alias}' does not support action '{action}' (supported: {', '.join(supported) or 'none'})"
            else:
                msg = f"type '{cfg.type}' has no action '{action}' (supported: {', '.join(supported) or 'none'})"
            return await self._finish(ActionResult(False, alias, action, "unknown_action", msg), source, params, 0.0)
        try:
            call = cap.build_call(action, params, cfg.entity, cfg.options, raw)
        except ActionError as exc:
            return await self._finish(ActionResult(False, alias, action, exc.code, exc.message), source, params, 0.0)
        try:
            res = await self.client.call_service(
                call.domain, call.service, call.data, target={"entity_id": cfg.entity}, origin=source
            )
            result = ActionResult(True, alias, action, context_id=res.context_id)
        except HATimeoutError:
            result = ActionResult(False, alias, action, "timeout", "Home Assistant did not answer in time")
        except HAConnectionError as exc:
            result = ActionResult(False, alias, action, "ha_unavailable", str(exc))
        except HACommandError as exc:
            result = ActionResult(False, alias, action, "ha_error", str(exc))
        except HAError as exc:
            result = ActionResult(False, alias, action, "ha_error", str(exc))
        except DriverError as exc:
            result = ActionResult(False, alias, action, exc.code, str(exc))
        return await self._finish(result, source, params, (time.perf_counter() - started) * 1000)

    async def _finish(self, result: ActionResult, source: str, params: dict[str, Any], latency_ms: float) -> ActionResult:
        if not result.ok:
            log.warning("action %s/%s failed: %s (%s)", result.alias, result.action, result.error, result.message)
        if self.db is not None:
            try:
                item = await log_activity_bounded(
                    self.db,
                    source=source,
                    alias=result.alias,
                    action=result.action,
                    params=params,
                    ok=result.ok,
                    error=result.error,
                    message=result.message,
                    context_id=result.context_id,
                    latency_ms=round(latency_ms, 1),
                )
                if item is not None:
                    self.bus.publish("activity", {"item": item})
            except Exception:  # noqa: BLE001 - logging must never fail the action
                log.exception("could not write activity log")
        return result

    async def run_scene(
        self, scene: SceneConfig, *, source: str = "user", origin: str | None = None
    ) -> list[ActionResult]:
        """``source`` goes into the scene activity entry; ``origin`` (default ``scene:<id>``) is what the
        resulting state changes are attributed to (a rule passes ``rule:<name>`` for loop protection)."""
        scene_source = origin or f"scene:{scene.id}"
        results = await asyncio.gather(
            *(self.execute_guarded(a.device, a.action, a.params, source=scene_source) for a in scene.actions)
        )
        if self.db is not None:
            try:
                ok = all(r.ok for r in results)
                item = await log_activity_bounded(
                    self.db,
                    kind="scene",
                    source=source,
                    action=scene.id,
                    ok=ok,
                    message=f"scene '{scene.name}' run ({sum(r.ok for r in results)}/{len(results)} ok)",
                )
                if item is not None:
                    self.bus.publish("activity", {"item": item})
            except Exception:  # noqa: BLE001
                log.exception("could not write activity log")
        return list(results)
