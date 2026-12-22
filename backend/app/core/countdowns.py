"""One-shot light/fan shutoffs. A deadline belongs to one uninterrupted ON interval."""
from __future__ import annotations

import asyncio
import logging
import secrets
from datetime import datetime
from typing import Any

from app.automations.clock import Clock, Handle
from app.core.actions import ActionService
from app.core.db import Database, log_activity_bounded
from app.core.event_bus import EventBus
from app.core.mapper import DeviceMapper
from app.core.scenes import Conflict, InvalidInput, NotFound
from app.core.state_store import StateStore

log = logging.getLogger(__name__)
LATE_LIMIT = 5  # seconds of event-loop jitter; never catch up a stale command


class CountdownService:
    def __init__(self, db: Database, mapper: DeviceMapper, store: StateStore, actions: ActionService,
                 bus: EventBus, lock: asyncio.Lock) -> None:
        self.db, self.mapper, self.store, self.actions, self.bus = db, mapper, store, actions, bus
        self.clock: Clock
        self._lock = lock
        self._items: dict[str, dict[str, Any]] = {}
        self._handles: dict[str, Handle] = {}
        self._tasks: set[asyncio.Task[Any]] = set()
        self._unsubscribe = None
        self._closing = False

    async def start(self, clock: Clock) -> None:
        self.clock = clock
        self._closing = False
        self._items = await self.db.load_countdowns()
        self._unsubscribe = self.bus.subscribe("device_update", self._on_device)
        for alias, item in list(self._items.items()):
            if item["status"] == "review":
                continue
            if item["status"] == "sending" or self._left(item) <= 0:
                await self._review(alias, item, "中控重启，未补发关闭指令，请核对设备。")
            elif self._off(alias):
                await self._write(alias, None)
            else:
                self._arm(alias, item)

    async def stop(self) -> None:
        self._closing = True
        if self._unsubscribe:
            self._unsubscribe()
            self._unsubscribe = None
        for handle in self._handles.values():
            handle.cancel()
        self._handles.clear()
        if self._tasks:
            _, pending = await asyncio.wait(self._tasks, timeout=5)
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)

    def _spawn(self, coro: Any) -> None:
        task = asyncio.create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._finished)

    def _finished(self, task: asyncio.Task[Any]) -> None:
        self._tasks.discard(task)
        if not task.cancelled() and (exc := task.exception()):
            log.error("Countdown task failed", exc_info=exc)

    @staticmethod
    def _public(item: dict[str, Any]) -> dict[str, Any]:
        return {k: item[k] for k in ("id", "device", "due", "source", "status", "reason")}

    def list(self) -> list[dict[str, Any]]:
        return [self._public(item) for item in self._items.values()]

    def contains(self, alias: str) -> bool:
        return alias in self._items

    def _left(self, item: dict[str, Any]) -> float:
        return datetime.fromisoformat(item["due"]).timestamp() - self.clock.now().timestamp()

    def _off(self, alias: str) -> bool:
        state = self.store.device_state(alias) or {}
        return bool(self.store.ha_connected and state.get("available") and state.get("on") is False)

    def _can_use(self, alias: str, item: dict[str, Any] | None = None) -> bool:
        cfg = self.mapper.get(alias)
        if (not cfg or cfg.type not in ("light", "fan") or cfg.source != "ha"
                or self.mapper.power_protected(alias) or self.mapper.display_of(alias) not in (None, "light", "fan")):
            return False
        state = self.store.device_state(alias) or {}
        raw = self.store.get_raw(cfg.entity)
        return bool(self.store.ha_connected and self.store.synced and state.get("available")
                    and state.get("on") is True and "turn_off" in state.get("actions", ())
                    and raw and raw.state == "on" and raw.last_changed is not None
                    and (not item or (not item.get("_off") and cfg.entity == item["_entity"]
                                      and raw.last_changed == item["_since"])))

    async def set(self, alias: str, minutes: int, expected: str | None, extend: bool, user: str) -> dict[str, Any]:
        async with self._lock:
            old = self._items.get(alias)
            if (old and (old["id"] != expected or old["status"] != "active" or self._left(old) <= 0)
                    or not old and (expected is not None or extend)):
                raise Conflict("倒计时已变化，请重新核对")
            if minutes not in (15, 30, 60) or not self._can_use(alias, old):
                raise InvalidInput("只支持为已确认开启的普通灯或风扇设置 15、30、60 分钟倒计时")
            cfg = self.mapper.get(alias)
            assert cfg is not None
            raw = self.store.get_raw(cfg.entity)
            assert raw is not None
            if any(other != alias and entry["_entity"] == cfg.entity for other, entry in self._items.items()):
                raise Conflict("该设备已有倒计时，请从原设备入口修改")
            now = self.clock.now()
            base = datetime.fromisoformat(old["due"]) if extend and old else now
            due = datetime.fromtimestamp(base.timestamp() + minutes * 60, tz=self.clock.tz)
            item = {"id": secrets.token_hex(12), "device": alias, "due": due.isoformat(), "source": user,
                    "status": "active", "reason": None, "_entity": cfg.entity,
                    "_since": raw.last_changed}
            await self._write(alias, item)
            if not self._can_use(alias, item):  # state may have changed during the database write
                await self._write(alias, None)
                raise Conflict("设备状态已变化，请重新设置")
        await self._log(alias, user, "extend" if extend else "set", item)
        return self._public(item)

    async def remove(self, alias: str, expected: str | None, user: str) -> None:
        async with self._lock:
            old = self._items.get(alias)
            if not old:
                raise NotFound(alias)
            if old["id"] != expected or old["status"] == "sending":
                raise Conflict("倒计时已变化，请重新核对")
            await self._write(alias, None)
        await self._log(alias, user, "acknowledge" if old["status"] == "review" else "cancel", old)

    async def _log(self, alias: str, user: str, action: str, item: dict[str, Any]) -> None:
        try:
            entry = await log_activity_bounded(self.db, kind="countdown", source=f"user:{user}", alias=alias,
                                               action=action, params={"due": item["due"]})
            if entry:
                self.bus.publish("activity", {"item": entry})
        except Exception:
            log.exception("Countdown activity log failed for %s", alias)

    def _on_device(self, event: dict[str, Any]) -> None:
        alias, state = event["alias"], event["state"]
        item = self._items.get(alias)
        if item and item["status"] == "active" and state.get("available") and state.get("on") is False:
            # Invalidate immediately even if a second ON update arrives before SQLite commits.
            item["_off"] = True
            self._spawn(self._cancel_early(alias, item))

    async def _cancel_early(self, alias: str, item: dict[str, Any]) -> None:
        async with self._lock:
            if self._items.get(alias) is item:
                await self._write(alias, None)

    def _arm(self, alias: str, item: dict[str, Any]) -> None:
        if not self._closing:
            self._handles[alias] = self.clock.call_later(max(0, self._left(item)), lambda: self._spawn(self._expire(alias, item)))

    async def _write(self, alias: str, item: dict[str, Any] | None) -> None:
        await self.db.store_countdown(alias, item)
        if previous := self._handles.pop(alias, None):
            previous.cancel()
        if item is None:
            self._items.pop(alias, None)
        else:
            self._items[alias] = item
            if item["status"] == "active":
                self._arm(alias, item)
        self.bus.publish("countdowns", {"countdowns": self.list()})

    async def _review(self, alias: str, item: dict[str, Any], reason: str) -> None:
        await self._write(alias, {**item, "status": "review", "reason": reason, "id": secrets.token_hex(12)})

    async def _expire(self, alias: str, item: dict[str, Any]) -> None:
        async with self._lock:
            if self._closing or self._items.get(alias) is not item:
                return
            if self._left(item) > 0:  # host clock moved back
                self._arm(alias, item)
                return
            if item.get("_off") or self._off(alias):
                await self._write(alias, None)
                return
            # Commit before dispatch. A crash in either direction requires review, never replay.
            sending = {**item, "status": "sending"}
            await self._write(alias, sending)
            if self._closing or item.get("_off") or self._left(item) < -LATE_LIMIT or not self._can_use(alias, item):
                await self._review(alias, item, "无法确认设备一直开着，未自动关闭。请核对当前状态。")
                return
        try:
            async with asyncio.timeout(20):
                result = await self.actions.execute_guarded(alias, "turn_off", source="countdown:" + item["source"])
            ok = result.ok
        except Exception:
            log.exception("Countdown close failed")
            ok = False
        async with self._lock:
            if ok:
                await self._write(alias, None)
            else:
                await self._review(alias, item, "关闭结果未确认，请查看设备。")
