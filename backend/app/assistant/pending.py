"""Actions the assistant proposed that wait for the user's confirmation (in memory + SQLite, 10 min TTL).

State machine (every step is an atomic SQLite UPDATE, so a pending action is executed at most once):
``pending -> executing -> confirmed | failed`` or ``pending -> rejected | expired``. ``executing`` rows found after a
restart become ``interrupted`` and are never replayed. Edits of scenes / schedules are bound to a fingerprint of the
target taken at proposal time and rejected with 409 ``assistant_stale`` when the target changed since.
"""

from __future__ import annotations

import asyncio
import json
import logging
import secrets
import time
from datetime import datetime, timezone
from typing import Any

from pydantic import ValidationError

from app.assistant.errors import AssistantError
from app.assistant.store import AssistantStore
from app.core.db import log_activity_bounded
from app.core.scene_auto import AutoConfig
from app.core.scenes import Conflict, InvalidInput, NotFound, SceneBody
from app.core.schedules import ScheduleBody

log = logging.getLogger(__name__)
TTL_S = 600


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


class PendingService:
    def __init__(self, svc: Any, store: AssistantStore) -> None:
        self.svc, self.store = svc, store
        self._items: dict[str, dict[str, Any]] = {}
        self._lock = asyncio.Lock()  # claim / reject / expire resolve under this one lock

    async def load(self) -> None:
        self._items = {p["id"]: p for p in await self.store.load_pending()}

    def view(self, p: dict[str, Any]) -> dict[str, Any]:
        return {"id": p["id"], "kind": p["kind"], "summary": p["summary"], "status": p["status"],
                "created_at": _iso(p["created_at"]), "expires_at": _iso(p["expires_at"])}

    def _publish(self, event: str, p: dict[str, Any]) -> None:
        self.svc.bus.publish("assistant_pending", {"event": event, "pending": self.view(p)})

    def _base(self, kind: str, payload: dict[str, Any]) -> str | None:
        s = self.svc
        if kind in ("scene_update", "run_scene") or (kind == "delete" and payload.get("kind") == "scene"):
            return s.scene_service.fingerprint(payload["id"])
        if kind == "schedule_update" or (kind == "delete" and payload.get("kind") == "schedule"):
            return s.schedules.fingerprint(payload["id"])
        return None

    def describe(self, kind: str, payload: dict[str, Any]) -> str:
        """Human readable Chinese summary of the effective change (built here, not by the model)."""
        s = self.svc

        def dev(alias: str) -> str:
            st = s.store.device_state(alias)
            return f"「{st['name']}」" if st else f"「{alias}」"

        def scene_name(sid: str) -> str:
            sc = next((x for x in s.scenes if x.id == sid), None)
            return f"「{sc.name}」" if sc else f"「{sid}」"

        def then(t: dict[str, Any]) -> str:
            if t.get("scene"):
                return f"运行场景{scene_name(t['scene'])}"
            return f"{dev(t.get('device') or '')} {t.get('action')}{_params(t.get('params'))}"

        def acts(items: list[Any]) -> str:
            rows = [a if isinstance(a, dict) else a.model_dump() for a in items]
            return "；".join(f"{dev(a['device'])} {a['action']}{_params(a.get('params'))}" for a in rows) or "无"

        def auto_text(auto: Any) -> str:
            if not auto:
                return "无"
            a = auto if isinstance(auto, dict) else auto.model_dump()
            trig = "；".join(
                f"{dev(t['device'])} 触发时（{t['event_type']}）" if t.get("kind") == "event" and t.get("event_type")
                else f"{dev(t['device'])} 触发时（任意）" if t.get("kind") == "event"
                else f"{dev(t['device'])} {t.get('kind')} {t.get('to', t.get('value', ''))}"
                for t in a.get("triggers") or []
            )
            return f"{'启用' if a.get('enabled', True) else '停用'}（{trig}{'，含附加条件' if (a.get('conditions') or {}).get('devices') or (a.get('conditions') or {}).get('between') or (a.get('conditions') or {}).get('days') else ''}）"

        def sched_text(d: dict[str, Any]) -> str:
            days = "、".join("一二三四五六日"[x - 1] for x in d["days"])
            until = f"，{d['until']['at']} {then(d['until']['then'])}" if d.get("until") else ""
            return f"每周{days} {d['at']} {then(d['then'])}{until}"

        if kind == "control":
            return f"控制{dev(payload['alias'])}：{payload['action']}{_params(payload.get('params'))}"
        if kind == "run_scene":
            sc = next((x for x in s.scenes if x.id == payload["id"]), None)
            return f"运行场景{scene_name(payload['id'])}（含需确认的动作）：{acts(sc.actions) if sc else '无'}"
        if kind == "scene_create":
            auto = f"；自动触发：{auto_text(payload['auto'])}" if payload.get("auto") else ""
            return f"新建场景「{payload.get('name')}」：{acts(payload.get('actions') or [])}{auto}"
        if kind == "scene_update":
            old = next((x for x in s.scenes if x.id == payload["id"]), None)
            parts = [f"修改场景{scene_name(payload['id'])}"]
            if old is not None and payload.get("name") != old.name:
                parts.append(f"改名「{old.name}」→「{payload.get('name')}」")
            before, after = (acts(old.actions) if old else "无"), acts(payload.get("actions") or [])
            parts.append(f"动作：{before} → {after}" if before != after else f"动作不变：{after}")
            if "auto" not in payload:
                parts.append("保留现有自动触发")
            elif payload["auto"] is None:
                parts.append(f"清除自动触发（原：{auto_text(old.auto) if old else '无'}）")
            else:
                new_auto = AutoConfig.model_validate(payload["auto"])
                if old is not None and old.auto is not None and old.auto.model_dump() == new_auto.model_dump():
                    parts.append("自动触发不变")
                else:
                    parts.append(f"自动触发：{auto_text(old.auto) if old else '无'} → {auto_text(new_auto)}")
            used = s.schedules.referencing_scene(payload["id"])
            if used:
                names = {x["id"]: x["name"] for x in s.schedules.list()}
                parts.append("被定时引用：" + "、".join(f"「{names.get(u, u)}」" for u in used))
            return "\n".join(parts)
        if kind in ("schedule_create", "schedule_update"):
            if kind == "schedule_create":
                return f"新建定时「{payload['name']}」：{sched_text(payload)}"
            old = next((x for x in s.schedules.list() if x["id"] == payload["id"]), None)
            now = f"「{payload['name']}」：{sched_text(payload)}"
            return f"修改定时「{old['name']}」：{sched_text(old)} → {now}" if old else f"修改定时{now}"
        if kind == "delete":
            if payload["kind"] == "scene":
                return f"删除场景{scene_name(payload['id'])}"
            sch = next((x for x in s.schedules.list() if x["id"] == payload["id"]), None)
            return f"删除定时「{sch['name'] if sch else payload['id']}」"
        return kind

    async def create(
        self, user: str, kind: str, payload: dict[str, Any], conversation_id: str | None, label: str | None = None
    ) -> dict[str, Any]:
        now = time.time()
        summary = self.describe(kind, payload)
        base = self._base(kind, payload)
        if base is not None:
            payload = {**payload, "_base": base}
        p = {"id": secrets.token_hex(6), "user": user, "kind": kind, "payload": payload, "created_at": now,
             "expires_at": now + TTL_S, "status": "pending", "conversation_id": conversation_id, "summary": summary,
             "origin": f"ai:{label or user}"}  # server-owned: the proposer's origin, never changed by who confirms
        self._items[p["id"]] = p
        await self.store.save_pending(p)
        await self._log(label or user, f"AI 提议待确认：{p['summary']}", action="propose")
        self._publish("created", p)
        return self.view(p)

    async def list_pending(self) -> list[dict[str, Any]]:
        await self.expire_old()
        return [self.view(p) for p in self._items.values() if p["status"] == "pending"]

    async def expire_old(self) -> None:
        async with self._lock:
            now = time.time()
            for p in [p for p in self._items.values() if p["expires_at"] <= now]:
                if await self.store.transition_pending(p["id"], "expired", expired=True):
                    p["status"] = "expired"
                self._items.pop(p["id"], None)
                if p["status"] == "expired":
                    self._publish("expired", p)

    def _get(self, pid: str) -> dict[str, Any]:
        p = self._items.get(pid)
        if p is None:
            raise AssistantError("assistant_pending_not_found", f"no pending action '{pid}' (resolved or expired)", 404)
        return p

    async def reject(self, pid: str, user: str, label: str | None = None) -> dict[str, Any]:
        async with self._lock:
            p = self._get(pid)
            if not await self.store.transition_pending(pid, "rejected"):
                self._items.pop(pid, None)
                raise AssistantError("assistant_pending_not_found", f"no pending action '{pid}' (resolved or expired)", 404)
            p["status"] = "rejected"
            self._items.pop(pid, None)
            self._publish("rejected", p)
        await self._log(label or user, f"已拒绝：{p['summary']}" + self._asked_by(p, label or user), action="reject")
        return self.view(p)

    async def confirm(self, pid: str, user: str, label: str | None = None) -> dict[str, Any]:
        async with self._lock:
            p = self._get(pid)
            if not await self.store.transition_pending(pid, "executing", expired=False):  # the atomic claim
                self._items.pop(pid, None)
                if await self.store.transition_pending(pid, "expired", expired=True):
                    p["status"] = "expired"
                    self._publish("expired", p)
                    raise AssistantError("assistant_pending_expired", "this action expired; ask the assistant again", 410)
                raise AssistantError("assistant_pending_not_found", f"no pending action '{pid}' (resolved or expired)", 404)
            del self._items[pid]  # claimed: a second confirm gets 404 even while this one runs
            p["status"] = "executing"
        try:
            result = await self._execute(p["kind"], dict(p["payload"]), label or user, p.get("origin") or f"ai:{p['user']}")
        except (InvalidInput, Conflict, NotFound, ValidationError, AssistantError) as exc:
            await self._finish(p, "failed")
            if isinstance(exc, AssistantError):
                raise
            msg = str(exc) if isinstance(exc, ValidationError) else getattr(exc, "detail", None) or str(exc.args[0] if exc.args else exc)
            stale = isinstance(exc, Conflict) and str(msg).startswith("stale")
            raise AssistantError("assistant_stale" if stale else "assistant_invalid", str(msg),
                                 409 if isinstance(exc, Conflict) else 422) from exc
        except BaseException:
            await self._finish(p, "failed")
            raise
        await self._finish(p, "confirmed")
        await self._log(label or user, f"已确认并执行：{p['summary']}" + self._asked_by(p, label or user), action="confirm")
        return {"ok": True, "pending": self.view(p), "result": result}

    async def _finish(self, p: dict[str, Any], status: str) -> None:
        p["status"] = status
        try:
            await asyncio.shield(self.store.save_pending(p))
        except Exception:  # noqa: BLE001
            log.exception("could not save pending status")
        self._publish(status, p)

    async def _execute(self, kind: str, payload: dict[str, Any], user: str, origin: str) -> Any:
        s = self.svc
        base = payload.pop("_base", None)
        if kind == "control":
            res = await s.actions.execute_guarded(payload["alias"], payload["action"], payload.get("params") or {}, source=origin)
            if not res.ok:
                raise AssistantError("assistant_action_failed", res.message or res.error or "failed", res.http_status)
            return res.to_dict()
        if kind == "run_scene":
            async with s.scene_service._lock:  # snapshot under the edit lock: no edit slips in between check and run
                if s.scene_service.fingerprint(payload["id"]) != base:
                    raise Conflict("stale: the scene changed after it was proposed")
                scene = next(sc for sc in s.scenes if sc.id == payload["id"])
            results = await s.actions.run_scene(scene, source=origin, origin=origin)
            bad = [r for r in results if not r.ok]
            return {"ok": not bad, "failed": [{"alias": r.alias, "error": r.message or r.error} for r in bad]}
        if kind == "scene_create":
            return await s.scene_service.create(SceneBody.model_validate(payload), user)
        if kind == "scene_update":
            body = {k: v for k, v in payload.items() if k != "id"}
            return await s.scene_service.update(payload["id"], SceneBody.model_validate(body), user, expect=base)
        if kind == "schedule_create":
            return await s.schedules.create(ScheduleBody.model_validate(payload))
        if kind == "schedule_update":
            body = {k: v for k, v in payload.items() if k != "id"}
            return await s.schedules.update(payload["id"], ScheduleBody.model_validate(body), expect=base)
        if kind == "delete":
            if payload["kind"] == "scene":
                await s.scene_service.delete(payload["id"], user, expect=base)
            else:
                await s.schedules.delete(payload["id"], expect=base)
            return {"deleted": payload["id"]}
        raise AssistantError("assistant_invalid", f"unknown pending kind '{kind}'", 500)

    @staticmethod
    def _asked_by(p: dict[str, Any], confirmer: str) -> str:
        """The confirmer is the activity source; name the proposer's origin when it differs."""
        origin = p.get("origin") or f"ai:{p['user']}"
        return "" if origin == f"ai:{confirmer}" else f"（提议来源 {origin}）"

    async def _log(self, user: str, message: str, *, action: str) -> None:
        try:
            item = await log_activity_bounded(self.svc.db, kind="assistant", source=f"ai:{user}", action=action, message=message)
            if item is not None:
                self.svc.bus.publish("activity", {"item": item})
        except Exception:  # noqa: BLE001
            log.exception("could not write activity log")


def _params(params: Any) -> str:
    return f" {json.dumps(params, ensure_ascii=False)}" if params else ""
