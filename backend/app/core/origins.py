"""Origin tracking for HA contexts (PLAN.md 7.5).

Problem: HA sends the ``state_changed`` diff *before* the ``call_service`` result (measured on
real HA, 20/20), so the ``context.id`` that identifies our own call is not known yet when the
diff arrives.

Design (hold, then release): every ``call_service`` registers itself here *before* it is sent
(``begin``), naming the entities it targets and who is calling (``user:<name>``,
``scene:<id>``, ``rule:<name>``, ``schedule:<id>`` ...). When the result arrives the context id is mapped to the
origin (``resolve``) and the call is finished (``finish``, always, via ``finally``).

The :class:`~app.core.state_store.StateStore` asks :meth:`should_hold` for every incoming
change: if the context id is unknown AND a call targeting that entity is still in flight, only
the *bus* ``state_changed`` event is held (the stored state and the frontend ``device_update``
are applied immediately). It is released, in per-entity order, when the call finishes, so the
hold is bounded by the call timeout (5s). After release, ``origin_of(context_id)`` is either the
caller or None (physical button / HA UI / anything we did not issue).
"""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from itertools import count


@dataclass
class _Call:
    entities: frozenset[str]
    origin: str
    context_id: str | None = None


@dataclass
class OriginTracker:
    cache_size: int = 2048
    #: called with an entity_id whenever a call targeting it finished
    on_release: Callable[[str], None] | None = None
    _origins: OrderedDict[str, str] = field(default_factory=OrderedDict)
    _inflight: dict[int, _Call] = field(default_factory=dict)
    _ids: "count[int]" = field(default_factory=count)

    # ---- call lifecycle ------------------------------------------------------------
    def begin(self, entities: Iterable[str], origin: str) -> int:
        token = next(self._ids)
        self._inflight[token] = _Call(frozenset(entities), origin)
        return token

    def resolve(self, token: int, context_id: str | None) -> None:
        call = self._inflight.get(token)
        if call is not None and context_id:
            call.context_id = context_id
            self.record(context_id, call.origin)

    def finish(self, token: int) -> None:
        call = self._inflight.pop(token, None)
        if call is not None and self.on_release is not None:
            for entity_id in call.entities:
                self.on_release(entity_id)

    # ---- queries -------------------------------------------------------------------
    def record(self, context_id: str, origin: str) -> None:
        self._origins[context_id] = origin
        self._origins.move_to_end(context_id)
        while len(self._origins) > self.cache_size:
            self._origins.popitem(last=False)

    def origin_of(self, context_id: str | None) -> str | None:
        return self._origins.get(context_id) if context_id else None

    def should_hold(self, entity_id: str, context_id: str | None) -> bool:
        """True if a change with this context may belong to a call whose result is pending."""
        if context_id and context_id in self._origins:
            return False
        return any(entity_id in c.entities for c in self._inflight.values())
