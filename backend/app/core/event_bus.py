"""Tiny in-process publish/subscribe bus.

Design notes:
* ``publish`` is synchronous so it can be called from the HA reader loop without awaiting.
* Sync handlers run inline; coroutine handlers are scheduled as tasks. This matters: an async
  handler (e.g. an automation rule) that awaits ``call_service`` must never run inline in the
  HA reader task, or the service result could never be read (deadlock).
* A failing handler never affects other handlers or the publisher.

Topics used by the backend:
    ``state_changed``  entity level: {entity_id, old_state, new_state, context_id, user_id, parent_id}
    ``device_update``  alias level:  {alias, state, entity_id, context_id}
    ``device_added``   {alias, state}     ``device_removed``  {alias}   (devices added through discovery)
    ``discovery``      {count, candidates}
    ``connection``     {ha_connected: bool}
    ``activity``       {item: {...}}
"""

from __future__ import annotations

import asyncio
import inspect
import logging
from collections import defaultdict
from collections.abc import Callable
from typing import Any

log = logging.getLogger(__name__)

Handler = Callable[[Any], Any]


class EventBus:
    def __init__(self) -> None:
        self._subs: dict[str, list[Handler]] = defaultdict(list)
        self._tasks: set[asyncio.Task[Any]] = set()

    def subscribe(self, topic: str, handler: Handler) -> Callable[[], None]:
        """Register ``handler``; returns an unsubscribe function."""
        self._subs[topic].append(handler)

        def unsubscribe() -> None:
            try:
                self._subs[topic].remove(handler)
            except ValueError:
                pass

        return unsubscribe

    def publish(self, topic: str, payload: Any) -> None:
        for handler in list(self._subs.get(topic, ())):
            try:
                if inspect.iscoroutinefunction(handler):
                    self._spawn(handler, topic, payload)
                else:
                    result = handler(payload)
                    if inspect.isawaitable(result):
                        self._spawn_awaitable(result, topic)
            except Exception:
                log.exception("event handler failed for topic %s", topic)

    def _spawn(self, handler: Handler, topic: str, payload: Any) -> None:
        self._spawn_awaitable(handler(payload), topic)

    def _spawn_awaitable(self, awaitable: Any, topic: str) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            log.warning("no running loop; dropping async handler for %s", topic)
            if inspect.iscoroutine(awaitable):
                awaitable.close()
            return
        task = loop.create_task(self._guard(awaitable, topic))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    @staticmethod
    async def _guard(awaitable: Any, topic: str) -> None:
        try:
            await awaitable
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("async event handler failed for topic %s", topic)

    async def drain(self) -> None:
        """Wait for scheduled async handlers (useful in tests / shutdown)."""
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)

    async def aclose(self) -> None:
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*list(self._tasks), return_exceptions=True)
