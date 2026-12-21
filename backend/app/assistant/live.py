"""Gemini Live (real-time voice) proxy: browser WebSocket <-> hub <-> Gemini Live WebSocket.

The browser never sees the API key. Tool calls run through the same ``AssistantTools`` (policy, origin ``ai:``, redaction)
as the chat loop. Protocol: README, "Live voice".

Ownership rules (see README "Live voice / robustness"):
* tool calls run in service-owned tasks (``LiveManager.spawn``): once dispatched they are never cancelled by a barge-in,
  a disconnect or ``toolCallCancellation``; only their delivery to the model is suppressed;
* the quota reservation is made by a service-owned task and settled by session id at teardown;
* one absolute deadline (reservation + granted seconds) covers setup, fallback, ``ready`` and streaming.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import math
import re
import time
import uuid
from collections import OrderedDict, deque
from typing import Any

from starlette.websockets import WebSocket, WebSocketState
from websockets import ConnectionClosed, InvalidStatus, WebSocketException
from websockets.asyncio.client import ClientConnection, connect

from app.assistant.errors import AssistantError
from app.assistant.tools import AssistantTools
from app.core.db import log_activity_bounded
from app.core.redact import redact_text

log = logging.getLogger(__name__)

START_TIMEOUT_S = 15.0  # client must send {"type":"start"} within this time after connecting
SETUP_TIMEOUT_S = 10.0  # per attempt: upstream connect + setupComplete
SEND_TIMEOUT_S = 10.0
TOOL_TIMEOUT_S = 30.0  # how long the session waits for one tool call (the call itself is never cancelled)
CLOSE_TIMEOUT_S = 3.0
DOWNSTREAM_TEARDOWN_S = 5.0  # one deadline for the final sends, the lock and the close towards the client
STOP_TIMEOUT_S = 10.0
MIN_GRANT_S = 5  # fewer live seconds left in the day than this: refuse with reason "quota"
MAX_AUDIO_FRAME = 64 * 1024
MAX_CONTROL_BYTES = 16 * 1024  # text frames; 4000 typed chars of CJK are 12 KB
MAX_TEXT = 4000
MAX_AWAITING_START = 8  # sockets accepted but not yet started, hub wide
AUDIO_BYTES_PER_S = 48_000  # 1.5 x real time of 16 kHz PCM16
AUDIO_BURST_BYTES = 96_000
TEXT_MIN_INTERVAL_S = 1.0
MAX_TRANSCRIPT_BYTES = 8192  # per utterance buffer
MAX_PENDING_TURNS = 20
MAX_CALLS_PER_BATCH = 8
MAX_CALLS_PER_SESSION = 60
MAX_ID_LEN = 128
CLIENT_ID_RE = re.compile(r"[A-Za-z0-9_-]{8,64}")
REPLACE_WAIT_S = 10.0
SPEAK_STALE_S = 10.0  # "speaking" stops suppressing the idle timer after this long without model output
FAREWELL_TURN_S = 8.0  # after end_session: end at the next turn_complete, or after this long
WARN_BEFORE_S = 30
WARN_MIN_SESSION_S = 60
WAKE_MIN_INTERVAL_S = 3.0
WAKE_PER_CREDENTIAL = (20, 60.0)  # (count, window seconds)
WAKE_GLOBAL = (60, 60.0)
WAKE_MAX_TARGETS = 256
IN_MIME = "audio/pcm;rate=16000"
MODEL_REJECTED_STATUS = frozenset({400, 404})  # handshake statuses that mean "this model id is the problem"


class _NoRedirect(connect):
    """Never follow a redirect: the API key header must go to the configured host only."""

    def process_redirect(self, exc: Exception) -> Exception | str:
        return exc


class _Fallback(Exception):
    """Setup failed for a model-specific reason: the fallback model may work."""


class _Fatal(Exception):
    """Setup failed for an endpoint-wide reason (auth, network, redirect, overload): a second model would fail the same way."""


class LiveManager:
    def __init__(self, assistant: Any) -> None:
        self.a = assistant
        self.sessions: set[LiveSession] = set()
        self.active = 0  # sessions holding a concurrency slot
        self.awaiting = 0  # sockets waiting for their start message
        self.closing = False
        self.start_lock = asyncio.Lock()  # serialises slot claims and same-device replacement
        self.jobs: set[asyncio.Task[Any]] = set()  # service-owned tasks (tool calls, reservations, teardown)
        self._wake: OrderedDict[tuple[str, str], float] = OrderedDict()
        self._wake_cred: dict[str, deque[float]] = {}
        self._wake_global: deque[float] = deque()

    def spawn(self, coro: Any) -> asyncio.Task[Any]:
        t = asyncio.create_task(coro)
        self.jobs.add(t)
        t.add_done_callback(self.jobs.discard)
        return t

    async def run(self, ws: WebSocket, user: str, person: str | None = None, label: str | None = None) -> None:
        if self.closing:
            await _refuse(ws, "unavailable")
            return
        if self.awaiting >= MAX_AWAITING_START:
            await _refuse(ws, "busy")
            return
        await LiveSession(self, ws, user, person, label).run()

    async def stop(self) -> None:
        """Stop admitting sessions, end the running ones and wait (bounded) for their teardown and for service-owned jobs."""
        self.closing = True
        sessions = list(self.sessions)
        for s in sessions:
            s.end("unavailable")
        deadline = time.monotonic() + STOP_TIMEOUT_S
        for s in sessions:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(s.finished.wait(), max(0.0, deadline - time.monotonic()))
        for s in self.sessions:  # still alive after the deadline: cancel their handler task
            if s.task is not None:
                s.task.cancel()
        jobs = list(self.jobs)
        if jobs:
            _, pending = await asyncio.wait(jobs, timeout=max(0.5, deadline - time.monotonic()))
            for t in pending:
                t.cancel()
            if pending:
                await asyncio.wait(pending, timeout=2)

    def count_wake(self, credential: str) -> None:
        """Count one wake against the hub-wide and per-credential windows; raises ``assistant_wake_rate_limited``.
        Both windows are pruned and checked before either records the hit, so a credential over its own limit never
        uses up the hub-wide budget."""
        now = time.monotonic()
        cred = self._wake_cred.setdefault(credential, deque())
        if len(self._wake_cred) > 256:
            for k in [k for k, w in self._wake_cred.items() if k != credential and (not w or now - w[-1] > WAKE_PER_CREDENTIAL[1])]:
                del self._wake_cred[k]
        for window, (count, span) in ((self._wake_global, WAKE_GLOBAL), (cred, WAKE_PER_CREDENTIAL)):
            while window and now - window[0] > span:
                window.popleft()
        if len(self._wake_global) >= WAKE_GLOBAL[0]:
            raise AssistantError("assistant_wake_rate_limited", "too many wake requests (hub wide)", 429)
        if len(cred) >= WAKE_PER_CREDENTIAL[0]:
            raise AssistantError("assistant_wake_rate_limited", "too many wake requests from this credential", 429)
        self._wake_global.append(now)
        cred.append(now)

    def wake(self, credential: str, room: str | None, terminal: str | None) -> None:
        now = time.monotonic()
        key = (room or "", terminal or "")
        last = self._wake.get(key)
        if last is not None and now - last < WAKE_MIN_INTERVAL_S:  # before charging the shared budget
            raise AssistantError("assistant_wake_rate_limited", f"wake for this target repeated within {WAKE_MIN_INTERVAL_S:.0f} s", 429)
        self.count_wake(credential)
        self._wake[key] = now
        self._wake.move_to_end(key)
        while len(self._wake) > WAKE_MAX_TARGETS:
            self._wake.popitem(last=False)
        self.a.svc.bus.publish("assistant_wake", {"room": room, "terminal": terminal})


async def _refuse(ws: WebSocket, reason: str) -> None:
    with contextlib.suppress(Exception):
        async with asyncio.timeout(DOWNSTREAM_TEARDOWN_S):
            await ws.send_text(json.dumps({"type": "ended", "reason": reason}))
            await ws.close()


class _Call:
    __slots__ = ("id", "name", "args", "task", "started", "result")

    def __init__(self, id_: str, name: str, args: dict[str, Any]) -> None:
        self.id, self.name, self.args = id_, name, args
        self.task: asyncio.Task[Any] | None = None
        self.started = False
        self.result: dict[str, Any] | None = None


class LiveSession:
    def __init__(self, mgr: LiveManager, ws: WebSocket, user: str, person: str | None = None, label: str | None = None) -> None:
        self.mgr, self.ws, self.user = mgr, ws, user
        self.person = person
        self.label = label or person or user
        self.a = mgr.a
        self.cfg = mgr.a.settings
        self.reason: str | None = None
        self.client_id: str | None = None
        self.slot_free = asyncio.Event()
        self.sid = uuid.uuid4().hex
        self._done = asyncio.Event()
        self.finished = asyncio.Event()
        self.task: asyncio.Task[Any] | None = None
        self._slot = False
        self._awaiting = False
        self.up: ClientConnection | None = None
        self.model = ""
        self.cid = ""
        self.tools: AssistantTools | None = None
        self.day = ""
        self.reserved = 0
        self._res: asyncio.Task[int] | None = None
        self.t0 = time.monotonic()
        self.deadline: float | None = None
        self.ready = False
        self.ready_t = 0.0
        self.user_active = False
        self.warned = False
        self.farewell = False
        self.farewell_at = 0.0
        self.speaking = False
        self.last_output = 0.0
        self.last_activity = time.monotonic()
        self._buf: dict[str, list[str]] = {"user": [], "assistant": []}
        self._buf_bytes = {"user": 0, "assistant": 0}
        self.pending_turns: list[dict[str, Any]] = []  # final turns not yet appended to the stored conversation
        self._client_dead = False
        self._client_lock = asyncio.Lock()
        self._tool_lock = asyncio.Lock()
        self._tasks: list[asyncio.Task[Any]] = []
        self._calls: dict[str, _Call] = {}
        self._cancelled: set[str] = set()
        self._n_calls = 0
        self._audio_tokens = float(AUDIO_BURST_BYTES)
        self._audio_t = time.monotonic()
        self._last_text = -TEXT_MIN_INTERVAL_S

    # ---- helpers -------------------------------------------------------------------
    def end(self, reason: str) -> None:
        """First reason wins."""
        if self.reason is None:
            self.reason = reason
            self._done.set()

    async def _to_client(self, *, text: dict[str, Any] | None = None, data: bytes | None = None) -> None:
        if self._client_dead or self.ws.client_state != WebSocketState.CONNECTED:
            self._client_dead = True
            self.end("client")
            return
        try:
            async with self._client_lock, asyncio.timeout(SEND_TIMEOUT_S):
                if data is not None:
                    await self.ws.send_bytes(data)
                else:
                    await self.ws.send_text(json.dumps(text, ensure_ascii=False))
        except (TimeoutError, RuntimeError, OSError, WebSocketException):
            self._client_dead = True
            self.end("client")
        except Exception as exc:  # noqa: BLE001 - starlette disconnects
            if exc.__class__.__name__ != "WebSocketDisconnect":
                log.exception("live: send to client failed")
            self._client_dead = True
            self.end("client")

    def _touch(self) -> None:
        self.last_activity = time.monotonic()

    @staticmethod
    def _parse(raw: Any) -> dict[str, Any] | None:
        try:
            if isinstance(raw, bytes):
                raw = raw.decode()
            msg = json.loads(raw)
        except (ValueError, UnicodeDecodeError):
            return None
        return msg if isinstance(msg, dict) else None

    def _add(self, role: str, text: str) -> None:
        room = MAX_TRANSCRIPT_BYTES - self._buf_bytes[role]
        if room <= 0:
            return
        piece = text.encode()[:room].decode(errors="ignore")
        self._buf[role].append(piece)
        self._buf_bytes[role] += len(piece.encode())

    def _take(self, role: str) -> str:
        text = "".join(self._buf[role]).strip()
        self._buf[role].clear()
        self._buf_bytes[role] = 0
        return text

    def _record(self, role: str, text: str) -> None:
        self.pending_turns.append({"role": "user" if role == "user" else "model", "text": redact_text(text)})
        del self.pending_turns[:-MAX_PENDING_TURNS]

    async def _flush(self, role: str) -> None:
        """Final transcript of one utterance: stored (redacted) and sent to the client."""
        text = self._take(role)
        if text:
            self._record(role, text)
            await self._to_client(text={"type": "transcript", "role": role, "text": text, "final": True})

    async def _save(self) -> None:
        """Append the finished turns atomically; the pending list is cleared only after a successful write."""
        if not self.pending_turns or not self.cid:
            return
        batch = list(self.pending_turns)
        try:
            await self.a.store.append_turns(self.cid, self.user, batch)
        except Exception:  # noqa: BLE001
            log.exception("live: could not save conversation")
            return
        del self.pending_turns[:len(batch)]

    # ---- run -----------------------------------------------------------------------
    async def run(self) -> None:
        self.task = asyncio.current_task()
        self.mgr.sessions.add(self)
        self.mgr.awaiting += 1
        self._awaiting = True
        try:
            await self._run()
        except asyncio.CancelledError:
            self.end("unavailable")
            raise
        except Exception:  # noqa: BLE001
            log.exception("live session failed")
            self.end("upstream_error")
        finally:
            fin = self.mgr.spawn(self._finish())
            await asyncio.shield(fin)

    def _release_awaiting(self) -> None:
        if self._awaiting:
            self._awaiting = False
            self.mgr.awaiting -= 1

    async def _race(self, aw: Any, timeout: float | None = None) -> Any:
        """Result of ``aw``, or None when the session ended (or ``timeout`` passed) first; ``aw`` is cancelled then."""
        t = asyncio.ensure_future(aw)
        d = asyncio.ensure_future(self._done.wait())
        try:
            await asyncio.wait({t, d}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
            if t.done() and not t.cancelled():
                return t.result()
            return None
        finally:
            for f in (t, d):
                if not f.done():
                    f.cancel()
            await asyncio.gather(t, d, return_exceptions=True)

    async def _run(self) -> None:
        if self.a.client is None or self.mgr.closing:
            self.end("unavailable")
            return
        start = await self._await_start()
        self._release_awaiting()
        if start is None:
            return
        cid = start.get("client_id")
        if isinstance(cid, str) and CLIENT_ID_RE.fullmatch(cid):
            self.client_id = cid
        async with self.mgr.start_lock:  # old slot is released first; no other starter can slip in between
            if self.client_id is not None:
                for old in [s for s in self.mgr.sessions if s is not self and s.client_id == self.client_id and s.user == self.user]:
                    old.end("replaced")
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(old.slot_free.wait(), REPLACE_WAIT_S)
            if self.mgr.active >= self.cfg.live_max_concurrent:
                self.end("busy")
                return
            self.mgr.active += 1
            self._slot = True
        room_name = self._room_name(start.get("room"))
        try:
            self.cid = await self._conversation_id(start.get("conversation_id"))
        except AssistantError as exc:
            await self._to_client(text={"type": "error", "code": exc.code, "message": exc.message})
            self.end("client")
            return
        self.day = self.a._today()
        self.t0 = time.monotonic()
        self._res = self.mgr.spawn(self.a.store.reserve_live_seconds(
            self.day, self.cfg.live_daily_seconds, math.ceil(self.cfg.live_max_session_s), MIN_GRANT_S, self.sid))
        got = await self._race(asyncio.shield(self._res))
        if got is None:
            return  # ended while reserving; teardown settles by session id
        self.reserved = int(got)
        if self.reserved <= 0:
            self.end("quota")
            return
        self.deadline = self.t0 + self.reserved
        self.tools = AssistantTools(self.a.svc, self.a.pending, self.user, self.cid, voice=False, live=True, person=self.person, label=self.label)
        self._tasks = [asyncio.create_task(self._guarded(self._client_loop()))]  # also honours "end" during setup
        if not await self._open(self._setup(room_name)):
            return
        await self._to_client(text={"type": "ready", "model": self.model, "conversation_id": self.cid})
        self.ready = True
        self.ready_t = time.monotonic()
        self._touch()
        self._tasks += [asyncio.create_task(self._guarded(c)) for c in (self._upstream_loop(), self._watchdog())]
        await self._done.wait()

    async def _conversation_id(self, cid: Any) -> str:
        """A new id, or an existing conversation of this user. History is not sent to Gemini (README: Live voice)."""
        if cid is not None and not isinstance(cid, str):
            raise AssistantError("assistant_conversation_not_found", "unknown conversation", 404)
        cid, _ = await self.a._conversation(self.user, cid)
        return cid

    async def _guarded(self, coro: Any) -> None:
        try:
            await coro
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.exception("live task failed")
            self.end("upstream_error")

    def _room_name(self, room: Any) -> str | None:
        if not isinstance(room, str):
            return None
        return next((r["name"] for r in self.a.svc.mapper.rooms_list() if r["id"] == room), None)

    async def _await_start(self) -> dict[str, Any] | None:
        deadline = time.monotonic() + START_TIMEOUT_S
        while True:
            left = deadline - time.monotonic()
            if left <= 0:
                self.end("idle")
                return None
            try:
                m = await self._race(self.ws.receive(), left)
            except RuntimeError:  # receive after disconnect
                self.end("client")
                return None
            if m is None:
                if self.reason is None:
                    self.end("idle")
                return None
            if m["type"] == "websocket.disconnect":
                self.end("client")
                return None
            raw = m.get("text")
            if raw is None:
                continue  # audio before start is dropped
            msg = self._parse(raw) if len(raw.encode()) <= MAX_CONTROL_BYTES else None
            kind = msg.get("type") if msg else None
            if kind == "start":
                return msg
            if kind == "end":
                self.end("client")
                return None
            await self._to_client(text={"type": "error", "code": "expected_start", "message": "send {\"type\":\"start\"} first"})

    # ---- upstream ------------------------------------------------------------------
    def _setup(self, room_name: str | None) -> dict[str, Any]:
        assert self.tools is not None
        system = self.a.system_prompt(voice=False, live=True, person=self.person)
        if room_name:
            system += f"\n用户现在在「{room_name}」。"
        gen: dict[str, Any] = {"responseModalities": ["AUDIO"]}
        if self.cfg.gemini_live_voice.strip():
            gen["speechConfig"] = {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": self.cfg.gemini_live_voice.strip()}}}
        return {
            "generationConfig": gen,
            "systemInstruction": {"parts": [{"text": system}]},
            # BLOCKING: the model waits for the tool result (supported by gemini-4-live in default thinking and gemini-3.8-live)
            "tools": [{"functionDeclarations": [{**d, "behavior": "BLOCKING"} for d in self.tools.declarations()]}],
            "realtimeInputConfig": {"automaticActivityDetection": {"disabled": False}, "activityHandling": "START_OF_ACTIVITY_INTERRUPTS"},
            "inputAudioTranscription": {},
            "outputAudioTranscription": {},
            "contextWindowCompression": {"slidingWindow": {}},
        }

    def _expired_reason(self) -> str:
        return "quota" if self.reserved < math.ceil(self.cfg.live_max_session_s) else "max_duration"

    async def _open(self, setup: dict[str, Any]) -> bool:
        """Connect and complete setup inside the session deadline. The fallback model is tried only for model-specific
        failures and only during setup (never mid-session); endpoint-wide failures end the session."""
        cfg = self.cfg
        assert self.deadline is not None
        models = [cfg.gemini_live_model]
        if cfg.gemini_live_fallback_model and cfg.gemini_live_fallback_model != cfg.gemini_live_model:
            models.append(cfg.gemini_live_fallback_model)
        opener = asyncio.ensure_future(self._try_models(models, setup))
        try:
            ok = await self._race(asyncio.shield(opener), None)
            if ok is None and not opener.done():
                opener.cancel()  # session ended during setup: the attempt closes its socket in its own finalizer
                await asyncio.gather(opener, return_exceptions=True)
                return False
            return bool(ok)
        finally:
            if not opener.done():
                opener.cancel()
                await asyncio.gather(opener, return_exceptions=True)

    async def _try_models(self, models: list[str], setup: dict[str, Any]) -> bool:
        assert self.deadline is not None
        for i, model in enumerate(models):
            left = self.deadline - time.monotonic()
            if left <= 0:
                self.end(self._expired_reason())
                return False
            try:
                self.up = await self._attempt(model, setup, min(SETUP_TIMEOUT_S, left))
                self.model = model
                return True
            except _Fallback as exc:
                log.warning("live: setup failed for model %s (%s)%s", model, exc, "; trying the fallback" if i + 1 < len(models) else "")
            except _Fatal as exc:
                log.warning("live: cannot reach the live endpoint (%s)", exc)
                break
        await self._to_client(text={"type": "error", "code": "assistant_upstream", "message": "cannot start the live session"})
        self.end("upstream_error")
        return False

    async def _attempt(self, model: str, setup: dict[str, Any], timeout: float) -> ClientConnection:
        cfg = self.cfg
        up: ClientConnection | None = None
        try:
            try:
                up = await _NoRedirect(
                    cfg.gemini_live_url, additional_headers={"x-goog-api-key": cfg.gemini_api_key.strip()},
                    open_timeout=timeout, close_timeout=CLOSE_TIMEOUT_S, max_size=8 * 1024 * 1024,
                    ping_interval=20, ping_timeout=20)
            except InvalidStatus as exc:
                code = exc.response.status_code
                raise (_Fallback if code in MODEL_REJECTED_STATUS else _Fatal)(f"HTTP {code}") from None
            except (OSError, WebSocketException, TimeoutError) as exc:
                raise _Fatal(exc.__class__.__name__) from None
            try:
                async with asyncio.timeout(timeout):
                    await up.send(json.dumps({"setup": {"model": f"models/{model}", **setup}}))
                    while True:
                        msg = self._parse(await up.recv())
                        if msg is None:
                            continue
                        if "setupComplete" in msg:
                            break
                        if "error" in msg:
                            raise _Fallback("setup rejected")
            except TimeoutError:
                raise _Fallback("setup timed out") from None
            except ConnectionClosed:
                raise _Fallback("closed during setup") from None
            ok, up = up, None
            return ok
        finally:
            if up is not None:  # failure or cancellation between the handshake and setupComplete
                with contextlib.suppress(BaseException):
                    await asyncio.shield(asyncio.wait_for(up.close(), CLOSE_TIMEOUT_S))

    async def _client_loop(self) -> None:
        while True:
            try:
                m = await self.ws.receive()
            except RuntimeError:
                self.end("client")
                return
            if m["type"] == "websocket.disconnect":
                self.end("client")
                return
            data = m.get("bytes")
            if data is not None:
                await self._on_audio(data)
                continue
            raw = m.get("text") or ""
            msg = self._parse(raw) if len(raw.encode()) <= MAX_CONTROL_BYTES else None
            kind = msg.get("type") if msg else None
            if kind == "end":
                self.end("client")
                return
            if kind == "text" and msg and isinstance(msg.get("text"), str) and msg["text"].strip():
                if not self.ready:
                    await self._to_client(text={"type": "error", "code": "not_ready", "message": "wait for ready"})
                    continue
                now = time.monotonic()
                if now - self._last_text < TEXT_MIN_INTERVAL_S:
                    await self._to_client(text={"type": "error", "code": "rate_limited", "message": "at most 1 text message per second"})
                    continue
                self._last_text = now
                self.user_active = True
                text = msg["text"].strip()[:MAX_TEXT]
                self._touch()
                await self._flush("user")
                self._record("user", text)
                await self._to_client(text={"type": "transcript", "role": "user", "text": text, "final": True})
                await self._up_send({"realtimeInput": {"text": text}})
            else:
                await self._to_client(text={"type": "error", "code": "invalid_message", "message": "expected {type: text|end}"})

    async def _on_audio(self, data: bytes) -> None:
        """Mic frame: dropped before ``ready``, when oversized, or beyond 1.5x real time."""
        if not self.ready or not 0 < len(data) <= MAX_AUDIO_FRAME or self.up is None:
            return
        now = time.monotonic()
        self._audio_tokens = min(AUDIO_BURST_BYTES, self._audio_tokens + (now - self._audio_t) * AUDIO_BYTES_PER_S)
        self._audio_t = now
        if len(data) > self._audio_tokens:
            return
        self._audio_tokens -= len(data)
        await self._up_send({"realtimeInput": {"audio": {"data": base64.b64encode(data).decode(), "mimeType": IN_MIME}}})

    async def _up_send(self, msg: dict[str, Any]) -> None:
        up = self.up
        if up is None:
            return
        try:
            async with asyncio.timeout(SEND_TIMEOUT_S):
                await up.send(json.dumps(msg))
        except (TimeoutError, ConnectionClosed, OSError):
            self.end("upstream_error")

    async def _upstream_loop(self) -> None:
        assert self.up is not None
        while True:
            try:
                msg = self._parse(await self.up.recv())
            except ConnectionClosed:
                self.end("upstream_error")
                return
            if msg is not None:
                await self._on_upstream(msg)

    async def _on_upstream(self, msg: dict[str, Any]) -> None:
        if "goAway" in msg:
            self.end("max_duration")  # planned connection limit: end gracefully
            return
        if "error" in msg:
            self.end("upstream_error")
            return
        va = msg.get("voiceActivity")
        if isinstance(va, dict):
            self._touch()
            self.user_active = True
            if va.get("type") == "ACTIVITY_START":
                await self._flush("user")  # a new user utterance begins: the previous one is complete
        call = msg.get("toolCall")
        if isinstance(call, dict):
            self._touch()
            self._on_tool_call(call)
        cancel = msg.get("toolCallCancellation")
        if isinstance(cancel, dict):
            self._on_cancel(cancel)
        sc = msg.get("serverContent")
        if not isinstance(sc, dict):
            return
        it = (sc.get("inputTranscription") or {}).get("text")
        if isinstance(it, str) and it:
            self._touch()
            self.user_active = True
            self._add("user", it)
            await self._to_client(text={"type": "transcript", "role": "user", "text": it, "final": False})
        for part in (sc.get("modelTurn") or {}).get("parts") or []:
            inline = part.get("inlineData") if isinstance(part, dict) else None
            if isinstance(inline, dict) and inline.get("data"):
                try:
                    pcm = base64.b64decode(inline["data"], validate=True)
                except ValueError:
                    continue
                self._model_output()
                await self._to_client(data=pcm)
        ot = (sc.get("outputTranscription") or {}).get("text")
        if isinstance(ot, str) and ot:
            self._model_output()
            self._add("assistant", ot)
            await self._to_client(text={"type": "transcript", "role": "assistant", "text": ot, "final": False})
        if sc.get("generationComplete"):
            self.speaking = False
            self._touch()
        if sc.get("interrupted"):
            self.speaking = False
            self._touch()
            await self._flush("assistant")
            await self._to_client(text={"type": "interrupted"})
        if sc.get("turnComplete"):
            self.speaking = False
            self._touch()
            await self._flush("user")
            await self._flush("assistant")
            # The completion frame is the client's signal that REST history is ready.
            # Keep the frame sequence unchanged, but commit all final turns before it.
            await self._save()
            await self._to_client(text={"type": "turn_complete"})
            if self.farewell:
                self.end("farewell")

    def _model_output(self) -> None:
        self.speaking = True
        self.last_output = time.monotonic()
        self._touch()

    # ---- tool calls ----------------------------------------------------------------
    def _on_tool_call(self, call: dict[str, Any]) -> None:
        batch: list[_Call] = []
        replies: list[dict[str, Any]] = []  # immediate error responses (limits)
        seen: set[str] = set()
        for c in call.get("functionCalls") or []:
            cid = c.get("id") if isinstance(c, dict) else None
            if not isinstance(cid, str) or not cid or len(cid) > MAX_ID_LEN or cid in seen or cid in self._calls:
                log.warning("live: dropped a function call with a missing, oversized or duplicate id")
                continue
            seen.add(cid)
            name = str(c.get("name", ""))[:128]
            args = c.get("args") if isinstance(c.get("args"), dict) else {}
            if len(batch) >= MAX_CALLS_PER_BATCH or self._n_calls >= MAX_CALLS_PER_SESSION:
                replies.append({"id": cid, "name": name, "response": {"error": "too many tool calls; not run"}})
                continue
            self._n_calls += 1
            entry = _Call(cid, name, args)
            entry.task = self.mgr.spawn(self._exec(entry))
            self._calls[cid] = entry
            batch.append(entry)
        if batch or replies:
            self._tasks = [t for t in self._tasks if not t.done()]
            self._tasks.append(asyncio.create_task(self._guarded(self._answer(batch, replies))))

    def _on_cancel(self, cancel: dict[str, Any]) -> None:
        """Cancel only the matching calls, and only those not dispatched yet; a dispatched call completes (its response
        is suppressed)."""
        for i in cancel.get("ids") or []:
            if not isinstance(i, str) or len(i) > MAX_ID_LEN:
                continue
            self._cancelled.add(i)
            entry = self._calls.get(i)
            if entry is not None and not entry.started and entry.task is not None:
                entry.task.cancel()

    async def _exec(self, entry: _Call) -> None:
        """Service-owned: runs one call after the previous ones (FIFO lock). Never cancelled once started."""
        tools = self.tools
        assert tools is not None
        async with self._tool_lock:
            if entry.id in self._cancelled:
                return
            entry.started = True
            n_act, n_pend = len(tools.actions_done), len(tools.pending_items)
            inner = self.mgr.spawn(tools.call(entry.name, entry.args))
            try:
                res = await asyncio.wait_for(asyncio.shield(inner), TOOL_TIMEOUT_S)
            except TimeoutError:
                res = {"error": "the tool did not answer in time"}
            except Exception:  # noqa: BLE001
                log.exception("live tool failed")
                res = {"error": "internal error"}
            if res.get("status") == "pending_confirmation":
                res["message"] = ("Submitted. It only takes effect after the user confirms it on the screen; "
                                  "tell the user it is waiting for confirmation on screen.")
            entry.result = res
            done = tools.actions_done[n_act:]
            wait = tools.pending_items[n_pend:]
        for item in done:
            await self._to_client(text={"type": "action", "action": item})
        for item in wait:
            await self._to_client(text={"type": "pending", "pending": item})

    async def _answer(self, batch: list[_Call], replies: list[dict[str, Any]]) -> None:
        """One toolResponse for the batch: every id exactly once, except ids the provider cancelled."""
        try:
            tasks = [e.task for e in batch if e.task is not None]
            if tasks:
                await asyncio.wait(tasks)  # not awaited directly: cancelling this coroutine must not cancel a call
            for e in batch:
                if e.id in self._cancelled or e.result is None:
                    continue
                replies.append({"id": e.id, "name": e.name, "response": e.result})
            if replies and self.reason is None:
                await self._up_send({"toolResponse": {"functionResponses": replies}})
                if any(e.name == "end_session" and e.result is not None and e.id not in self._cancelled for e in batch):
                    self.farewell, self.farewell_at = True, time.monotonic()  # end at the next turn_complete
        finally:
            for e in batch:
                self._calls.pop(e.id, None)

    async def _watchdog(self) -> None:
        assert self.deadline is not None
        while True:
            now = time.monotonic()
            if now >= self.deadline:
                self.end(self._expired_reason())
                return
            if self.farewell and now - self.farewell_at >= FAREWELL_TURN_S:
                self.end("farewell")
                return
            if not self.user_active and now - self.ready_t >= self.cfg.live_first_speech_s:
                self.end("idle")
                return
            if not self.warned and self.reserved > WARN_MIN_SESSION_S and self.deadline - now <= WARN_BEFORE_S:
                self.warned = True
                await self._to_client(text={"type": "warning", "code": self._expired_reason(), "seconds_left": max(0, round(self.deadline - now))})
            if (self.speaking and now - self.last_output < SPEAK_STALE_S) or self._tool_lock.locked():
                self._touch()
            elif now - self.last_activity >= self.cfg.live_idle_timeout_s:
                self.end("idle")
                return
            await asyncio.sleep(max(0.05, min(1.0, self.deadline - now)))

    # ---- close ---------------------------------------------------------------------
    async def _finish(self) -> None:
        """Teardown order: tasks, upstream socket, quota settlement, concurrency slot, storage, then (under one deadline)
        the client. Service-owned tool tasks are left to finish."""
        mgr = self.mgr
        finals: list[tuple[str, str]] = []
        try:
            self._release_awaiting()
            tasks = [t for t in self._tasks if not t.done()]
            for t in tasks:
                t.cancel()
            if tasks:
                await asyncio.wait(tasks, timeout=CLOSE_TIMEOUT_S)
            up, self.up = self.up, None
            if up is not None:
                with contextlib.suppress(BaseException):
                    await asyncio.wait_for(up.close(), CLOSE_TIMEOUT_S)
            used = math.ceil(time.monotonic() - self.t0)
            if self._res is not None:
                try:
                    await asyncio.wait_for(asyncio.shield(self._res), CLOSE_TIMEOUT_S * 2)  # a reservation may still be in flight
                    await asyncio.wait_for(self.a.store.settle_live_seconds(self.sid, used), CLOSE_TIMEOUT_S * 2)
                except Exception:  # noqa: BLE001
                    log.exception("live: could not settle quota")
        finally:
            if self._slot:
                self._slot = False
                mgr.active -= 1  # the Gemini slot is free as soon as upstream and quota are settled
            self.slot_free.set()
        try:
            for role in ("user", "assistant"):
                text = self._take(role)
                if text:
                    self._record(role, text)
                    finals.append((role, text))
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self._save(), 10)
            if self.reserved:
                await self._log_activity(math.ceil(time.monotonic() - self.t0))
            try:
                async with asyncio.timeout(DOWNSTREAM_TEARDOWN_S):
                    for role, text in finals:
                        await self._to_client(text={"type": "transcript", "role": role, "text": text, "final": True})
                    await self._to_client(text={"type": "ended", "reason": self.reason or "client"})
                    if self.ws.client_state == WebSocketState.CONNECTED:
                        with contextlib.suppress(Exception):
                            await self.ws.close()
            except TimeoutError:
                log.warning("live: client teardown timed out")
        finally:
            mgr.sessions.discard(self)
            self.finished.set()

    async def _log_activity(self, seconds: int) -> None:
        t = self.tools
        msg = f"实时语音对话 {seconds} 秒：执行 {len(t.actions_done) if t else 0} 项，待确认 {len(t.pending_items) if t else 0} 项"
        try:
            item = await log_activity_bounded(self.a.svc.db, kind="assistant", source=f"ai:{self.label}", action="live", message=msg)
            if item is not None:
                self.a.svc.bus.publish("activity", {"item": item})
        except Exception:  # noqa: BLE001
            log.exception("could not write activity log")
