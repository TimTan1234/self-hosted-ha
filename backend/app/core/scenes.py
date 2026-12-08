"""User-editable scenes (SQLite is the source of truth) and the action validation shared with schedules.

``scenes.yaml`` is imported once (``meta`` row ``scenes_seeded``); later edits to the file are ignored
unless the DB is reset or ``python -m app.tools.scenes import-yaml`` is run.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
from typing import Any

from pydantic import BaseModel, Field

from app.core.capabilities import ACCEPTED_PARAMS, FORBIDDEN_SCENE_ACTIONS, ActionError, get_capability
from app.core.db import Database, log_activity_bounded
from app.core.event_bus import EventBus
from app.core.mapper import DeviceMapper, SceneConfig
from app.core.scene_auto import AutoConfig, AutoStatus, build_rule, validate_auto

log = logging.getLogger(__name__)

SEEDED_KEY = "scenes_seeded"
ID_RE = re.compile(r"[a-z0-9_]{1,40}", re.ASCII)  # use fullmatch
TIME_RE = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", re.ASCII)  # use fullmatch


def fingerprint(data: Any) -> str:
    """Short stable digest of a scene / schedule definition (the assistant binds pending edits to it)."""
    return hashlib.sha256(json.dumps(data, sort_keys=True, default=str).encode()).hexdigest()[:16]


class InvalidInput(ValueError):
    """Maps to HTTP 422."""


class Conflict(Exception):
    """Maps to HTTP 409; ``detail`` is the JSON body."""

    def __init__(self, detail: Any) -> None:
        super().__init__(str(detail))
        self.detail = detail


class NotFound(KeyError):
    """Maps to HTTP 404."""


class ActionBody(BaseModel):
    device: str
    action: str
    params: dict[str, Any] = Field(default_factory=dict)


class SceneBody(BaseModel):
    id: str | None = None  # only used on create
    name: str
    icon: str | None = None
    actions: list[ActionBody]
    order: int | None = None
    auto: AutoConfig | None = None


def slugify(text: str, taken: set[str], fallback: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")[:36] or fallback
    slug, n = base, 2
    while slug in taken:
        slug = f"{base}_{n}"[-40:]
        n += 1
    return slug


def validate_action(
    mapper: DeviceMapper, store: Any, alias: str, action: str, params: dict[str, Any], where: str
) -> str | None:
    """Error message (prefixed with ``where``) or None. Uses the same capability checks as ActionService."""
    cfg = mapper.get(alias)
    if cfg is None:
        return f"{where}: unknown device '{alias}'"
    if (cfg.type, action) in FORBIDDEN_SCENE_ACTIONS:
        return f"{where}: {cfg.type} '{action}' is not allowed in scenes or schedules (safety)"
    cap = get_capability(cfg.type)
    raw = store.get_raw(cfg.entity) if store is not None else None
    supported = cap.actions_for(raw, cfg.options)
    if not cap.actions:
        return f"{where}: device '{alias}' ({cfg.type}) has no actions and cannot be a scene action target"
    if action not in supported:
        return f"{where}: device '{alias}' ({cfg.type}) does not support action '{action}' (supported: {', '.join(supported) or 'none'})"
    unknown = sorted(set(params) - ACCEPTED_PARAMS.get((cfg.type, action), frozenset()))
    if unknown:
        return f"{where}: unknown parameter '{unknown[0]}' for action '{action}'"
    try:
        cap.build_call(action, params, cfg.entity, cfg.options, raw)
    except ActionError as exc:
        return f"{where}: {exc.message}"
    except (OverflowError, ValueError, TypeError) as exc:
        return f"{where}: invalid parameter value ({exc.__class__.__name__})"
    return None


def validate_scene(mapper: DeviceMapper, store: Any, scene: SceneConfig) -> str | None:
    for i, a in enumerate(scene.actions):
        err = validate_action(mapper, store, a.device, a.action, a.params, f"actions[{i}]")
        if err:
            return err
    if scene.auto is not None:
        errs = validate_auto(mapper, store, scene.auto, TIME_RE)
        if errs:
            return "; ".join(errs)
    return None


def db_is_seeded(path: str) -> bool:
    """Sync peek (before the DB connects) whether scenes were ever seeded; False for ``:memory:`` / new files."""
    import sqlite3
    from pathlib import Path

    if path == ":memory:" or not Path(path).is_file():
        return False
    try:
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            return con.execute("SELECT 1 FROM meta WHERE key = ?", (SEEDED_KEY,)).fetchone() is not None
        finally:
            con.close()
    except sqlite3.Error:
        return False


async def import_scenes(
    db: Database, scenes: list[SceneConfig], *, replace: bool, mapper: DeviceMapper | None = None
) -> tuple[int, list[str]]:
    """Write yaml scenes into the DB and mark it seeded. Without ``replace`` existing ids are kept.

    With a ``mapper`` invalid scenes are skipped and reported. ``replace`` refuses (``Conflict``) to drop
    a scene that a schedule uses. Returns ``(written, skipped messages)``."""
    skipped: list[str] = []
    valid = []
    for sc in scenes:
        err = validate_scene(mapper, None, sc) if mapper is not None else None
        if err:
            skipped.append(f"scene '{sc.id}' skipped: {err}")
        else:
            valid.append(sc)
    existing = await db.load_scenes()
    have = {s["id"] for s in existing}
    if replace:
        keep = {sc.id for sc in valid}
        used = sorted({
            ref
            for sch in await db.load_schedules()
            for ref in (t.get("scene") for t in (sch["then"], (sch["until"] or {}).get("then") or {}))
            if ref and ref in have and ref not in keep
        })
        if used:
            raise Conflict(f"scenes used by schedules would be removed: {', '.join(used)}")
    base = 0 if replace else len(existing)
    rows = [
        {**sc.model_dump(exclude={"order", "auto_status"}), "order": base + i}
        for i, sc in enumerate(sc for sc in valid if replace or sc.id not in have)
    ]
    await db.save_scenes(rows, replace=replace)
    await db.set_meta(SEEDED_KEY, "1")
    return len(rows), skipped


class SceneService:
    def __init__(self, db: Database, mapper: DeviceMapper, store: Any, bus: EventBus, scenes: list[SceneConfig],
                 schedules: Any = None, seed: Any = None, lock: asyncio.Lock | None = None) -> None:
        self.db, self.mapper, self.store, self.bus = db, mapper, store, bus
        self.scenes = scenes  # the live list shared with Services / the automation engine: mutated in place
        self.schedules = schedules  # ScheduleService (for the delete guard), set after construction
        self._auto_rev: dict[str, int] = {}  # bumped (together with the live-list swap) whenever a scene's auto rule changes
        self.engine: Any = None  # AutomationEngine | None: runs the scenes' ``auto`` blocks as hidden rules
        self.seed = seed  # callable returning the scenes.yaml scenes; only called while the DB is unseeded
        self._lock = lock or asyncio.Lock()  # shared with ScheduleService: scene/schedule reference checks + writes

    async def load(self) -> None:
        """Seed from yaml on first start, then load the DB into the live list."""
        if await self.db.get_meta(SEEDED_KEY) is None:
            await import_scenes(self.db, self.seed() if self.seed else [], replace=True)
        self._set([SceneConfig.model_validate(r) for r in await self.db.load_scenes()])
        for sc in self.scenes:  # registered before the engine starts; its start() resumes for_ holds
            await self._sync_auto(sc.id)

    def _bump(self, scene_id: str) -> int:
        self._auto_rev[scene_id] = self._auto_rev.get(scene_id, 0) + 1
        return self._auto_rev[scene_id]

    async def _sync_auto(self, scene_id: str) -> None:
        """(Re)register or remove the engine rule of one scene, leaving every other rule alone."""
        if self.engine is None:
            return
        scene = next((s for s in self.scenes if s.id == scene_id), None)
        rule = None
        if scene is not None and scene.auto is not None and scene.auto.enabled:
            rev = self._auto_rev.get(scene_id, 0)
            rule = build_rule(scene_id, scene.auto, lambda trigger: self._run_auto(scene_id, rev, trigger))
        try:
            await self.engine.replace_rule(f"auto:{scene_id}", rule)
        except Exception:  # noqa: BLE001
            log.exception("could not register auto-run of scene %s", scene_id)

    async def _run_auto(self, scene_id: str, rev: int, trigger: str) -> None:
        """Rule body: run the scene as origin ``auto:<id>``. Never raises. A fire of a replaced rule is dropped."""
        scene = next((s for s in self.scenes if s.id == scene_id), None)
        if scene is None or self._auto_rev.get(scene_id, 0) != rev or scene.auto is None or not scene.auto.enabled:
            return
        origin = f"auto:{scene_id}"
        error: str | None = None
        results: list[Any] = []
        try:
            actions = self.engine.actions
            results = await asyncio.gather(
                *(actions.execute_guarded(a.device, a.action, a.params, source=origin) for a in scene.actions)
            )
            bad = [r for r in results if not r.ok]
            if bad:
                error = f"{len(bad)}/{len(results)} actions failed: {bad[0].message or bad[0].error}"
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            log.exception("auto-run of scene %s failed", scene_id)
            error = str(exc) or exc.__class__.__name__
        scene.auto_status = AutoStatus(
            last_fired=self.engine.clock.now().isoformat(), last_result="error" if error else "ok", last_error=error
        )
        try:
            item = await log_activity_bounded(
                self.db,
                kind="scene_auto",
                source=origin,
                action=scene_id,
                params={"trigger": trigger},
                ok=error is None,
                error=error,
                message=f"scene '{scene.name}' auto-run ({trigger}): "
                + (error or f"{sum(r.ok for r in results)}/{len(results)} ok"),
            )
            if item is not None:
                self.bus.publish("activity", {"item": item})
        except Exception:  # noqa: BLE001
            log.exception("could not write activity log")
        self.bus.publish("scenes", {"scenes": self.list()})

    def _set(self, scenes: list[SceneConfig]) -> None:
        self.scenes[:] = sorted(scenes, key=lambda s: s.order)  # stable: ties keep insertion order

    def list(self) -> list[dict[str, Any]]:
        return [s.model_dump() for s in self.scenes]

    def _check(self, body: SceneBody) -> tuple[str, list[dict[str, Any]]]:
        name = body.name.strip()
        errors: list[str] = []
        if not 1 <= len(name) <= 40:
            errors.append("name must be 1-40 characters")
        if not 1 <= len(body.actions) <= 50:
            errors.append("a scene needs 1-50 actions")
        for i, a in enumerate(body.actions):
            err = validate_action(self.mapper, self.store, a.device, a.action, a.params, f"actions[{i}]")
            if err:
                errors.append(err)
        if body.auto is not None:
            errors += validate_auto(self.mapper, self.store, body.auto, TIME_RE)
        if errors:
            raise InvalidInput("; ".join(errors))
        return name, [a.model_dump() for a in body.actions]

    async def create(self, body: SceneBody, user: str) -> dict[str, Any]:
        name, actions = self._check(body)
        async with self._lock:
            ids = {s.id for s in self.scenes}
            if body.id is not None:
                if not ID_RE.fullmatch(body.id):
                    raise InvalidInput("id must match [a-z0-9_]{1,40}")
                if body.id in ids:
                    raise Conflict(f"scene '{body.id}' already exists")
                sid = body.id
            else:
                sid = slugify(name, ids, "scene")
            order = body.order if body.order is not None else max((s.order for s in self.scenes), default=-1) + 1
            scene = SceneConfig(id=sid, name=name, icon=body.icon, actions=actions, order=order, auto=body.auto)
            await self.db.save_scene(scene.model_dump(exclude={"auto_status"}))
            self._set([*self.scenes, scene])
            self._bump(sid)
            await self._sync_auto(sid)
        await self._changed(user, "create", scene)
        return scene.model_dump()

    def fingerprint(self, scene_id: str) -> str | None:
        sc = next((s for s in self.scenes if s.id == scene_id), None)
        return None if sc is None else fingerprint(sc.model_dump(exclude={"auto_status", "order"}))

    async def update(self, scene_id: str, body: SceneBody, user: str, *, expect: str | None = None) -> dict[str, Any]:
        name, actions = self._check(body)
        async with self._lock:
            old = next((s for s in self.scenes if s.id == scene_id), None)
            if old is None:
                raise NotFound(scene_id)
            if expect is not None and self.fingerprint(scene_id) != expect:
                raise Conflict("stale: the scene changed after it was proposed")
            order = body.order if body.order is not None else old.order
            keep = "auto" not in body.model_fields_set  # PUT without an auto key keeps it; "auto": null clears it
            auto = old.auto if keep else body.auto
            scene = SceneConfig(
                id=scene_id, name=name, icon=body.icon, actions=actions, order=order, auto=auto,
                auto_status=old.auto_status if auto is not None else None,
            )
            await self.db.save_scene(scene.model_dump(exclude={"auto_status"}))
            changed = (auto.model_dump() if auto else None) != (old.auto.model_dump() if old.auto else None)
            self._set([scene if s.id == scene_id else s for s in self.scenes])
            if changed:  # unchanged auto keeps the running rule (pending hold, cooldown)
                self._bump(scene_id)
                await self._sync_auto(scene_id)
        await self._changed(user, "update", scene)
        return scene.model_dump()

    async def delete(self, scene_id: str, user: str, *, expect: str | None = None) -> None:
        async with self._lock:
            old = next((s for s in self.scenes if s.id == scene_id), None)
            if old is None:
                raise NotFound(scene_id)
            if expect is not None and self.fingerprint(scene_id) != expect:
                raise Conflict("stale: the scene changed after it was proposed")
            used = self.schedules.referencing_scene(scene_id) if self.schedules is not None else []
            if used:
                raise Conflict({"message": f"scene '{scene_id}' is used by schedules", "schedules": used})
            await self.db.delete_scene(scene_id)
            self._set([s for s in self.scenes if s.id != scene_id])
            self._bump(scene_id)
            await self._sync_auto(scene_id)
        await self._changed(user, "delete", old)

    async def reorder(self, ids: list[str], user: str) -> list[dict[str, Any]]:
        async with self._lock:
            if sorted(ids) != sorted(s.id for s in self.scenes):
                raise InvalidInput("ids must list every existing scene exactly once")
            await self.db.set_scene_positions(ids)
            pos = {sid: i for i, sid in enumerate(ids)}
            self._set([s.model_copy(update={"order": pos[s.id]}) for s in self.scenes])
        await self._changed(user, "reorder", None)
        return self.list()

    async def _changed(self, user: str, op: str, scene: SceneConfig | None) -> None:
        self.bus.publish("scenes", {"scenes": self.list()})
        try:
            item = await log_activity_bounded(
                self.db,
                kind="scene_edit",
                source=f"user:{user}",
                action=op,
                params={"scene": scene.id} if scene else None,
                message=f"scene '{scene.name}' {op}d" if scene else "scenes reordered",
            )
            if item is not None:
                self.bus.publish("activity", {"item": item})
        except Exception:  # noqa: BLE001
            log.exception("could not write activity log")
