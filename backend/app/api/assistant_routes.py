"""AI assistant endpoints (``/api/assistant/*``). Audio files are fetched with a signed url (a media player or an
``<audio>`` element cannot send a Bearer header) or with normal auth."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.api.auth import Principal, bearer_token, require_auth, unauthorized
from app.assistant.errors import AssistantError

router = APIRouter(prefix="/api/assistant", dependencies=[Depends(require_auth)])
public_router = APIRouter(prefix="/api/assistant")

VOICE_READ_DEADLINE_S = 30
VOICE_TYPES = {
    "audio/webm": "audio/webm", "audio/ogg": "audio/ogg", "audio/wav": "audio/wav", "audio/x-wav": "audio/wav",
    "audio/wave": "audio/wav", "audio/mp4": "audio/mp4",
}


def _a(request: Request):
    return request.app.state.services.assistant


class ChatBody(BaseModel):
    conversation_id: str | None = None
    text: str = Field(max_length=4000)
    speak: bool = False
    target: str | None = None  # media_player alias: also play the spoken answer on that speaker


class SpeakBody(BaseModel):
    text: str
    target: str | None = None


class WakeBody(BaseModel):
    room: str | None = Field(default=None, max_length=64)
    terminal: str | None = Field(default=None, max_length=64)


@router.post("/live/wake")
async def live_wake(body: WakeBody, request: Request, principal: Principal = Depends(require_auth)) -> dict[str, Any]:
    """Wake-word entry: tells matching UIs (WS ``assistant.wake``) to open a Live session. The hub never opens a mic."""
    a = _a(request)
    a.require_enabled()
    a.live.wake(principal.key, body.room, body.terminal)
    return {"ok": True, "clients": request.app.state.services.hub.client_count}


@router.get("/status")
async def status(request: Request) -> dict[str, Any]:
    return await _a(request).status()


@router.post("/chat")
async def chat(body: ChatBody, request: Request, principal: Principal = Depends(require_auth)) -> dict[str, Any]:
    text = body.text.strip()
    if not text:
        raise AssistantError("assistant_bad_text", "text must not be empty", 422)
    return await _a(request).chat(principal.key, person=principal.person, label=principal.label, text=text, conversation_id=body.conversation_id,
                                  speak=body.speak, target=body.target)


@router.post("/voice")
async def voice(
    request: Request, conversation_id: str | None = None, speak: bool = False, target: str | None = None,
    principal: Principal = Depends(require_auth),
) -> dict[str, Any]:
    # Raw body (no body parameter): read after auth with a streamed cap, like the wallpaper upload.
    a = _a(request)
    a.require_enabled()
    ctype = VOICE_TYPES.get(request.headers.get("content-type", "").split(";")[0].strip().lower())
    if ctype is None:
        raise AssistantError("assistant_bad_audio", "Content-Type must be audio/webm, audio/ogg, audio/wav or audio/mp4", 415)
    cap = a.settings.assistant_voice_max_bytes
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > cap:
        raise AssistantError("assistant_audio_too_large", f"audio larger than {cap} bytes", 413)
    if a.voice_slots.locked():  # acquire BEFORE reading the body; no await between the check and the acquire
        raise AssistantError("assistant_busy", "too many voice uploads in progress", 429)
    await a.voice_slots.acquire()
    buf = bytearray()
    try:
        async with asyncio.timeout(VOICE_READ_DEADLINE_S):
            async for chunk in request.stream():
                buf += chunk
                if len(buf) > cap:
                    raise AssistantError("assistant_audio_too_large", f"audio larger than {cap} bytes", 413)
    except TimeoutError:
        raise AssistantError("assistant_upload_timeout", f"audio upload took longer than {VOICE_READ_DEADLINE_S} s", 408) from None
    finally:
        a.voice_slots.release()
    if not buf:
        raise AssistantError("assistant_bad_audio", "empty audio body", 422)
    return await a.chat(principal.key, person=principal.person, label=principal.label, audio=(ctype, bytes(buf)), conversation_id=conversation_id, speak=speak, target=target)


@router.post("/speak")
async def speak(body: SpeakBody, request: Request, principal: Principal = Depends(require_auth)) -> dict[str, Any]:
    return await _a(request).speak(principal.key, body.text, body.target, principal.label)


@router.get("/conversations/{cid}")
async def get_conversation(cid: str, request: Request, principal: Principal = Depends(require_auth)) -> dict[str, Any]:
    a = _a(request)
    a.require_enabled()
    return await a.get_conversation(principal.key, cid)


@router.delete("/conversations/{cid}", status_code=204)
async def delete_conversation(cid: str, request: Request, principal: Principal = Depends(require_auth)) -> Response:
    a = _a(request)
    a.require_enabled()
    await a.delete_conversation(principal.key, cid)
    return Response(status_code=204)


@router.get("/pending")
async def list_pending(request: Request) -> list[dict[str, Any]]:
    a = _a(request)
    a.require_enabled()
    return await a.pending.list_pending()


@router.post("/pending/{pid}/confirm")
async def confirm_pending(pid: str, request: Request, principal: Principal = Depends(require_auth)) -> dict[str, Any]:
    a = _a(request)
    a.require_enabled()
    return await a.pending.confirm(pid, principal.key, principal.label)


@router.post("/pending/{pid}/reject")
async def reject_pending(pid: str, request: Request, principal: Principal = Depends(require_auth)) -> dict[str, Any]:
    a = _a(request)
    a.require_enabled()
    return {"ok": True, "pending": await a.pending.reject(pid, principal.key, principal.label)}


@router.get("/suggestions")
async def list_suggestions(request: Request) -> list[dict[str, Any]]:
    a = _a(request)
    a.require_enabled()
    return await a.list_suggestions()


@router.post("/suggestions/refresh")
async def refresh_suggestions(request: Request) -> list[dict[str, Any]]:
    return await _a(request).refresh_suggestions()


@router.post("/suggestions/{sid}/accept")
async def accept_suggestion(sid: str, request: Request, principal: Principal = Depends(require_auth)) -> dict[str, Any]:
    a = _a(request)
    a.require_enabled()
    return await a.accept_suggestion(principal.name, sid)


@router.post("/suggestions/{sid}/dismiss")
async def dismiss_suggestion(sid: str, request: Request) -> dict[str, Any]:
    a = _a(request)
    a.require_enabled()
    await a.dismiss_suggestion(sid)
    return {"ok": True}


@public_router.get("/audio/{aid}")
async def get_audio(aid: str, request: Request, exp: str | None = None, sig: str | None = None) -> Response:
    """Valid unexpired signed url OR normal auth. ``?token=`` is never accepted here."""
    a = _a(request)
    a.require_enabled()
    if not a.valid_sig(aid, exp, sig):
        if bearer_token(request) is None and "token" in request.query_params:
            raise unauthorized()
        await require_auth(request)
    path = a.audio_path(aid)
    if path is None:
        raise HTTPException(404, f"not found: {aid}")
    return FileResponse(path, media_type="audio/wav", headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})
