"""User-editable scenes (SQLite is the source of truth) and the action validation shared with schedules.

``scenes.yaml`` is imported once (``meta`` row ``scenes_seeded``); later edits to the file are ignored
unless the DB is reset or ``python -m app.tools.scenes import-yaml`` is run.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

from pydantic import BaseModel, Field

from app.core.capabilities import ACCEPTED_PARAMS, FORBIDDEN_SCENE_ACTIONS, ActionError, get_capability
from app.core.db import Database, log_activity_bounded
from app.core.event_bus import EventBus
from app.core.mapper import DeviceMapper, SceneConfig
from app.core.actions import VERIFIABLE_PARAMS, action_failures, expected_state, matches_expected
from app.core.revisions import fingerprint, scene_outcome, scene_version
from app.core.scene_auto import AutoConfig, AutoStatus, build_rule, validate_auto

log = logging.getLogger(__name__)

SEEDED_KEY = "scenes_seeded"
ID_RE = re.compile(r"[a-z0-9_]{1,40}", re.ASCII)  # use fullmatch
TIME_RE = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", re.ASCII)  # use fullmatch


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
    if mapper.requires_power_confirmation(alias, action):
        return f"{where}: {alias} 受断电保护，只能在设备页手动确认关闭"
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
        self._last_runs: dict[str, dict[str, Any]] = {}
        self._pending: dict[str, set[str]] = {}  # failed alias -> scenes awaiting an observed recovery
        self.bus.subscribe("activity", self._on_activity)
        self.bus.subscribe("device_update", self._on_device)
        self.bus.subscribe("connection", self._on_connection)
        self.engine: Any = None  # AutomationEngine | None: runs the scenes' ``auto`` blocks as hidden rules
        self.seed = seed  # callable returning the scenes.yaml scenes; only called while the DB is unseeded
        self._lock = lock or asyncio.Lock()  # shared with ScheduleService: scene/schedule reference checks + writes

    async def load(self) -> None:
        """Seed from yaml on first start, then load the DB into the live list."""
        if await self.db.get_meta(SEEDED_KEY) is None:
            await import_scenes(self.db, self.seed() if self.seed else [], replace=True)
        self._set([SceneConfig.model_validate(r) for r in await self.db.load_scenes()])
        for item in await self.db.latest_scene_runs():
            if not item["ok"]:
                saved = await self.db.get_meta("scene_review:" + item["action"])
                if saved:
                    try:
                        review = json.loads(saved)
                        if review["id"] == item["id"] and isinstance(review["aliases"], list):
                            item["reviewed"] = [a for a in review["aliases"] if isinstance(a, str)]
                    except (ValueError, KeyError, TypeError):
                        log.warning("Ignoring unreadable scene review for %s", item["action"])
            self._remember_run(item)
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

    def _check_vacancy(self, scene: SceneConfig, *, firing: bool = False, live: bool = True) -> None:
        """Keep the reviewed room and sensor binding even if devices move after saving."""
        auto = scene.auto
        if auto is None or auto.vacancy_room is None:
            return
        if self.engine is None:
            raise InvalidInput("中控未启用自动化，暂时无法使用无人关灯")
        room = auto.vacancy_room
        if len(auto.triggers) != 1:
            raise InvalidInput("无人关灯只支持一个人体存在传感器")
        trigger = auto.triggers[0]
        if (trigger.kind != "state" or trigger.to is not False or trigger.attr not in (None, "active", "occupied")
                or type(trigger.for_minutes) is not int or not 1 <= trigger.for_minutes <= 1440):
            raise InvalidInput("无人关灯需连续无人 1 到 1440 个整分钟")
        sensor = self.mapper.get(trigger.device)
        if (not room or not sensor or sensor.type != "binary_sensor" or self.mapper.room_of(trigger.device) != room
                or (live and (not self.store.is_connected(sensor.entity)
                              or (self.store.device_state(trigger.device) or {}).get("occupied") is None))):
            raise InvalidInput("请核对房间并选择在线的人体存在传感器")
        targets = set()
        for action in scene.actions:
            cfg = self.mapper.get(action.device)
            if (not cfg or cfg.type != "light" or self.mapper.room_of(action.device) != room
                    or action.action != "turn_off" or action.params or cfg.entity in targets):
                raise InvalidInput("无人关灯只能关闭所选房间的灯，请重新核对设备")
            targets.add(cfg.entity)
        if not firing and any(
            other.id != scene.id and other.auto and other.auto.vacancy_room is not None
            and any(t.device == trigger.device for t in other.auto.triggers) for other in self.scenes
        ):
            raise Conflict("这个传感器已设无人关灯，请编辑已有场景")

    async def _run_auto(self, scene_id: str, rev: int, trigger: str) -> None:
        """Rule body: run the scene as origin ``auto:<id>``. Never raises. A fire of a replaced rule is dropped."""
        scene = next((s for s in self.scenes if s.id == scene_id), None)
        if scene is None or self._auto_rev.get(scene_id, 0) != rev or scene.auto is None or not scene.auto.enabled:
            return
        origin = f"auto:{scene_id}"
        error: str | None = None
        results: list[Any] = []
        try:
            if scene.auto.vacancy_room is not None:
                self._check_vacancy(scene, firing=True)
                if self.store.device_state(scene.auto.triggers[0].device)["occupied"] is not False:
                    return  # somebody returned between timer expiry and dispatch
            actions = self.engine.actions
            results = await asyncio.gather(
                *(actions.execute_guarded(a.device, a.action, a.params, source=origin) for a in scene.actions)
            )
            error = action_failures(results)
        except InvalidInput as exc:
            error = str(exc)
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
                params={"trigger": trigger, "name": scene.name, **scene_outcome(scene, results)},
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

    def _remember_run(self, item: dict[str, Any]) -> None:
        sid = item["action"]
        params = item.get("params") or {}
        if "definition" not in params or item["id"] <= self._last_runs.get(sid, {}).get("id", -1):
            return
        self._forget_run(sid)
        self._last_runs[sid] = {
            "id": item["id"], "at": item["ts"], "ok": item["ok"],
            "definition": params["definition"], "failures": params.get("failures", []),
            **({"reviewed": item["reviewed"]} if item.get("reviewed") else {}),
        }
        for failure in params.get("failures", []):
            alias = failure.get("alias")
            if alias and alias not in item.get("reviewed", ()):
                self._pending.setdefault(alias, set()).add(sid)

    def _untrack(self, sid: str, alias: str) -> None:
        pending = self._pending.get(alias)
        if pending:
            pending.discard(sid)
            if not pending:
                self._pending.pop(alias)

    def _forget_run(self, sid: str) -> None:
        previous = self._last_runs.pop(sid, {})
        for failure in previous.get("failures", []):
            self._untrack(sid, failure.get("alias", ""))

    def _on_device(self, event: dict[str, Any]) -> Any:
        # No task or scene scan for unrelated events.
        alias = event["alias"]
        if alias in self._pending and event["state"].get("available"):
            return self._recover([alias])

    def _on_connection(self, event: dict[str, Any]) -> Any:
        if event.get("ha_connected") and self._pending:
            return self._recover(list(self._pending))

    async def _recover(self, aliases: list[str]) -> None:
        for alias in aliases:
            for sid in list(self._pending.get(alias, ())):
                last = self._last_runs.get(sid)
                if not last:
                    continue
                try:
                    await self.review(sid, last["id"], alias, automatic=True)
                except (NotFound, Conflict):
                    pass  # another phone or a new run won the race

    async def review(self, sid: str, run_id: int, alias: str, *, automatic: bool = False) -> None:
        """Resolve a single failed device without rewriting the execution log or replaying actions."""
        async with self._lock:
            scene = next((s for s in self.scenes if s.id == sid), None)
            if not scene:
                raise NotFound(sid)
            last = self._last_runs.get(sid)
            if (not last or last["id"] != run_id or last["ok"]
                    or last["definition"] != fingerprint([a.model_dump() for a in scene.actions])):
                raise Conflict("场景结果已更新，请重新查看")
            failed = {f.get("alias") or "" for f in last["failures"]} or {""}
            if alias not in failed:
                raise Conflict("没有对应的未完成项")
            if alias in last.get("reviewed", []):
                return
            if automatic:
                cfg = self.mapper.get(alias)
                state = self.store.device_state(alias) or {}
                if not cfg or not self.store.is_connected(cfg.entity) or not state.get("available"):
                    return
                actions = [a for a in scene.actions if a.device == alias]
                if len(actions) != 1:
                    return
                action = actions[0]
                expected = expected_state(action.action, action.params)
                # Relative actions and parameters we cannot verify still need a person.
                if (not expected or set(action.params) - VERIFIABLE_PARAMS
                        or any(v is None for v in expected.values())
                        or not matches_expected(action.action, expected, state)):
                    return
            reviewed = [*last.get("reviewed", []), alias]
            await self.db.set_meta("scene_review:" + sid, json.dumps({"id": run_id, "aliases": reviewed}))
            if self._last_runs.get(sid) is not last:
                raise Conflict("场景已有新的执行结果")
            last["reviewed"] = reviewed
            self._untrack(sid, alias)
        self.bus.publish("scenes", {"scenes": self.list()})

    def _on_activity(self, payload: dict[str, Any]) -> Any:
        item = payload["item"]
        if item.get("kind") in ("scene", "scene_auto"):
            self._remember_run(item)
            if item["kind"] == "scene":  # auto-run already broadcasts the updated auto_status
                self.bus.publish("scenes", {"scenes": self.list()})
            if not item.get("ok"):
                aliases = [f["alias"] for f in (item.get("params") or {}).get("failures", []) if f.get("alias")]
                if aliases:
                    return self._recover(aliases)

    def _view(self, sc: SceneConfig) -> dict[str, Any]:
        data = sc.model_dump()
        data["version"] = scene_version(sc)
        last = self._last_runs.get(sc.id)
        if last and last["definition"] == fingerprint(data["actions"]):
            data["last_run"] = {k: v for k, v in last.items() if k != "definition"}
        return data

    def list(self) -> list[dict[str, Any]]:
        return [self._view(sc) for sc in self.scenes]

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
            self._check_vacancy(scene)
            await self.db.save_scene(scene.model_dump(exclude={"auto_status"}))
            self._set([*self.scenes, scene])
            self._bump(sid)
            await self._sync_auto(sid)
        await self._changed(user, "create", scene)
        return self._view(scene)

    def fingerprint(self, scene_id: str) -> str | None:
        sc = next((s for s in self.scenes if s.id == scene_id), None)
        return None if sc is None else scene_version(sc)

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
            if auto and old.auto and old.auto.vacancy_room is not None:
                # Older editors can change the wait without knowing this field. Clearing auto
                # explicitly is the way to turn the template back into a manual scene.
                auto = auto.model_copy(update={"vacancy_room": old.auto.vacancy_room})
            scene = SceneConfig(
                id=scene_id, name=name, icon=body.icon, actions=actions, order=order, auto=auto,
                auto_status=old.auto_status if auto is not None else None,
            )
            changed = (auto.model_dump() if auto else None) != (old.auto.model_dump() if old.auto else None)
            # An offline sensor must not block renaming the scene or turning its auto-run off.
            self._check_vacancy(scene, live=bool(auto and auto.enabled) and (changed or scene.actions != old.actions))
            if auto and auto.vacancy_room is not None and scene.actions != old.actions:
                changed = True  # never apply a pending timer to newly selected lights
            await self._replace(scene, changed)
        await self._changed(user, "update", scene)
        return self._view(scene)

    async def _replace(self, scene: SceneConfig, auto_changed: bool) -> None:
        await self.db.save_scene(scene.model_dump(exclude={"auto_status"}))
        self._set([scene if s.id == scene.id else s for s in self.scenes])
        if auto_changed:  # unchanged auto keeps the running rule (pending hold, cooldown)
            self._bump(scene.id)
            await self._sync_auto(scene.id)

    async def set_auto_enabled(self, scene_id: str, enabled: bool, user: str) -> dict[str, Any]:
        async with self._lock:
            old = next((s for s in self.scenes if s.id == scene_id), None)
            if old is None:
                raise NotFound(scene_id)
            if old.auto is None:
                raise Conflict("场景已移除自动触发条件，请刷新后重试")
            if old.auto.enabled == enabled:
                return self._view(old)
            scene = old.model_copy(update={"auto": old.auto.model_copy(update={"enabled": enabled})})
            if enabled:
                self._check(SceneBody.model_validate(scene.model_dump()))
                self._check_vacancy(scene)
            await self._replace(scene, True)
        await self._changed(user, "update", scene)
        return self._view(scene)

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
            self._forget_run(scene_id)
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
                params={"scene": scene.id, "name": scene.name} if scene else None,
                message=f"scene '{scene.name}' {op}d" if scene else "scenes reordered",
            )
            if item is not None:
                self.bus.publish("activity", {"item": item})
        except Exception:  # noqa: BLE001
            log.exception("could not write activity log")
