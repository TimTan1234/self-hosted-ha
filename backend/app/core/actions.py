"""Action execution: business alias + action -> HA service call, with activity logging.

Implements PLAN.md 7.4: 5s timeout, failures logged to the activity table, and per-device
latest-wins coalescing for continuous (slider) actions.
"""

from __future__ import annotations

import asyncio
import logging
import secrets
import time
from dataclasses import dataclass
from typing import Any

from app.core.capabilities import FORBIDDEN_SCENE_ACTIONS, ActionError, get_capability
from app.core.db import Database, log_activity_bounded
from app.core.event_bus import EventBus
from app.core.ha_client import HACommandError, HAConnectionError, HAError, HATimeoutError
from app.core.mapper import DeviceMapper, SceneConfig
from app.core.redact import redact_text
from app.core.revisions import scene_outcome
from app.drivers.base import DriverError

log = logging.getLogger(__name__)
STATE_WAIT_S = 1.5

HTTP_STATUS = {
    "superseded": 200,
    "unconfirmed": 504,
    "power_confirmation_required": 409,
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

    def __post_init__(self) -> None:
        if self.superseded:
            self.ok = False
            self.error = "superseded"
            self.message = "已被后续操作替代"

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


#: action parameters whose effect a device reading can confirm
VERIFIABLE_PARAMS = frozenset({"brightness", "percentage", "preset_mode", "mode", "temperature", "volume"})


def expected_state(action: str, params: dict[str, Any], before: Any = None) -> dict[str, Any]:
    expected: dict[str, Any] = {}
    if action in ("turn_off", "turn_on"):
        expected["on"] = action == "turn_on"
    elif action == "toggle" and before and before.state in ("on", "off"):
        expected["on"] = before.state == "off"
    elif action == "set_mode":
        expected["mode"] = params.get("mode")
    elif action == "set_target_temp":
        expected["target_temp"] = params.get("temperature")
    elif action in ("play", "pause"):
        expected["state"] = "playing" if action == "play" else "paused"
    elif action == "set_volume" and isinstance(params.get("volume"), (int, float)):
        expected["volume"] = round(params["volume"])
    for field in ("brightness", "percentage"):
        if action in ("turn_on", f"set_{field}") and field in params:
            expected["on"] = params[field] != 0
            if params[field]:
                expected[field] = params[field]
    if action in ("turn_on", "set_preset_mode") and params.get("preset_mode") is not None:
        expected["preset_mode"] = params["preset_mode"]
    return expected


def matches_expected(
    action: str, expected: dict[str, Any], state: dict[str, Any], *, skip_unknown_volume: bool = False
) -> bool:
    """Whether an available device's reading satisfies ``expected_state``."""
    if action == "play":
        return state.get("state") in ("playing", "buffering")
    if action == "pause":
        return state.get("state") not in (None, "unknown", "unavailable", "playing", "buffering")
    if action == "set_volume" and "volume" in expected:
        volume = state.get("volume")
        if volume is None:
            return skip_unknown_volume
        return abs(volume - expected["volume"]) <= 2
    return all(state.get(k) == v for k, v in expected.items())


def action_failures(results: list[ActionResult]) -> str | None:
    failures = [r for r in results if not r.ok]
    if not failures:
        return None
    details = "、".join(f"{r.alias} ({r.message or r.error})" for r in failures)
    return f"{len(failures)}/{len(results)} actions failed: {details}"


@dataclass
class _Lane:
    config: Any
    worker: asyncio.Task[None] | None = None
    active: tuple[str, dict[str, Any], str, asyncio.Future[ActionResult]] | None = None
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
        self._power_tickets: dict[tuple[str, str], tuple[str, str, float]] = {}

    def prepare_power_off(self, alias: str, key: str) -> str:
        cfg = self.mapper.get(alias)
        if not cfg or not self.mapper.power_protected(alias):
            raise ValueError("该设备未启用断电保护")
        now = time.monotonic()
        self._power_tickets = {k: v for k, v in self._power_tickets.items() if v[2] > now}
        ticket = secrets.token_urlsafe(24)
        self._power_tickets[key, alias] = (ticket, cfg.entity, now + 30)
        return ticket

    async def confirm_power_off(self, alias: str, key: str, ticket: str, *, source: str) -> ActionResult:
        cfg = self.mapper.get(alias)
        pending = self._power_tickets.get((key, alias))
        if (not cfg or not self.mapper.power_protected(alias) or not pending or pending[0] != ticket
                or pending[1] != cfg.entity or pending[2] <= time.monotonic()):
            return ActionResult(False, alias, "turn_off", "power_confirmation_required", "确认无效或已过期，请重新确认")
        # Consume before the first await so two taps cannot both reach the driver.
        del self._power_tickets[key, alias]
        if self.store is None or not self.store.ha_connected or not (self.store.device_state(alias) or {}).get("available"):
            return ActionResult(False, alias, "turn_off", "ha_unavailable", "请在设备重新上线后确认")
        return await self._do(alias, "turn_off", {}, source)

    async def execute(
        self, alias: str, action: str, params: dict[str, Any] | None = None, *, source: str = "user"
    ) -> ActionResult:
        params = params or {}
        cfg = self.mapper.get(alias)
        if cfg is None:
            return await self._finish(ActionResult(False, alias, action, "unknown_device", f"unknown device '{alias}'"), source, params, 0.0)
        if self.mapper.requires_power_confirmation(alias, action):
            result = ActionResult(False, alias, action, "power_confirmation_required",
                                  "设备受断电保护，请更新页面并手动确认关闭")
            return await self._finish(result, source, {}, 0.0)
        cap = get_capability(cfg.type)
        if action not in cap.continuous:
            return await self._do(alias, action, params, source)

        loop = asyncio.get_running_loop()
        fut: asyncio.Future[ActionResult] = loop.create_future()
        lane = self._lanes.get(alias)
        if lane is None or lane.config is not cfg:
            if lane is not None:
                self._discard_lane(alias, lane)
            lane = _Lane(cfg)
            self._lanes[alias] = lane
            first = (action, params, source, fut)
            lane.active = first
            lane.worker = loop.create_task(self._run_lane(alias, cfg, lane, first))
        else:
            if lane.queued is not None:
                old_action, _, _, old = lane.queued
                if not old.done():
                    old.set_result(ActionResult(False, alias, old_action, superseded=True))
            lane.queued = (action, params, source, fut)
        result = await fut
        if result.superseded:
            # The discarded adjustment never reaches _do, which logs sent commands.
            return await self._finish(result, source, params, 0.0)
        return result

    def _discard_lane(self, alias: str, lane: _Lane) -> None:
        if self._lanes.get(alias) is lane:
            self._lanes.pop(alias, None)
        queued = lane.queued
        lane.queued = None
        if queued is not None:
            action, _, _, fut = queued
            if not fut.done():
                fut.set_result(ActionResult(False, alias, action, "unknown_device", f"unknown device '{alias}'"))

    async def _run_lane(
        self,
        alias: str,
        cfg: Any,
        lane: _Lane,
        current: tuple[str, dict[str, Any], str, asyncio.Future[ActionResult]],
    ) -> None:
        try:
            while True:
                action, params, source, fut = current
                lane.active = current
                if self._lanes.get(alias) is not lane or self.mapper.get(alias) is not cfg:
                    if not fut.done():
                        fut.set_result(ActionResult(False, alias, action, "unknown_device", f"unknown device '{alias}'"))
                elif not fut.done():
                    try:
                        result = await self._do(alias, action, params, source)
                    except asyncio.CancelledError:
                        if not fut.done():
                            fut.set_result(ActionResult(False, alias, action, "ha_error", "cancelled"))
                        raise
                    except Exception as exc:
                        if fut.done():
                            log.exception("lane command failed after caller cancelled: %s %s", alias, action)
                        else:
                            fut.set_exception(exc)
                    else:
                        if not fut.done():
                            fut.set_result(result)

                current = lane.queued
                lane.queued = None
                if current is None:
                    lane.active = None
                    return
        finally:
            # A caller can be cancelled while its command is queued; the worker must still
            # drain the lane and must never leave a future pending during shutdown.
            if lane.queued is not None:
                action, _, _, fut = lane.queued
                lane.queued = None
                if not fut.done():
                    fut.set_result(ActionResult(False, alias, action, "ha_error", "cancelled"))
            lane.active = None
            if self._lanes.get(alias) is lane:
                self._lanes.pop(alias, None)

    async def aclose(self) -> None:
        """Stop lane workers and resolve queued requests before the bus or database closes."""
        lanes = list(self._lanes.items())
        for alias, lane in lanes:
            active = lane.active
            if active is not None:
                action, _, _, fut = active
                if not fut.done():
                    fut.set_result(ActionResult(False, alias, action, "ha_error", "service stopped"))
            queued = lane.queued
            lane.queued = None
            if queued is not None:
                action, _, _, fut = queued
                if not fut.done():
                    fut.set_result(ActionResult(False, alias, action, "ha_error", "service stopped"))
            if lane.worker is not None and not lane.worker.done():
                lane.worker.cancel()
            if self._lanes.get(alias) is lane:
                self._lanes.pop(alias, None)
        workers = [lane.worker for _, lane in lanes if lane.worker is not None]
        if workers:
            await asyncio.gather(*workers, return_exceptions=True)

    def forget_alias(self, alias: str) -> None:
        """The device was removed: drop its lane and fail the queued slider command (it must not reach a replacement)."""
        lane = self._lanes.pop(alias, None)
        if lane is not None:
            queued = lane.queued
            lane.queued = None
            if queued is not None:
                action, _, _, fut = queued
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
        if (cfg is not None and cfg.source == "ha" and self.store is not None and self.store.ha_connected
                and not (self.store.device_state(alias) or {}).get("available")):
            result = ActionResult(False, alias, action, "ha_unavailable", "设备离线，未发送指令")
            return await self._finish(result, source, params or {}, 0.0)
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

    def _reading_confirms(self, alias: str, action: str, params: dict[str, Any], before: Any) -> bool:
        """Stricter than ``_state_matches``: an empty target or an unverifiable parameter confirms nothing."""
        expected = expected_state(action, params, before)
        if self.store is None or not expected or set(params) - VERIFIABLE_PARAMS:
            return False
        state = self.store.device_state(alias) or {}
        return bool(state.get("available")) and matches_expected(action, expected, state)

    async def _state_matches(self, alias: str, action: str, params: dict[str, Any], before: Any) -> bool:
        """For common absolute targets, allow a late state event after the HA receipt."""
        expected = expected_state(action, params, before)
        if not expected:
            return True

        def matches() -> bool:
            state = self.store.device_state(alias) or {}
            return bool(state.get("available")) and matches_expected(action, expected, state, skip_unknown_volume=True)

        if matches():
            return True
        updated = asyncio.Event()

        def check(event: dict[str, Any]) -> None:
            if event["alias"] == alias and matches():
                updated.set()

        unsubscribe = self.bus.subscribe("device_update", check)
        try:
            await asyncio.wait_for(updated.wait(), STATE_WAIT_S)
            return matches()
        except TimeoutError:
            return False
        finally:
            unsubscribe()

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
            if (self.store is not None and source.startswith(("scene:", "schedule:", "auto:", "rule:", "countdown:"))
                    and not await self._state_matches(alias, action, params, raw)):
                result = ActionResult(False, alias, action, "unconfirmed", "已发送，设备状态尚未确认", res.context_id)
        except HATimeoutError:
            # A slow device may already have acted although HA's receipt is late; never resend.
            if self._reading_confirms(alias, action, params, raw):
                result = ActionResult(True, alias, action)
            else:
                result = ActionResult(False, alias, action, "timeout", "等待响应超时，请核对设备状态")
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
        if not result.ok and not result.superseded:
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
                error = action_failures(results)
                item = await log_activity_bounded(
                    self.db,
                    kind="scene",
                    source=source,
                    action=scene.id,
                    params={"name": scene.name, **scene_outcome(scene, results)},
                    ok=error is None,
                    error=error,
                    message=error or f"scene '{scene.name}' run ({len(results)}/{len(results)} ok)",
                )
                if item is not None:
                    self.bus.publish("activity", {"item": item})
            except Exception:  # noqa: BLE001
                log.exception("could not write activity log")
        return list(results)
