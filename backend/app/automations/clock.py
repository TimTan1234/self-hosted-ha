"""Injectable clock for the automation engine (no real sleeping in tests).

``RealClock`` uses the asyncio loop; ``ManualClock`` only moves when ``advance()`` is called and
runs due callbacks synchronously (callbacks spawn tasks; ``await engine.wait_idle()`` afterwards).
"""

from __future__ import annotations

import asyncio
import heapq
import itertools
from collections.abc import Callable
from datetime import datetime, timedelta, tzinfo
from typing import Any, Protocol
from zoneinfo import ZoneInfo


class Handle(Protocol):
    def cancel(self) -> None: ...


class Clock(Protocol):
    tz: tzinfo

    def now(self) -> datetime:
        """Timezone-aware current time."""

    def call_later(self, delay: float, callback: Callable[[], Any]) -> Handle: ...


class RealClock:
    def __init__(self, tz: tzinfo | str = "UTC") -> None:
        self.tz: tzinfo = ZoneInfo(tz) if isinstance(tz, str) else tz

    def now(self) -> datetime:
        return datetime.now(self.tz)

    def call_later(self, delay: float, callback: Callable[[], Any]) -> Handle:
        return asyncio.get_running_loop().call_later(max(0.0, delay), callback)


class _ManualHandle:
    def __init__(self) -> None:
        self.cancelled = False

    def cancel(self) -> None:
        self.cancelled = True


class ManualClock:
    """Deterministic clock: time only moves in :meth:`advance` / :meth:`set`."""

    def __init__(self, start: datetime | None = None, tz: tzinfo | str = "UTC") -> None:
        self.tz: tzinfo = ZoneInfo(tz) if isinstance(tz, str) else tz
        self._now = start.astimezone(self.tz) if start else datetime(2026, 1, 1, 12, 0, tzinfo=self.tz)
        self._heap: list[tuple[datetime, int, Callable[[], Any], _ManualHandle]] = []
        self._seq = itertools.count()

    def now(self) -> datetime:
        return self._now

    def call_later(self, delay: float, callback: Callable[[], Any]) -> Handle:
        handle = _ManualHandle()
        heapq.heappush(self._heap, (self._now + timedelta(seconds=max(0.0, delay)), next(self._seq), callback, handle))
        return handle

    @property
    def pending(self) -> int:
        return sum(1 for *_, h in self._heap if not h.cancelled)

    def advance(self, seconds: float) -> None:
        """Move time forward, running every callback that becomes due (in order)."""
        target = self._now + timedelta(seconds=seconds)
        while self._heap and self._heap[0][0] <= target:
            when, _, callback, handle = heapq.heappop(self._heap)
            if handle.cancelled:
                continue
            self._now = max(self._now, when)
            callback()
        self._now = target

    def set(self, when: datetime) -> None:
        self.advance((when.astimezone(self.tz) - self._now).total_seconds())
