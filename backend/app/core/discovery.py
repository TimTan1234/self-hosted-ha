"""Device auto-discovery: HA entities that are not mapped yet become candidates an admin confirms.

Read-only toward HA: it only reads the entity/device/area registries and ``get_states``. Candidates are rebuilt
from the registries on every (re)connect, on the HA event ``entity_registry_updated`` (bursts are coalesced) and on
manual refresh. When the event subscription fails, a periodic scan (``DISCOVERY_POLL_SECONDS``) takes over.

Bus topics: ``discovery`` ``{count, candidates}`` (candidate set changed), ``device_added`` ``{alias, state}``,
``device_removed`` ``{alias}``. Added devices live in the DB table ``discovered_devices`` and are merged into the
mapper after devices.yaml at startup (devices.yaml wins).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
import sqlite3
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException
from pydantic import ValidationError

from app.core.capabilities import DOMAIN_TO_TYPE
from app.core.db import log_activity_bounded
from app.core.ha_client import HAError
from app.core.mapper import ConfigError, DeviceConfig, check_device
from app.core.scenes import Conflict, InvalidInput, NotFound

log = logging.getLogger(__name__)

UNASSIGNED = "unassigned"
#: which entity stands for a physical device (e.g. xiaomi_miot exposes every property as an entity)
DOMAIN_PRIORITY = {d: i for i, d in enumerate(
    ("climate", "fan", "cover", "light", "media_player", "camera", "switch", "sensor", "binary_sensor", "event")
)}
MAIN_DOMAINS = {"climate": 0, "fan": 0, "cover": 0, "media_player": 0, "camera": 0, "light": 0}
MAIN_BINARY_CLASSES = {"occupancy", "presence", "motion", "moisture", "door", "window", "smoke", "gas"}
MAIN_SENSOR_CLASSES = {"pm25", "temperature", "humidity", "co2", "illuminance"}
EVENT_RANK = 4  # after the sensor classes (rank 3), before "everything else"
ALIAS_RE = re.compile(r"^[a-z0-9_]+\.[a-z0-9_]+$")
SCAN_TIMEOUT_S = 15.0
FIRST_STATE_WAIT_S = 2.0


class DiscoveryError(Exception):
    """Rendered by the API as ``{"code": ..., "message": ...}`` with ``status`` (e.g. 503 ``discovery_disabled``)."""

    def __init__(self, code: str, message: str, status: int = 503) -> None:
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


_SLUG_RE = re.compile(r"[^a-z0-9]+")


def slugify(text: str) -> str:
    return _SLUG_RE.sub("_", text.lower()).strip("_") or "x"


def skip_reason(ent: dict[str, Any], *, include_diagnostic: bool = False) -> str | None:
    """Why a registry entity is not a device candidate (None = it is one). Shared with tools/gen_devices.py."""
    if DOMAIN_TO_TYPE.get(ent["entity_id"].split(".", 1)[0]) is None:
        return "no capability"
    if ent.get("disabled_by") or ent.get("hidden_by"):
        return "disabled/hidden"
    if ent.get("entity_category") in ("diagnostic", "config") and not include_diagnostic:
        return "diagnostic/config"
    return None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class DiscoveryService:
    def __init__(self, services: Any, *, lock: asyncio.Lock | None = None, debounce_s: float = 2.0) -> None:
        self.s = services  # late bound: schedules / kiosk / client are read when needed
        self.debounce_s = debounce_s
        self._lock = lock or asyncio.Lock()  # shared with scene/schedule edits: reference checks stay consistent
        self._scan_lock = asyncio.Lock()
        self._raw: tuple[list[Any], list[Any], list[Any], list[Any]] | None = None  # areas, devices, entities, states
        self._candidates: dict[str, dict[str, Any]] = {}
        self._ignored: set[str] = set()
        self._main: dict[str, str] = {}  # HA device_id -> user chosen main entity_id (persisted)
        self._parents: dict[str, str] = {}
        self.group_members: dict[str, tuple[str, list[str]]] = {}  # device_id -> (main, members)
        self._seen: dict[str, str] = {}  # entity -> first_seen (persisted)
        self._unsaved_seen: dict[str, str] = {}
        self._sig: list[Any] = []
        self.last_scan_at: str | None = None
        self.scan_error: str | None = None
        self._mode = "event"
        self._scan_requested = False
        self._tasks: set[asyncio.Task[Any]] = set()
        self._poll_task: asyncio.Task[Any] | None = None
        self._unsub_bus: Any = None
        self._event_sub: Any = None

    @property
    def lock(self) -> asyncio.Lock:
        """Device lifecycle lock (shared with scene/schedule edits): held by add / remove and by device edits."""
        return self._lock

    @property
    def enabled(self) -> bool:
        return bool(self.s.settings.discovery_enabled)

    @property
    def scan_mode(self) -> str:
        return self._mode

    # ---- startup / shutdown ---------------------------------------------------------
    async def load(self) -> None:
        """Merge DB devices into the mapper (after devices.yaml, which wins) and subscribe their entities."""
        s = self.s
        entities: list[str] = []
        for row in await s.db.load_discovered_devices():
            alias, entity = row["alias"], row["entity"]
            if alias in s.mapper.aliases or s.mapper.aliases_for_entity(entity):
                log.warning("discovered device %s (%s) conflicts with devices.yaml: skipped", alias, entity)
                continue
            room = row["room"]
            if room is not None and not s.mapper.has_room(room):
                log.warning("discovered device %s: room '%s' no longer exists, loading it without a room", alias, room)
                room = None
            try:
                cfg = DeviceConfig(entity=entity, name=row["name"], room=room, type=row["type"])
                s.mapper.add_device(alias, cfg)
                s.store.add_alias(alias)
            except (ValidationError, ConfigError) as exc:
                log.warning("discovered device %s is invalid (%s): skipped", alias, exc)
                continue
            entities.append(entity)
        self._ignored = set(await s.db.load_discovery_ignored())
        self._seen = await s.db.load_discovery_seen()
        self._main = await s.db.load_group_main()
        self._regroup()
        await self._watch(entities)  # rules validated by the engine constructor are re-checked by the caller

    async def _watch(self, entities: list[str]) -> None:
        watch = getattr(self.s.client, "watch_entities", None)
        if entities and watch is not None:
            await watch(entities)

    async def start(self) -> None:
        if not self.enabled:
            return
        self._unsub_bus = self.s.bus.subscribe("connection", self._on_connection)
        self._poll_task = asyncio.get_running_loop().create_task(self._poll_loop(), name="discovery-poll")
        subscribe = getattr(self.s.client, "subscribe_event", None)
        if subscribe is None:
            self._fallback("client has no event subscription")
        else:
            try:
                self._event_sub = await subscribe(
                    "entity_registry_updated", lambda _event: self.request_scan(), on_error=lambda exc: self._fallback(str(exc))
                )
            except HAError as exc:
                self._fallback(str(exc))
        if self.s.store.ha_connected:
            self.request_scan()

    async def stop(self) -> None:
        if self._unsub_bus is not None:
            self._unsub_bus()
            self._unsub_bus = None
        tasks = [t for t in (self._poll_task, *self._tasks) if t is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._poll_task = None
        if self._event_sub is not None:
            try:
                await self.s.client.unsubscribe_trigger(self._event_sub)
            except Exception:  # noqa: BLE001 - shutting down
                pass
            self._event_sub = None

    def _fallback(self, reason: str) -> None:
        if self._mode != "poll":
            log.warning("HA entity registry events unavailable (%s): discovery polls every %.0fs", reason, self.s.settings.discovery_poll_seconds)
        self._mode = "poll"

    def _on_connection(self, payload: dict[str, Any]) -> None:
        if payload.get("ha_connected"):
            self.request_scan()

    async def _poll_loop(self) -> None:
        while True:
            await asyncio.sleep(max(1.0, self.s.settings.discovery_poll_seconds))
            if self._mode == "poll" and self.s.store.ha_connected:
                await self.scan()  # never raises

    # ---- scanning -------------------------------------------------------------------
    def request_scan(self) -> None:
        """Coalesce a burst of triggers into one scan ``debounce_s`` after the first."""
        if self._scan_requested:
            return
        self._scan_requested = True
        task = asyncio.get_running_loop().create_task(self._debounced(), name="discovery-scan")
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _debounced(self) -> None:
        await asyncio.sleep(self.debounce_s)
        self._scan_requested = False
        await self.scan()  # never raises

    async def scan(self) -> None:
        """Read the registries and rebuild the candidates. Never raises; a failure keeps the last result."""
        async with self._scan_lock:
            try:
                await self._scan()
            except asyncio.CancelledError:
                raise
            except HAError as exc:
                self._scan_failed(str(exc))
            except Exception as exc:  # noqa: BLE001 - malformed registry data must not kill the poll / debounce tasks
                log.exception("discovery scan crashed")
                self._scan_failed(f"{type(exc).__name__}: {exc}")

    def _scan_failed(self, message: str) -> None:
        if message != self.scan_error:
            log.warning("discovery scan failed: %s", message)
        self.scan_error = message

    @staticmethod
    def _clean(rows: Any, key: str, what: str) -> list[dict[str, Any]]:
        """Keep the well-formed registry rows (dicts with a string ``key``); warn about the rest."""
        good = [r for r in rows if isinstance(r, dict) and isinstance(r.get(key), str) and r[key]] if isinstance(rows, list) else []
        total = len(rows) if isinstance(rows, list) else 0
        if len(good) != total or not isinstance(rows, list):
            log.warning("discovery: ignored %d malformed %s row(s)", total - len(good), what)
        return good

    async def _scan(self) -> None:
        send = self.s.client.send_command
        areas = await send({"type": "config/area_registry/list"}, timeout=SCAN_TIMEOUT_S)
        devices = await send({"type": "config/device_registry/list"}, timeout=SCAN_TIMEOUT_S)
        entities = await send({"type": "config/entity_registry/list"}, timeout=SCAN_TIMEOUT_S)
        states = await send({"type": "get_states"}, timeout=SCAN_TIMEOUT_S)
        entities = [e for e in self._clean(entities, "entity_id", "entity registry") if "." in e["entity_id"]]
        states = [
            {**st, "attributes": st["attributes"] if isinstance(st.get("attributes"), dict) else {}}
            for st in self._clean(states, "entity_id", "state")
        ]
        raw = (self._clean(areas, "area_id", "area registry"), self._clean(devices, "id", "device registry"), entities, states)
        previous = self._raw
        self._raw = raw
        try:
            self._recompute()
        except Exception:
            self._raw = previous  # bad data must not stay behind
            raise
        self.last_scan_at = _now()
        self.scan_error = None
        if self._unsaved_seen:
            try:
                await self.s.db.add_discovery_seen(self._unsaved_seen)
                self._unsaved_seen = {}
            except Exception:  # noqa: BLE001 - first_seen is cosmetic
                log.exception("could not persist discovery first_seen")
        self._publish_if_changed()

    def _match_room(self, area_id: str | None, area_name: str | None) -> str | None:
        keys = {k.casefold() for a in (area_id, area_name) if a for k in (a, slugify(a))}
        for room in self.s.mapper.rooms_list():
            if {room["id"].casefold(), (room["name"] or "").casefold()} & keys:
                return room["id"]
        return None

    def _suggest_alias(self, room: str | None, entity_id: str, avoid: set[str] = frozenset()) -> str:  # type: ignore[assignment]
        base = f"{slugify(room) if room else UNASSIGNED}.{slugify(entity_id.split('.', 1)[1])}"
        alias, n = base, 2
        while alias in avoid or self.s.mapper.get(alias) is not None:
            alias, n = f"{base}_{n}", n + 1
        return alias

    def _recompute(self) -> None:
        mapper = self.s.mapper
        areas, devices, entities, states = self._raw or ([], [], [], [])
        area_names = {a["area_id"]: a.get("name") or a["area_id"] for a in areas}
        dev_by_id = {d["id"]: d for d in devices}
        state_by_id = {st["entity_id"]: st for st in states}
        # Preserve rooms_list() priority while making each room match an O(1) lookup.
        room_lookup: dict[str, tuple[int, str]] = {}
        for idx, room_info in enumerate(mapper.rooms_list()):
            room_id = room_info["id"]
            for key in {room_id.casefold(), (room_info["name"] or "").casefold()}:
                if key:
                    room_lookup.setdefault(key, (idx, room_id))
        room_cache: dict[tuple[str | None, str | None], str | None] = {}

        def matched_room(area_id: str | None, area_name: str | None) -> str | None:
            cache_key = (area_id, area_name)
            if cache_key not in room_cache:
                keys = {k.casefold() for a in (area_id, area_name) if a for k in (a, slugify(a))}
                matches = (room_lookup[key] for key in keys if key in room_lookup)
                room_cache[cache_key] = min(matches, default=(0, None))[1]
            return room_cache[cache_key]

        out: dict[str, dict[str, Any]] = {}
        suggested: set[str] = set()  # aliases already suggested in this scan (entities are sorted: deterministic)
        sorted_entities = sorted(entities, key=lambda e: e["entity_id"])
        for ent in sorted_entities:
            eid = ent["entity_id"]
            if eid in self._ignored or mapper.aliases_for_entity(eid) or skip_reason(ent):
                continue
            dev = dev_by_id.get(ent.get("device_id")) or {}
            st = state_by_id.get(eid) or {}
            area_id = ent.get("area_id") or dev.get("area_id")
            area = area_names.get(area_id) if area_id else None
            room = matched_room(area_id, area)
            dev_name = dev.get("name_by_user") or dev.get("name")
            name = (
                ent.get("name") or (st.get("attributes") or {}).get("friendly_name")
                or ent.get("original_name") or dev_name or eid
            )
            if eid not in self._seen:
                self._seen[eid] = self._unsaved_seen[eid] = _now()
            alias = self._suggest_alias(room, eid, suggested)
            suggested.add(alias)
            out[eid] = {
                "entity_id": eid,
                "type": DOMAIN_TO_TYPE[eid.split(".", 1)[0]],
                "alias": alias,
                "name": name,
                "room": room,
                "area": area,
                "device_id": ent.get("device_id"),
                "device_name": dev_name,
                "manufacturer": dev.get("manufacturer"),
                "model": dev.get("model"),
                "first_seen": self._seen[eid],
                "state": st.get("state"),
            }
        self._regroup()  # first: candidate parents point at the group's main card
        self._group(out, sorted_entities)
        self._candidates = out

    def _groups(self) -> dict[str, list[str]]:
        """HA device_id -> hub aliases (source ha) on it, only devices with at least two aliases."""
        if not self.enabled:
            return {}
        mapper = self.s.mapper
        dev_of = {e["entity_id"]: e.get("device_id") for e in (self._raw or ([], [], [], []))[2]}
        out: dict[str, list[str]] = {}
        for alias in sorted(mapper.aliases):
            cfg = mapper.get(alias)
            if cfg is not None and cfg.source == "ha" and dev_of.get(cfg.entity):
                out.setdefault(dev_of[cfg.entity], []).append(alias)
        return {d: a for d, a in out.items() if len(a) >= 2}

    def _main_rank(self, alias: str, reg: dict[str, Any], states: dict[str, Any]) -> tuple[int, str, str]:
        eid = self.s.mapper.get(alias).entity  # type: ignore[union-attr]
        domain = eid.split(".", 1)[0]
        r = reg.get(eid, {})
        dclass = (states.get(eid, {}).get("attributes") or {}).get("device_class") or r.get("device_class") or r.get("original_device_class")
        if domain in MAIN_DOMAINS:
            rank = 99 if domain == "light" and "indicator" in eid else 0
        elif domain == "binary_sensor" and dclass in MAIN_BINARY_CLASSES:
            rank = 1
        elif domain == "switch":
            rank = 2
        elif domain == "sensor" and dclass in MAIN_SENSOR_CLASSES:
            rank = 3
        elif domain == "event":
            rank = EVENT_RANK
        else:
            rank = EVENT_RANK + 1
        return rank, eid, alias

    def _regroup(self) -> None:
        """Recompute alias -> main alias of the same physical device; refresh devices whose parent changed."""
        _, _, entities, states = self._raw or ([], [], [], [])
        reg = {e["entity_id"]: e for e in entities}
        by_state = {st["entity_id"]: st for st in states}
        parents: dict[str, str] = {}
        self.group_members = {}
        for device_id, aliases in self._groups().items():
            chosen = [a for a in aliases if self.s.mapper.get(a).entity == self._main.get(device_id)]  # type: ignore[union-attr]
            main = min(chosen or aliases, key=lambda a: self._main_rank(a, reg, by_state))
            self.group_members[device_id] = (main, aliases)
            main_rank = self._main_rank(main, reg, by_state)[0]  # only strictly worse classes become children
            parents.update({a: main for a in aliases if a != main and (
                (r := self._main_rank(a, reg, by_state)[0]) > main_rank or r == main_rank == EVENT_RANK  # one button = one card
            )})
        old = self._parents
        self._parents = parents
        self.s.mapper.set_parents(parents)
        for alias in sorted({a for a in (*old, *parents) if old.get(a) != parents.get(a)}, key=lambda a: (a in parents, a)):  # new mains first
            if self.s.store.device_state(alias) is not None:  # a hot-added alias is announced by device_added
                self.s.store.refresh_alias(alias)

    def _group(self, out: dict[str, dict[str, Any]], entities: list[dict[str, Any]]) -> None:
        """Mark one ``primary`` candidate per physical HA device; siblings of an already mapped device point at it."""
        mapped: dict[str, str] = {}  # device_id -> first alias of a mapped entity of that device
        for ent in entities:  # caller supplies the same sorted sequence used to build candidates
            aliases = self.s.mapper.aliases_for_entity(ent["entity_id"])
            if ent.get("device_id") and aliases:
                mapped.setdefault(ent["device_id"], aliases[0])
        for device_id, (main, _) in self.group_members.items():
            mapped[device_id] = main
        by_device: dict[str, list[str]] = {}
        for eid, c in out.items():  # out is in entity_id order
            c["primary"], c["parent_alias"] = True, None
            if c["device_id"]:
                by_device.setdefault(c["device_id"], []).append(eid)
        for device_id, eids in by_device.items():
            parent = mapped.get(device_id)
            if parent is None:
                best = min(eids, key=lambda e: (DOMAIN_PRIORITY.get(e.split(".", 1)[0], len(DOMAIN_PRIORITY)), e))
                eids = [e for e in eids if e != best]
            for eid in eids:
                out[eid]["primary"], out[eid]["parent_alias"] = False, parent

    def _publish_if_changed(self) -> None:
        sig = [tuple((k, v) for k, v in c.items() if k != "state") for c in self._candidates.values()]
        if sig != self._sig:
            self._sig = sig
            self.s.bus.publish("discovery", self.payload())

    # ---- views ----------------------------------------------------------------------
    def payload(self) -> dict[str, Any]:
        candidates = list(self._candidates.values())
        # count = new physical devices (UI badge); total = every candidate entity
        return {"count": sum(c["primary"] for c in candidates), "total": len(candidates), "candidates": candidates}

    def body(self) -> dict[str, Any]:
        friendly = {st["entity_id"]: (st.get("attributes") or {}).get("friendly_name") for st in (self._raw or ([],) * 4)[3]}
        pay = self.payload()
        return {
            "count": pay["count"],
            "total": pay["total"],
            "candidates": pay["candidates"],
            "ignored": [{"entity_id": e, "name": friendly.get(e)} for e in sorted(self._ignored)],
            "last_scan_at": self.last_scan_at,
            "scan_mode": self._mode,
            "scan_error": self.scan_error,
        }

    # ---- edits ----------------------------------------------------------------------
    async def add(self, entity_id: str, fields: dict[str, Any], user: str) -> dict[str, Any]:
        """Add a candidate as a device and return its state; ``fields`` holds the keys the caller sent
        (alias, name, room, type)."""
        s = self.s
        async with self._lock:
            cand = self._candidates.get(entity_id)
            if cand is None:
                raise NotFound(entity_id)
            alias = fields.get("alias")
            if alias is None:
                alias = self._suggest_alias(cand["room"], entity_id)  # the suggestion may have been taken since the scan
            elif not isinstance(alias, str) or not ALIAS_RE.fullmatch(alias):
                raise InvalidInput("alias must look like 'room.name' (lowercase letters, digits and _)")
            if alias in s.mapper.aliases:
                raise Conflict(f"alias '{alias}' is already used")
            name = fields["name"] if "name" in fields else cand["name"]  # omitted: the suggestion; null: HA friendly_name
            if name is not None:
                name = name.strip() if isinstance(name, str) else ""
                if not 1 <= len(name) <= 64:
                    raise InvalidInput("name must be 1-64 characters")
            room = fields["room"] if "room" in fields else cand["room"]
            dtype = fields.get("type") or cand["type"]
            try:
                cfg = DeviceConfig(entity=entity_id, name=name, room=room, type=dtype)
                check_device(alias, cfg, {r["id"] for r in s.mapper.rooms_list()})
            except (ValidationError, ConfigError) as exc:
                raise InvalidInput(str(exc)) from exc
            try:  # replaces a stale row (skipped at startup) that still holds this alias or entity
                await s.db.add_discovered_device(alias, entity_id, dtype, name, room)
            except sqlite3.IntegrityError as exc:
                raise Conflict(f"alias '{alias}' or entity '{entity_id}' is already stored") from exc
            s.mapper.add_device(alias, cfg)
            await self._watch([entity_id])
            for _ in range(int(FIRST_STATE_WAIT_S / 0.05)):  # the live subscription's first event follows its result
                if s.store.get_raw(entity_id) is not None:
                    break
                await asyncio.sleep(0.05)
            self._recompute()  # grouping first: the new device's state and device_added carry the final parent
            state = s.store.add_alias(alias)
        s.bus.publish("device_added", {"alias": alias, "state": state})
        self._publish_if_changed()
        if s.automations is not None:
            await s.automations.revalidate_rules()  # rules that waited for this alias become active
        await self._after_change(user, "device_add", alias, f"device '{alias}' added from discovery")
        return state

    async def set_ignored(self, entity_id: str, ignored: bool) -> None:
        async with self._lock:
            if ignored:
                if entity_id not in self._candidates and entity_id not in self._ignored:
                    raise NotFound(entity_id)
            elif entity_id not in self._ignored:
                raise NotFound(entity_id)
            await self.s.db.set_discovery_ignored(entity_id, ignored)
            (self._ignored.add if ignored else self._ignored.discard)(entity_id)
            self._recompute()
        self._publish_if_changed()

    async def set_main(self, alias: str) -> dict[str, Any]:
        """Make ``alias`` the main device of its physical HA device group (>= 2 hub devices)."""
        async with self._lock:
            cfg = self.s.mapper.get(alias)
            if cfg is None:
                raise NotFound(alias)
            if self._raw is None:
                raise HTTPException(503, "discovery_not_ready")
            device_id = self._group_of(alias)
            if device_id is None:
                raise Conflict("not_grouped")
            await self.s.db.set_group_main(device_id, cfg.entity)  # a scan may regroup during this await
            self._main[device_id] = cfg.entity
            self._recompute()
            device_id = self._group_of(alias)
            if device_id is None or self.group_members[device_id][0] != alias:
                raise Conflict("not_grouped")
            return {"device_id": device_id, "main": alias, "members": self.group_members[device_id][1]}

    def _group_of(self, alias: str) -> str | None:
        return next((d for d, (_, members) in self.group_members.items() if alias in members), None)

    async def remove(self, alias: str, user: str) -> None:
        s = self.s
        # same locks as the writers whose references are checked, in a fixed order: edit lock, then kiosk lock
        async with self._lock, (s.kiosk._lock if s.kiosk is not None else contextlib.nullcontext()):
            if s.mapper.get(alias) is None:
                raise NotFound(alias)
            if not s.mapper.is_discovered(alias):
                raise Conflict({"message": f"device '{alias}' comes from devices.yaml and cannot be removed here"})
            refs = {
                "scenes": [
                    sc.id for sc in s.scenes
                    if any(a.device == alias for a in sc.actions)
                    or (sc.auto is not None and (
                        any(t.device == alias for t in sc.auto.triggers)
                        or any(d.device == alias for d in sc.auto.conditions.devices or ())
                    ))
                ],
                "schedules": s.schedules.referencing_device(alias) if s.schedules is not None else [],
                "kiosk": s.kiosk.referencing_device(alias) if s.kiosk is not None else [],
            }
            refs = {k: v for k, v in refs.items() if v}
            if refs:
                raise Conflict({"message": f"device '{alias}' is still used", **refs})
            entity = s.mapper.get(alias).entity  # type: ignore[union-attr]
            await s.db.delete_discovered_device(alias)  # also drops a stored main override
            s.mapper.remove_device(alias)
            s.store.remove_alias(alias)
            s.actions.forget_alias(alias)  # queued slider commands must not reach a replacement device
            if not s.mapper.aliases_for_entity(entity):
                await s.db.delete_group_main(entity)
                self._main = {d: e for d, e in self._main.items() if e != entity}
                unwatch = getattr(s.client, "unwatch_entities", None)
                if unwatch is not None:
                    unwatch([entity])
            self._recompute()
        s.bus.publish("device_removed", {"alias": alias})
        self._publish_if_changed()
        if s.automations is not None:
            await s.automations.forget_alias(alias)
        await self._after_change(user, "device_remove", alias, f"device '{alias}' removed")

    async def _after_change(self, user: str, kind: str, alias: str, message: str) -> None:
        s = self.s
        if s.kiosk is not None:
            await s.kiosk._rebroadcast()  # default layouts list the room's devices
        try:
            item = await log_activity_bounded(
                s.db, kind=kind, source=f"user:{user}", alias=alias, action=kind, params=None, message=message
            )
            if item is not None:
                s.bus.publish("activity", {"item": item})
        except Exception:  # noqa: BLE001
            log.exception("could not write activity log")
