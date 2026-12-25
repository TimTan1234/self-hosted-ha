"""REST API (PLAN.md 7.1). Everything under ``/api`` requires a bearer token; ``/health`` does not."""

from __future__ import annotations

import asyncio
import math
import time
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Path, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StrictBool, StrictInt

from app.api.auth import (
    Principal, bearer_token, extract_token, issue_device_token, person_name, require_admin, require_auth, token_digest,
)
from app.core.actions import ActionResult
from app.core.backup_status import read_backup_status
from app.core.control_review import power_conflicts
from app.core.db import log_activity_bounded
from app.core.revisions import RunScope
from app.core.scenes import Conflict, InvalidInput, NotFound, SceneBody
from app.core.schedules import ScheduleBody
from app.core.ha_client import HAError
from app.core.mapper import DISPLAY_AS
from app.services import Services

public_router = APIRouter()
router = APIRouter(prefix="/api", dependencies=[Depends(require_auth)])
token_router = APIRouter(prefix="/api/tokens", dependencies=[Depends(require_admin)])


def svc(request: Request) -> Services:
    return request.app.state.services


class DeviceTokenCreate(BaseModel):
    name: str
    person: str | None = None


class DeviceTokenPatch(BaseModel):
    person: str | None


@token_router.get("")
async def list_device_tokens(request: Request) -> list[dict[str, Any]]:
    return await svc(request).db.list_device_tokens()


@token_router.post("", status_code=201)
async def create_device_token(
    request: Request, response: Response, body: DeviceTokenCreate
) -> dict[str, Any]:
    try:
        issued = await issue_device_token(svc(request).db, body.name, body.person)
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from exc
    response.headers["Cache-Control"] = "no-store"
    return issued


@token_router.patch("/{token_id}")
async def patch_device_token(
    request: Request, body: DeviceTokenPatch, token_id: int = Path(ge=1, le=2**63 - 1)
) -> dict[str, Any]:
    try:
        person = None if body.person is None else person_name(body.person)
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from exc
    row = await svc(request).db.set_device_token_person(token_id, person)
    if row is None:
        raise HTTPException(404, detail="device token not found")
    return row


@token_router.delete("/{token_id}", status_code=204)
async def revoke_device_token(request: Request, token_id: int = Path(ge=1, le=2**63 - 1)) -> Response:
    if not await svc(request).auth.revoke(token_id):
        raise HTTPException(404, detail="device token not found")
    return Response(status_code=204)


def _action_response(result: ActionResult) -> JSONResponse:
    return JSONResponse(result.to_dict(), status_code=result.http_status)


# ---------------------------------------------------------------------------- health
def health_payload(s: Services) -> dict[str, Any]:
    last_event = s.store.last_event_at
    client = s.client
    connected = bool(s.store.ha_connected)
    return {
        # HTTP stays 200 either way: the docker healthcheck is about backend liveness only
        "status": "ok" if connected else "degraded",
        "ha_connected": connected,
        "ha_auth_failed": bool(getattr(client, "auth_failed", False)),
        "ha_version": getattr(client, "ha_version", None),
        "last_ha_event": (
            datetime.fromtimestamp(last_event, tz=timezone.utc).isoformat() if last_event else None
        ),
        "ha_reconnects": getattr(client, "connect_count", 0),
        "ha_disconnects": getattr(client, "disconnect_count", 0),
        # Health is public. Driver errors can contain addresses or upstream paths.
        "ha_last_error": ("HA auth failed" if getattr(client, "auth_failed", False)
                          else "HA connection interrupted" if getattr(client, "last_error", None) else None),
        "calls_total": getattr(client, "calls_total", 0),
        "calls_failed": getattr(client, "calls_failed", 0),
        "devices": len(s.mapper.aliases),
        "uptime_s": round(time.time() - s.started_at, 1),
    }


@public_router.get("/health")
@public_router.get("/api/health")
async def health(request: Request) -> dict[str, Any]:
    return health_payload(svc(request))


# ---------------------------------------------------------------------------- rooms / devices
@router.get("/me")
async def me(request: Request, principal: Principal = Depends(require_auth)) -> dict[str, Any]:
    admin = svc(request).auth.verify_admin(bearer_token(request)) is not None
    return {"name": principal.name, "person": principal.person, "admin": admin}


@router.get("/rooms")
async def list_rooms(request: Request) -> list[dict[str, Any]]:
    return svc(request).mapper.rooms_list()


@router.get("/devices")
async def list_devices(request: Request) -> dict[str, dict[str, Any]]:
    """``{alias: device}`` (same shape as ``devices`` in the WS snapshot)."""
    return svc(request).store.device_states()


@router.get("/devices/{alias}")
async def get_device(alias: str, request: Request) -> dict[str, Any]:
    state = svc(request).store.device_state(alias)
    if state is None:
        raise HTTPException(404, f"unknown device '{alias}'")
    return state


class RenameBody(BaseModel):
    name: str | None


@router.put("/devices/{alias}/name")
async def rename_device(
    alias: str, body: RenameBody, request: Request, principal: Principal = Depends(require_auth)
) -> dict[str, Any]:
    s = svc(request)
    if s.mapper.get(alias) is None:
        raise HTTPException(404, f"unknown device '{alias}'")
    name = body.name.strip() if body.name is not None else None
    if name is not None and not 1 <= len(name) <= 64:
        raise HTTPException(422, "name must be 1-64 characters")
    async with s.discovery.lock:  # a concurrent DELETE /api/devices/{alias} must not leave an override behind
        if s.mapper.get(alias) is None:
            raise HTTPException(404, f"unknown device '{alias}'")
        await s.db.set_device_name(alias, name)
        s.mapper.set_name_override(alias, name)
        state = s.store.refresh_alias(alias)
    item = await log_activity_bounded(
        s.db,
        kind="rename",
        source=f"user:{principal.name}",
        alias=alias,
        action="rename",
        params={"name": name},
        message=f"renamed to '{state['name']}'" if name else f"name reset to '{state['name']}'",
    )
    if item is not None:
        s.bus.publish("activity", {"item": item})
    return state


class RoomBody(BaseModel):
    room: str | None


@router.put("/devices/{alias}/room")
async def move_device_room(
    alias: str, body: RoomBody, request: Request, principal: Principal = Depends(require_auth)
) -> dict[str, Any]:
    """Move a device to another room (alias unchanged); ``{"room": null}`` restores the devices.yaml room."""
    s = svc(request)
    async with s.discovery.lock:
        if s.mapper.get(alias) is None:
            raise HTTPException(404, f"unknown device '{alias}'")
        if body.room is not None and not s.mapper.has_room(body.room):
            raise HTTPException(422, f"unknown room '{body.room}'")
        await s.db.set_device_room(alias, body.room)
        s.mapper.set_room_override(alias, body.room)
        state = s.store.refresh_alias(alias)
    item = await log_activity_bounded(
        s.db,
        kind="move_room",
        source=f"user:{principal.name}",
        alias=alias,
        action="move_room",
        params={"room": state["room"]},
        message=f"moved to room '{state['room']}'" if state["room"] else "moved out of any room",
    )
    if item is not None:
        s.bus.publish("activity", {"item": item})
    return state


class DisplayBody(BaseModel):
    display_as: str | None


@router.put("/devices/{alias}/display")
async def set_device_display(
    alias: str, body: DisplayBody, request: Request, principal: Principal = Depends(require_auth)
) -> dict[str, Any]:
    """Choose how a device is displayed (display only); ``{"display_as": null}`` restores the default."""
    s = svc(request)
    async with s.discovery.lock:
        if s.mapper.get(alias) is None:
            raise HTTPException(404, f"unknown device '{alias}'")
        if body.display_as is not None and body.display_as not in DISPLAY_AS:
            raise HTTPException(422, f"display_as must be one of: {', '.join(DISPLAY_AS)} (or null)")
        await s.db.set_device_display(alias, body.display_as)
        s.mapper.set_display_override(alias, body.display_as)
        state = s.store.refresh_alias(alias)
    item = await log_activity_bounded(
        s.db,
        kind="display",
        source=f"user:{principal.name}",
        alias=alias,
        action="display",
        params={"display_as": body.display_as},
        message=f"displayed as '{state['display_as']}'" if state["display_as"] else "display reset to type default",
    )
    if item is not None:
        s.bus.publish("activity", {"item": item})
    return state


class FavoriteBody(BaseModel):
    favorite: bool | None


class FavoriteOrderBody(BaseModel):
    aliases: list[str]


class SharedFavoritesBody(FavoriteOrderBody):
    previous: list[str]


@router.put("/devices/favorites")
async def save_shared_favorites(body: SharedFavoritesBody, request: Request) -> list[dict[str, Any]]:
    """Replace the visible grid in one write, only if it still matches the editor's snapshot."""
    s = svc(request)
    async with s.discovery.lock:
        devices = s.store.device_states()
        visible = {a: d for a, d in devices.items() if d.get("parent") not in devices}
        current = sorted(
            (a for a, d in visible.items() if d["favorite"]),
            key=lambda a: visible[a]["favorite_order"] if visible[a]["favorite_order"] is not None else float("inf"),
        )
        chosen = set(body.aliases)
        if current != body.previous or len(chosen) != len(body.aliases) or not chosen.issubset(visible):
            raise HTTPException(409, "家庭常用设备已变化，请关闭后重新编辑")
        removed = [a for a in current if a not in chosen]
        return await _save_favorites(s, body.aliases, removed)


async def _save_favorites(s: Services, aliases: list[str], removed: list[str]) -> list[dict[str, Any]]:
    prev_ordered = [a for a in s.mapper.aliases if s.mapper.favorite_order_of(a) is not None]
    await s.db.set_device_favorite_order(aliases, removed)
    for alias in removed:
        s.mapper.set_favorite_override(alias, False)
    for alias in aliases:
        s.mapper.set_favorite_override(alias, True)
    s.mapper.set_favorite_order({alias: idx for idx, alias in enumerate(aliases)})
    touched = dict.fromkeys([*prev_ordered, *removed, *aliases])
    return [s.store.refresh_alias(alias) for alias in touched]


@router.put("/devices/favorites/order")
async def reorder_favorite_devices(
    body: FavoriteOrderBody, request: Request, principal: Principal = Depends(require_auth)
) -> list[dict[str, Any]]:
    """Save the display order of home favorite devices and broadcast updated states."""
    s = svc(request)
    async with s.discovery.lock:
        seen: set[str] = set()
        valid: list[str] = []
        for alias in body.aliases:
            if alias in seen or s.mapper.get(alias) is None:
                continue
            seen.add(alias)
            valid.append(alias)
        return await _save_favorites(s, valid, [])


@router.put("/devices/{alias}/favorite")
async def set_device_favorite(
    alias: str, body: FavoriteBody, request: Request, principal: Principal = Depends(require_auth)
) -> dict[str, Any]:
    """Pin or unpin a device on the home favorites grid; ``{"favorite": null}`` restores the default."""
    s = svc(request)
    async with s.discovery.lock:
        if s.mapper.get(alias) is None:
            raise HTTPException(404, f"unknown device '{alias}'")
        await s.db.set_device_favorite(alias, body.favorite)
        s.mapper.set_favorite_override(alias, body.favorite)
        state = s.store.refresh_alias(alias)
    return state


class FilterReminderBody(BaseModel):
    threshold: StrictInt | None = Field(ge=0, le=100)
    previous: StrictInt | None = Field(ge=0, le=100)


@router.put("/devices/{alias}/filter-reminder")
async def set_filter_reminder(alias: str, body: FilterReminderBody, request: Request) -> dict[str, Any]:
    """A shared in-app reminder. Null disables it, including when the sensor is offline."""
    s = svc(request)
    async with s.discovery.lock:
        cfg = s.mapper.get(alias)
        if cfg is None:
            raise HTTPException(404, "找不到这台设备，请重新选择")
        state = s.store.device_state(alias) or {}
        if cfg.type != "sensor" or "filter_threshold" not in state:
            raise HTTPException(422, "请选择滤芯剩余量传感器")
        if state["filter_threshold"] != body.previous:
            raise HTTPException(409, "家人已修改滤芯提醒，请重新核对")
        if body.threshold is not None and (
            not s.store.is_connected(cfg.entity) or state.get("filter_level") is None
        ):
            raise HTTPException(422, "暂时无法读取滤芯剩余百分比，请稍后再试")
        await s.db.set_filter_reminder(alias, cfg.entity, body.threshold)
        s.mapper.set_filter_reminder(alias, cfg.entity, body.threshold)
        return s.store.refresh_alias(alias)


@router.get("/diagnostics")
async def diagnostics(request: Request, response: Response) -> dict[str, Any]:
    """Read current local observations only. No scan, device call or backup is triggered."""
    s = svc(request)
    response.headers["Cache-Control"] = "no-store"
    conflicts = power_conflicts(s)
    payload: dict[str, Any] = {
        "synced": s.store.synced and s.store.ha_connected,
        "has_power_conflict": bool(conflicts),
    }
    if s.auth.verify_admin(bearer_token(request)) is not None:
        payload["power_conflicts"] = conflicts
        payload["backup"] = await asyncio.to_thread(read_backup_status, s.settings.db_path)
    return payload


@router.get("/power-conflicts", dependencies=[Depends(require_admin)])
async def review_power_conflicts(request: Request) -> list[str]:
    return power_conflicts(svc(request))


def _power_key(request: Request, principal: Principal) -> str:
    # Static API tokens may share a display name. Keep their confirmations separate
    # without changing the stable identities used by conversations and activity.
    token = extract_token(request)
    if token and principal.key.startswith("static:"):
        return "token:" + token_digest(token).hex()
    return principal.key


@router.post("/devices/{alias}/power-off-confirmation")
async def prepare_power_off(alias: str, request: Request, response: Response,
                            principal: Principal = Depends(require_auth)) -> dict[str, str]:
    response.headers["Cache-Control"] = "no-store"
    try:
        return {"ticket": svc(request).actions.prepare_power_off(alias, _power_key(request, principal))}
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from exc


@router.post("/devices/{alias}/actions/{action}")
async def run_action(
    alias: str,
    action: str,
    request: Request,
    params: dict[str, Any] | None = Body(default=None),
    principal: Principal = Depends(require_auth),
) -> JSONResponse:
    ticket = request.headers.get("x-power-confirmation")
    if ticket is not None:
        if action != "turn_off" or params:
            raise HTTPException(400, detail="断电确认只能用于无参数的关闭操作")
        return _action_response(await svc(request).actions.confirm_power_off(
            alias, _power_key(request, principal), ticket, source=f"user:{principal.name}"))
    result = await svc(request).actions.execute(alias, action, params or {}, source=f"user:{principal.name}")
    return _action_response(result)


# ---------------------------------------------------------------------------- history
def downsample(entries: list[dict[str, Any]], max_points: int = 240) -> list[dict[str, Any]]:
    """Bucket-average numeric history; non-numeric states are returned as-is (capped)."""
    points: list[tuple[float, Any]] = []
    for e in entries:
        t = e.get("lu") or e.get("lc") or e.get("last_updated") or e.get("last_changed")
        s = e.get("s", e.get("state"))
        if t is None:
            continue
        if isinstance(t, str):
            try:
                t = datetime.fromisoformat(t.replace("Z", "+00:00")).timestamp()
            except ValueError:
                continue
        points.append((float(t), s))
    numeric: list[tuple[float, float]] = []
    for t, s in points:
        if s is None or (isinstance(s, str) and s.strip().lower() in {"", "unavailable", "unknown", "none"}):
            continue
        try:
            val = float(s)
        except (TypeError, ValueError):
            numeric = []
            break
        if math.isfinite(val):
            numeric.append((t, val))
    if numeric:
        if len(numeric) <= max_points:
            return [{"t": t, "v": v} for t, v in numeric]
        size = len(numeric) / max_points
        out = []
        for i in range(max_points):
            chunk = numeric[int(i * size) : int((i + 1) * size)]
            if chunk:
                out.append({"t": chunk[0][0], "v": round(sum(v for _, v in chunk) / len(chunk), 3)})
        return out
    return [{"t": t, "s": s} for t, s in points[-max_points:]]


@router.get("/devices/{alias}/history")
async def device_history(alias: str, request: Request, hours: float = Query(24, gt=0, le=24 * 30)) -> dict[str, Any]:
    s = svc(request)
    cfg = s.mapper.get(alias)
    if cfg is None:
        raise HTTPException(404, f"unknown device '{alias}'")
    end = datetime.now(timezone.utc)
    start = end - timedelta(hours=hours)
    try:
        result = await s.client.send_command(
            {
                "type": "history/history_during_period",
                "start_time": start.isoformat(),
                "end_time": end.isoformat(),
                "entity_ids": [cfg.entity],
                "minimal_response": True,
                "no_attributes": True,
                "significant_changes_only": False,
            },
            timeout=15.0,
        )
    except HAError as exc:
        raise HTTPException(502, f"history unavailable: {exc}") from exc
    entries = (result or {}).get(cfg.entity, [])
    return {"alias": alias, "hours": hours, "points": downsample(entries)}


@router.get("/devices/{alias}/entities")
async def device_entities(alias: str, request: Request) -> dict[str, Any]:
    """Other HA entities of the same physical HA device (e.g. xiaomi_miot per-property entities)."""
    s = svc(request)
    cfg = s.mapper.get(alias)
    if cfg is None:
        raise HTTPException(404, f"unknown device '{alias}'")
    empty: dict[str, Any] = {"alias": alias, "device_id": None, "entities": []}
    if cfg.source != "ha":
        return empty
    try:
        registry = await s.client.send_command({"type": "config/entity_registry/list"}, timeout=15.0)
        states = await s.client.send_command({"type": "get_states"}, timeout=15.0)
    except HAError as exc:
        raise HTTPException(502, f"entities unavailable: {exc}") from exc
    def ok(x: Any) -> bool:
        return isinstance(x, dict) and isinstance(x.get("entity_id"), str) and "." in x["entity_id"]

    rows = [r for r in (registry or []) if ok(r)]
    by_state = {x["entity_id"]: x for x in (states or []) if ok(x)}
    own = next((r for r in rows if r["entity_id"] == cfg.entity), None)
    device_id = own.get("device_id") if own else None
    if not device_id:
        return empty
    out: list[dict[str, Any]] = []
    for r in rows:
        eid = r["entity_id"]
        st = by_state.get(eid)
        if r.get("device_id") != device_id or eid == cfg.entity or r.get("disabled_by") or r.get("hidden_by") or st is None:
            continue
        attrs = st.get("attributes") if isinstance(st.get("attributes"), dict) else {}
        aliases = s.mapper.aliases_for_entity(eid)
        out.append(
            {
                "entity_id": eid,
                "domain": eid.split(".", 1)[0],
                "name": str(r.get("name") or attrs.get("friendly_name") or r.get("original_name") or eid),
                "state": str(st.get("state")),
                "unit": attrs.get("unit_of_measurement"),
                "device_class": attrs.get("device_class") or r.get("device_class") or r.get("original_device_class"),
                "entity_category": r.get("entity_category"),
                "last_changed": st.get("last_changed"),
                "alias": aliases[0] if aliases else None,
            }
        )
    out.sort(key=lambda e: (e["entity_category"] is not None, e["name"], e["entity_id"]))
    return {"alias": alias, "device_id": device_id, "entities": out}


# ---------------------------------------------------------------------------- scenes
@router.get("/scenes")
async def list_scenes(request: Request) -> list[dict[str, Any]]:
    return svc(request).scene_service.list()


class ReorderBody(BaseModel):
    ids: list[str]


def _expected(request: Request) -> str | None:
    # Clients predating versioned edits omit If-Match.
    version = request.headers.get("if-match")
    return version.strip('"') if version is not None else None


def _edit_errors(exc: Exception) -> HTTPException:
    if isinstance(exc, InvalidInput):
        return HTTPException(422, detail=str(exc))
    if isinstance(exc, Conflict):
        if str(exc).startswith("stale:"):
            return HTTPException(412, detail={"code": "stale", "message": "家人已修改这项设置，请重新查看后再操作。"})
        return HTTPException(409, detail=exc.detail)
    return HTTPException(404, detail=f"not found: {exc.args[0]}")


@router.post("/scenes", status_code=201)
async def create_scene(body: SceneBody, request: Request, principal: Principal = Depends(require_auth)) -> dict[str, Any]:
    try:
        return await svc(request).scene_service.create(body, principal.name)
    except (InvalidInput, Conflict) as exc:
        raise _edit_errors(exc) from exc


# declared before /scenes/{scene_id}/... routes; the literal path never collides with an id + suffix
@router.post("/scenes/reorder")
async def reorder_scenes(body: ReorderBody, request: Request, principal: Principal = Depends(require_auth)) -> list[dict[str, Any]]:
    try:
        return await svc(request).scene_service.reorder(body.ids, principal.name)
    except InvalidInput as exc:
        raise _edit_errors(exc) from exc


@router.put("/scenes/{scene_id}")
async def update_scene(
    scene_id: str, body: SceneBody, request: Request, principal: Principal = Depends(require_auth)
) -> dict[str, Any]:
    try:
        return await svc(request).scene_service.update(scene_id, body, principal.name, expect=_expected(request))
    except (InvalidInput, Conflict, NotFound) as exc:
        raise _edit_errors(exc) from exc


class EnabledUpdate(BaseModel):
    enabled: StrictBool


@router.put("/scenes/{scene_id}/auto-enabled")
async def set_auto_enabled(
    scene_id: str, body: EnabledUpdate, request: Request, principal: Principal = Depends(require_auth)
) -> dict[str, Any]:
    try:
        return await svc(request).scene_service.set_auto_enabled(scene_id, body.enabled, principal.name)
    except (Conflict, InvalidInput, NotFound) as exc:
        raise _edit_errors(exc) from exc


@router.delete("/scenes/{scene_id}", status_code=204)
async def delete_scene(scene_id: str, request: Request, principal: Principal = Depends(require_auth)) -> Response:
    try:
        await svc(request).scene_service.delete(scene_id, principal.name, expect=_expected(request))
    except (Conflict, NotFound) as exc:
        raise _edit_errors(exc) from exc
    return Response(status_code=204)


@router.post("/scenes/{scene_id}/run")
async def run_scene(
    scene_id: str, request: Request, principal: Principal = Depends(require_auth), scope: RunScope | None = None
) -> JSONResponse:
    s = svc(request)
    # Capture a consistent definition without holding the edit lock across hardware I/O.
    async with s.discovery.lock:
        scene = next((sc for sc in s.scenes if sc.id == scene_id), None)
        if scene is None:
            raise HTTPException(404, f"unknown scene '{scene_id}'")
        expected = _expected(request)
        if expected is not None and expected != s.scene_service.fingerprint(scene_id):
            raise _edit_errors(Conflict("stale: scene"))
        if scope is not None and not scope.matches(s.mapper, {a.device for a in scene.actions}):
            raise HTTPException(412, detail={"code": "stale", "message": "设备位置已变化，请重新核对场景范围。"})
    results = await s.actions.run_scene(scene, source=f"user:{principal.name}")
    ok = all(r.ok for r in results)
    return JSONResponse({"ok": ok, "scene": scene_id, "results": [r.to_dict() for r in results]}, status_code=200 if ok else 502)


class SceneReview(BaseModel):
    run_id: StrictInt
    alias: str


@router.post("/scenes/{scene_id}/acknowledge", status_code=204)
async def acknowledge_scene(scene_id: str, body: SceneReview, request: Request) -> Response:
    try:
        await svc(request).scene_service.review(scene_id, body.run_id, body.alias)
    except (Conflict, NotFound) as exc:
        raise _edit_errors(exc) from exc
    return Response(status_code=204)


# ---------------------------------------------------------------------------- schedules
class CountdownBody(BaseModel):
    minutes: StrictInt
    expected: str | None
    extend: StrictBool = False


@router.get("/countdowns")
async def list_countdowns(request: Request) -> list[dict[str, Any]]:
    return svc(request).schedules.countdowns.list()


@router.put("/countdowns/{alias}")
async def set_countdown(
    alias: str, body: CountdownBody, request: Request, principal: Principal = Depends(require_auth)
) -> dict[str, Any]:
    try:
        return await svc(request).schedules.countdowns.set(alias, body.minutes, body.expected, body.extend, principal.name)
    except (Conflict, InvalidInput, NotFound) as exc:
        raise _edit_errors(exc) from exc


@router.delete("/countdowns/{alias}", status_code=204)
async def cancel_countdown(alias: str, request: Request, principal: Principal = Depends(require_auth)) -> Response:
    try:
        await svc(request).schedules.countdowns.remove(alias, _expected(request), principal.name)
    except (Conflict, NotFound) as exc:
        raise _edit_errors(exc) from exc
    return Response(status_code=204)


@router.get("/schedules")
async def list_schedules(request: Request) -> list[dict[str, Any]]:
    return svc(request).schedules.list()


@router.post("/schedules", status_code=201)
async def create_schedule(body: ScheduleBody, request: Request) -> dict[str, Any]:
    try:
        return await svc(request).schedules.create(body)
    except (InvalidInput, Conflict) as exc:
        raise _edit_errors(exc) from exc


@router.put("/schedules/{schedule_id}")
async def update_schedule(schedule_id: str, body: ScheduleBody, request: Request) -> dict[str, Any]:
    try:
        return await svc(request).schedules.update(schedule_id, body, expect=_expected(request))
    except (Conflict, InvalidInput, NotFound) as exc:
        raise _edit_errors(exc) from exc


@router.put("/schedules/{schedule_id}/enabled")
async def set_schedule_enabled(schedule_id: str, body: EnabledUpdate, request: Request) -> dict[str, Any]:
    try:
        return await svc(request).schedules.set_enabled(schedule_id, body.enabled)
    except (InvalidInput, NotFound) as exc:
        raise _edit_errors(exc) from exc


@router.delete("/schedules/{schedule_id}", status_code=204)
async def delete_schedule(schedule_id: str, request: Request) -> Response:
    try:
        await svc(request).schedules.delete(schedule_id, expect=_expected(request))
    except (Conflict, NotFound) as exc:
        raise _edit_errors(exc) from exc
    return Response(status_code=204)


class ScheduleSkip(BaseModel):
    due: str
    skip: StrictBool
    version: str


@router.put("/schedules/{schedule_id}/skip")
async def skip_schedule(schedule_id: str, body: ScheduleSkip, request: Request) -> dict[str, Any]:
    try:
        return await svc(request).schedules.skip_next(schedule_id, body.due, body.skip, body.version)
    except (Conflict, NotFound) as exc:
        raise _edit_errors(exc) from exc


class ScheduleAcknowledgement(BaseModel):
    phase: str
    due: str


@router.post("/schedules/{schedule_id}/acknowledge")
async def acknowledge_schedule(schedule_id: str, body: ScheduleAcknowledgement, request: Request) -> dict[str, Any]:
    try:
        return await svc(request).schedules.acknowledge(schedule_id, body.phase, body.due)
    except (Conflict, NotFound) as exc:
        raise _edit_errors(exc) from exc


@router.post("/schedules/{schedule_id}/run")
async def run_schedule(
    schedule_id: str, request: Request, principal: Principal = Depends(require_auth), scope: RunScope | None = None,
) -> JSONResponse:
    try:
        result = await svc(request).schedules.run_now(schedule_id, principal.name, _expected(request), scope)
    except Conflict as exc:
        raise _edit_errors(exc) from exc
    if result is None:
        raise HTTPException(404, f"unknown schedule '{schedule_id}'")
    return JSONResponse(result, status_code=200 if result["ok"] else 502)


# ---------------------------------------------------------------------------- activity
@router.get("/activity")
async def activity(request: Request, limit: int = Query(50, ge=1, le=1000), device: str | None = None) -> list[dict[str, Any]]:
    return await svc(request).db.recent_activity(limit, device=device)


# ---------------------------------------------------------------------------- camera
@router.get("/camera/{alias}")
async def camera(alias: str, request: Request) -> Response:
    s = svc(request)
    cfg = s.mapper.get(alias)
    if cfg is None or cfg.type != "camera":
        raise HTTPException(404, f"unknown camera '{alias}'")
    try:
        body, content_type = await s.client.fetch_camera(cfg.entity)
    except HAError as exc:
        raise HTTPException(502, f"camera unavailable: {exc}") from exc
    return Response(body, media_type=content_type, headers={"Cache-Control": "no-store"})


# ---------------------------------------------------------------------------- automations
def _engine(request: Request):
    engine = svc(request).automations
    if engine is None:
        raise HTTPException(503, "automations are disabled")
    return engine


@router.get("/automations")
async def list_automations(request: Request) -> list[dict[str, Any]]:
    engine = svc(request).automations
    return engine.list() if engine is not None else []


@router.post("/automations/{name}/enable")
async def enable_automation(name: str, request: Request) -> dict[str, Any]:
    engine = _engine(request)
    if name not in engine.runtimes or engine.runtimes[name].rule.hidden:
        raise HTTPException(404, f"unknown automation '{name}'")
    return await engine.set_enabled(name, True)


@router.post("/automations/{name}/disable")
async def disable_automation(name: str, request: Request) -> dict[str, Any]:
    engine = _engine(request)
    if name not in engine.runtimes or engine.runtimes[name].rule.hidden:
        raise HTTPException(404, f"unknown automation '{name}'")
    return await engine.set_enabled(name, False)


@router.post("/automations/{name}/run")
async def run_automation(name: str, request: Request) -> JSONResponse:
    engine = _engine(request)
    if name not in engine.runtimes or engine.runtimes[name].rule.hidden:
        raise HTTPException(404, f"unknown automation '{name}'")
    res = await engine.run_manual(name)
    return JSONResponse(
        {"ok": res.ok, "rule": res.rule, "trigger": res.trigger, "error": res.error, "duration_ms": res.duration_ms},
        status_code=200 if res.ok else 500,
    )
