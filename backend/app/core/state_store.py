"""In-memory state centre.

Keeps the last known raw HA state of every subscribed entity, understands the compressed
``subscribe_entities`` format, and publishes change events on the :class:`EventBus`:

* ``state_changed`` (entity level) and ``device_update`` (alias level, only when the business
  state actually changed) and ``connection``.

All methods are synchronous (no awaits) so the HA reader loop applies events atomically.
"""

from __future__ import annotations

import copy
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Any

from app.core.event_bus import EventBus
from app.core.mapper import DeviceMapper
from app.core.origins import OriginTracker


@dataclass(slots=True)
class EntityState:
    entity_id: str
    state: str
    attributes: dict[str, Any] = field(default_factory=dict)
    last_changed: float | None = None  # epoch seconds
    last_updated: float | None = None
    context_id: str | None = None
    context_user_id: str | None = None
    context_parent_id: str | None = None


def _apply_context(es: EntityState, ctx: Any, *, diff: bool = False) -> None:
    if ctx is None:
        return
    if isinstance(ctx, str):
        es.context_id = ctx
        if not diff:  # a bare id in a diff means user_id / parent_id did not change (HA _state_diff)
            es.context_user_id = None
            es.context_parent_id = None
    elif isinstance(ctx, dict):
        # partial dicts are possible in diffs: only keys present are updated
        if "id" in ctx:
            es.context_id = ctx["id"]
        if "user_id" in ctx:
            es.context_user_id = ctx["user_id"]
        if "parent_id" in ctx:
            es.context_parent_id = ctx["parent_id"]


def entity_from_full(entity_id: str, data: dict[str, Any]) -> EntityState:
    """Parse one entry of the ``a`` map (abbreviated keys s/a/c/lc/lu)."""
    lu = data.get("lu")
    lc = data.get("lc", lu)
    es = EntityState(
        entity_id=entity_id,
        state=str(data.get("s", "unknown")),
        attributes=dict(data.get("a") or {}),
        last_changed=lc,
        last_updated=lu if lu is not None else lc,
    )
    _apply_context(es, data.get("c"))
    return es


def entity_apply_diff(prev: EntityState, diff: dict[str, Any]) -> EntityState:
    """Apply one ``c`` entry (``{"+": {...}, "-": {"a": [...]}}``) and return the new state."""
    new = copy.copy(prev)
    new.attributes = dict(prev.attributes)
    add = diff.get("+") or {}
    rem = diff.get("-") or {}
    if "s" in add:
        new.state = str(add["s"])
    if "a" in add:
        new.attributes.update(add["a"] or {})
    for key in rem.get("a") or ():
        new.attributes.pop(key, None)
    if "lc" in add:
        new.last_changed = add["lc"]
    if "lu" in add:
        new.last_updated = add["lu"]
    elif "lc" in add:
        new.last_updated = add["lc"]
    _apply_context(new, add.get("c"), diff=True)
    return new


class StateStore:
    def __init__(self, mapper: DeviceMapper | None = None, bus: EventBus | None = None) -> None:
        self.mapper = mapper or DeviceMapper()
        self.bus = bus or EventBus()
        # who issued which HA context; see app/core/origins.py for the hold/release design
        self.origins = OriginTracker(on_release=self._release_held)
        self._held: dict[str, deque[tuple[EntityState | None, EntityState | None, bool]]] = {}
        self._states: dict[str, EntityState] = {}
        self._last_origins: dict[str, str] = {}
        self._devices: dict[str, dict[str, Any]] = {
            alias: self.mapper.device_state(alias, None) for alias in self.mapper.aliases
        }
        self.ha_connected = False
        self.feyree_connected = False  # set by drivers/feyree.py
        self.last_event_at: float | None = None  # epoch of the last HA state event
        self.synced = False  # True once a full snapshot has been received (this process)

    # ---- raw access ---------------------------------------------------------------
    def get_raw(self, entity_id: str) -> EntityState | None:
        return self._states.get(entity_id)

    def raw_states(self) -> dict[str, EntityState]:
        return dict(self._states)

    def last_origin(self, entity_id: str) -> str | None:
        return self._last_origins.get(entity_id)

    # ---- business access ----------------------------------------------------------
    def device_state(self, alias: str) -> dict[str, Any] | None:
        return self._devices.get(alias)

    def device_states(self) -> dict[str, dict[str, Any]]:
        return dict(self._devices)

    def refresh_alias(self, alias: str) -> dict[str, Any]:
        """Rebuild one device from raw state (after a rename) and publish ``device_update``."""
        cfg = self.mapper.get(alias)
        if cfg is None:  # removed meanwhile
            return {}
        entity_id = cfg.entity
        raw = self._states.get(entity_id)
        state = self.mapper.device_state(alias, raw)
        if state != self._devices.get(alias):
            self._devices[alias] = state
            ctx_id = raw.context_id if raw is not None else None
            self.bus.publish(
                "device_update", {"alias": alias, "state": state, "entity_id": entity_id, "context_id": ctx_id}
            )
        return state

    def add_alias(self, alias: str) -> dict[str, Any]:
        """Register a hot-added device (no event: the caller publishes ``device_added``)."""
        state = self._devices[alias] = self.mapper.device_state(alias, self._states.get(self.mapper.get(alias).entity))  # type: ignore[union-attr]
        return state

    def remove_alias(self, alias: str) -> None:
        self._devices.pop(alias, None)

    # ---- connection flag ----------------------------------------------------------
    def set_connected(self, connected: bool) -> None:
        if connected == self.ha_connected:
            return
        self.ha_connected = connected
        self.bus.publish("connection", {"ha_connected": connected})

    def is_connected(self, entity_id: str) -> bool:
        """Connectivity of the driver owning ``entity_id``."""
        return self.feyree_connected if self.mapper.source_of(entity_id) == "feyree" else self.ha_connected

    # ---- mutation -----------------------------------------------------------------
    def apply_compressed(self, event: dict[str, Any], *, full: bool = False) -> None:
        """Apply one ``subscribe_entities`` event.

        ``full=True`` for the first event after (re)subscribing: it replaces everything, and
        entities missing from it are treated as removed.
        """
        self.last_event_at = time.time()
        changes: list[tuple[str, EntityState | None, EntityState | None]] = []

        # HA snapshots/diffs only concern HA-owned entities (Feyree entities come from drivers/feyree.py)
        owned = lambda eid: self.mapper.source_of(eid) != "feyree"  # noqa: E731
        added = {k: v for k, v in (event.get("a") or {}).items() if owned(k)}
        new_from_added = {eid: entity_from_full(eid, d) for eid, d in added.items()}

        if full:
            for eid in [e for e in self._states if e not in new_from_added and owned(e)]:
                changes.append((eid, self._states.pop(eid), None))
            self.synced = True

        for eid, new in new_from_added.items():
            old = self._states.get(eid)
            self._states[eid] = new
            changes.append((eid, old, new))

        for eid, diff in (event.get("c") or {}).items():
            if not owned(eid):
                continue
            old = self._states.get(eid)
            if old is None:
                # diff for an entity we never saw: cannot reconstruct, wait for a full state
                continue
            new = entity_apply_diff(old, diff)
            self._states[eid] = new
            changes.append((eid, old, new))

        for eid in event.get("r") or ():
            if not owned(eid):
                continue
            old = self._states.pop(eid, None)
            if old is not None:
                changes.append((eid, old, None))

        for eid, old, new in changes:
            self._emit(eid, old, new, sync=full)

    def apply_external(
        self, entity_id: str, state: str, attributes: dict[str, Any], context_id: str | None = None,
        sync: bool = False,
    ) -> None:
        """Set one entity from a non-HA driver (app/drivers). Same events/origin handling as HA changes."""
        now = time.time()
        old = self._states.get(entity_id)
        new = EntityState(
            entity_id, state, dict(attributes),
            last_changed=now if old is None or old.state != state else old.last_changed,
            last_updated=now, context_id=context_id,
        )
        self._states[entity_id] = new
        self._emit(entity_id, old, new, sync=sync)

    def _emit(self, entity_id: str, old: EntityState | None, new: EntityState | None, sync: bool = False) -> None:
        # alias level update: applied immediately (frontend must not wait for origin resolution)
        ctx_id = new.context_id if new is not None else None
        for alias in self.mapper.aliases_for_entity(entity_id):
            if alias not in self._devices:  # hot-added: add_alias registers it and device_added announces it
                continue
            state = self.mapper.device_state(alias, new)
            if state != self._devices.get(alias):
                self._devices[alias] = state
                self.bus.publish(
                    "device_update",
                    {"alias": alias, "state": state, "entity_id": entity_id, "context_id": ctx_id},
                )
        # entity level event: carries ``origin``, held while our own call's result is pending
        if self._held.get(entity_id) or self.origins.should_hold(entity_id, ctx_id):
            self._held.setdefault(entity_id, deque()).append((old, new, sync))
        else:
            self._publish_state_changed(entity_id, old, new, sync)

    def _release_held(self, entity_id: str) -> None:
        """A call targeting ``entity_id`` finished: publish held events (in order) that are now decidable."""
        queue = self._held.get(entity_id)
        while queue:
            old, new, sync = queue[0]
            ctx_id = new.context_id if new is not None else None
            if self.origins.should_hold(entity_id, ctx_id):
                return
            queue.popleft()
            self._publish_state_changed(entity_id, old, new, sync)
        self._held.pop(entity_id, None)

    def _publish_state_changed(
        self, entity_id: str, old: EntityState | None, new: EntityState | None, sync: bool = False
    ) -> None:
        ctx = (new.context_id, new.context_user_id, new.context_parent_id) if new is not None else (None, None, None)
        # origin: user:<name> | scene:<id> | rule:<name> | None (physical / HA UI / external)
        origin = self.origins.origin_of(ctx[0]) or self.origins.origin_of(ctx[2])
        if new is None:
            self._last_origins.pop(entity_id, None)
        elif not sync or old is None or (old.state, old.attributes) != (new.state, new.attributes):
            if origin is None:
                self._last_origins.pop(entity_id, None)
            else:
                self._last_origins[entity_id] = origin
        self.bus.publish(
            "state_changed",
            {
                "entity_id": entity_id,
                "old_state": old,
                "new_state": new,
                "context_id": ctx[0],
                "user_id": ctx[1],
                "parent_id": ctx[2],
                "origin": origin,
                "sync": sync,  # from a full (re)subscribe snapshot: never fires state rules
            },
        )
