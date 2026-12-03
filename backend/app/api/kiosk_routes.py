"""Kiosk layout and wallpaper endpoints. An ``<img>`` cannot send a Bearer header, so wallpaper objects carry a
signed ``url`` (HMAC over id + expiry); ``GET /api/wallpapers/{id}`` accepts that signature or normal auth."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.responses import FileResponse
from pydantic import ValidationError

from app.api.auth import Principal, bearer_token, require_auth, unauthorized
from app.core.kiosk import KioskBody, UploadError
from app.core.scenes import Conflict, InvalidInput, NotFound

router = APIRouter(prefix="/api", dependencies=[Depends(require_auth)])
public_router = APIRouter(prefix="/api")  # wallpaper GET: signed url or auth, decided in the handler


def _k(request: Request):
    return request.app.state.services.kiosk


def _raise(exc: Exception) -> HTTPException:
    if isinstance(exc, InvalidInput):
        return HTTPException(422, detail=str(exc))
    if isinstance(exc, Conflict):
        return HTTPException(409, detail=exc.detail)
    if isinstance(exc, UploadError):
        return HTTPException(exc.status, detail=str(exc))
    return HTTPException(404, detail=f"not found: {exc.args[0]}")


@router.get("/kiosk/{room}")
async def get_kiosk(room: str, request: Request) -> dict[str, Any]:
    try:
        return await _k(request).get(room)
    except NotFound as exc:
        raise _raise(exc) from exc


KIOSK_BODY_MAX = 64 * 1024


@router.put("/kiosk/{room}")
async def put_kiosk(room: str, request: Request, principal: Principal = Depends(require_auth)) -> dict[str, Any]:
    # No body parameter: FastAPI would read the body before running the auth dependency. We read it here,
    # after authentication, with a hard cap.
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > KIOSK_BODY_MAX:
        raise HTTPException(413, f"body larger than {KIOSK_BODY_MAX} bytes")
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > KIOSK_BODY_MAX:
            raise HTTPException(413, f"body larger than {KIOSK_BODY_MAX} bytes")
    try:
        body = KioskBody.model_validate_json(bytes(buf))
    except ValidationError as exc:
        raise HTTPException(422, detail=jsonable_encoder(exc.errors(include_url=False, include_context=False))) from exc
    try:
        return await _k(request).put(room, body, principal.name)
    except (NotFound, InvalidInput) as exc:
        raise _raise(exc) from exc


@router.delete("/kiosk/{room}")
async def reset_kiosk(room: str, request: Request, principal: Principal = Depends(require_auth)) -> dict[str, Any]:
    try:
        return await _k(request).reset(room, principal.name)
    except NotFound as exc:
        raise _raise(exc) from exc


@router.get("/wallpapers")
async def list_wallpapers(request: Request) -> list[dict[str, Any]]:
    return await _k(request).list_wallpapers()


@router.post("/wallpapers", status_code=201)
async def upload_wallpaper(
    request: Request, name: str | None = Query(None, max_length=200), principal: Principal = Depends(require_auth)
) -> dict[str, Any]:
    k = _k(request)
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > k.max_bytes:
        raise HTTPException(413, f"wallpaper larger than {k.max_bytes} bytes")
    try:
        return await k.upload(request.stream(), request.headers.get("content-type", ""), name, principal.name)
    except (UploadError, Conflict) as exc:
        raise _raise(exc) from exc


def _etag_matches(header: str | None, etag: str) -> bool:
    if not header:
        return False
    if header.strip() == "*":
        return True
    return any(part.strip().removeprefix("W/") == etag for part in header.split(","))


@public_router.get("/wallpapers/{wid}")
async def get_wallpaper(wid: str, request: Request, exp: str | None = None, sig: str | None = None) -> Response:
    """Auth: a valid unexpired signed url (``url`` of the wallpaper object) OR normal auth (Bearer header /
    Tailscale identity). ``?token=`` is never accepted here."""
    k = _k(request)
    if not k.valid_sig(wid, exp, sig):
        if bearer_token(request) is None and "token" in request.query_params:
            raise unauthorized()
        await require_auth(request)
    try:
        row, path = await k.wallpaper_file(wid)
    except NotFound as exc:
        raise _raise(exc) from exc
    etag = f'"{row["id"]}"'  # content never changes for an id
    headers = {
        "ETag": etag, "Cache-Control": "private, no-cache", "Vary": "Authorization",
        "X-Content-Type-Options": "nosniff",
    }
    if _etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=headers)
    if not path.is_file():
        raise HTTPException(404, f"not found: {wid}")
    return FileResponse(path, media_type=row["content_type"], headers=headers)


@router.get("/wallpapers/{wid}/info")
async def wallpaper_info(wid: str, request: Request) -> dict[str, Any]:
    try:
        return await _k(request).get_wallpaper(wid)
    except NotFound as exc:
        raise _raise(exc) from exc


@router.delete("/wallpapers/{wid}", status_code=204)
async def delete_wallpaper(wid: str, request: Request, principal: Principal = Depends(require_auth)) -> Response:
    try:
        await _k(request).delete_wallpaper(wid, principal.name)
    except NotFound as exc:
        raise _raise(exc) from exc
    return Response(status_code=204)
