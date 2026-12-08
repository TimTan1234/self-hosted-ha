"""Device discovery API (admin only). Disabled via DISCOVERY_ENABLED=false -> 503 ``discovery_disabled``."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from app.api.auth import Principal, require_admin
from app.api.routes import _edit_errors, svc
from app.core.discovery import DiscoveryError
from app.core.scenes import Conflict, InvalidInput, NotFound


def _service(request: Request) -> Any:
    s = svc(request)
    if not s.discovery.enabled:
        raise DiscoveryError("discovery_disabled", "device discovery is disabled (DISCOVERY_ENABLED=false)")
    return s.discovery


router = APIRouter(prefix="/api/discovery", dependencies=[Depends(require_admin)])
devices_router = APIRouter(prefix="/api/devices", dependencies=[Depends(require_admin)])


class AddBody(BaseModel):
    alias: str | None = None
    name: str | None = None
    room: str | None = None  # omitted: the suggested room; null: no room
    type: str | None = None


@router.get("")
async def discovery(request: Request) -> dict[str, Any]:
    return _service(request).body()


@router.post("/refresh")
async def refresh(request: Request) -> dict[str, Any]:
    d = _service(request)
    await d.scan()
    return d.body()


@router.post("/{entity_id}/add", status_code=201)
async def add(
    entity_id: str, body: AddBody, request: Request, principal: Principal = Depends(require_admin)
) -> dict[str, Any]:
    d = _service(request)
    try:
        return await d.add(entity_id, body.model_dump(exclude_unset=True), principal.name)
    except (InvalidInput, Conflict, NotFound) as exc:
        raise _edit_errors(exc) from exc


@router.post("/{entity_id}/ignore")
async def ignore(entity_id: str, request: Request) -> dict[str, Any]:
    d = _service(request)
    try:
        await d.set_ignored(entity_id, True)
    except NotFound as exc:
        raise _edit_errors(exc) from exc
    return d.body()


@router.delete("/{entity_id}/ignore")
async def unignore(entity_id: str, request: Request) -> dict[str, Any]:
    d = _service(request)
    try:
        await d.set_ignored(entity_id, False)
    except NotFound as exc:
        raise _edit_errors(exc) from exc
    return d.body()


@devices_router.post("/{alias}/main")
async def set_main_device(alias: str, request: Request) -> dict[str, Any]:
    """Choose the main device of a group of hub devices on one physical HA device (409 ``not_grouped``)."""
    d = _service(request)
    try:
        return await d.set_main(alias)
    except (Conflict, NotFound) as exc:
        raise _edit_errors(exc) from exc


@devices_router.delete("/{alias}", status_code=204)
async def remove_device(alias: str, request: Request, principal: Principal = Depends(require_admin)) -> Response:
    """Remove a device that was added through discovery (409 for devices.yaml devices or when still referenced)."""
    try:
        await svc(request).discovery.remove(alias, principal.name)
    except (Conflict, NotFound) as exc:
        raise _edit_errors(exc) from exc
    return Response(status_code=204)
