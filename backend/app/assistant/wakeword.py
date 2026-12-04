"""Wake word forwarding: client mic audio -> hub -> openWakeWord server (Wyoming protocol) -> ``wake`` message.

Client endpoint ``WS /ws/assistant/wake`` (protocol: README, "Wake word (openWakeWord)"). The hub opens one Wyoming TCP
connection per stream and forwards the audio; a detection is sent back to that client only. Audio is never stored or
logged, and never goes to Gemini from here (the client opens a Live session itself after a ``wake``).

Wyoming framing (wyoming 1.8.0, checked against the library source in the openWakeWord image): one JSON header line
``{"type", "version", "data_length", "payload_length"}`` + ``\\n``, then ``data_length`` bytes of JSON event data, then
``payload_length`` bytes of binary payload. Events used: ``detect`` {names}, ``audio-start`` / ``audio-chunk``
{rate, width, channels, (timestamp)} with PCM as payload, and from the server ``detection`` {name, timestamp}.
(``audio-stop`` is never sent, so ``not-detected`` never comes.)

Connection ownership: ``_upstream`` is the only owner of the Wyoming connection. Each connection is one ``_session`` with a
reader and a writer task, both awaited and joined before the next connection. A pause closes the connection; a resume opens a
fresh one (the detector starts clean), and a detection is delivered only by the reader of the current connection.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
from typing import Any
from urllib.parse import urlsplit

from starlette.websockets import WebSocket, WebSocketState

from app.assistant.errors import AssistantError

log = logging.getLogger(__name__)

HELLO_TIMEOUT_S = 15.0
IDLE_TIMEOUT_S = 60.0  # no valid audio from an unpaused client
WATCHDOG_INTERVAL_S = 1.0  # idle check period (at most a quarter of IDLE_TIMEOUT_S)
MAX_AUDIO_FRAME = 64 * 1024
MIN_AUDIO_FRAME = 320  # 10 ms of PCM16 16 kHz mono; smaller or odd-sized frames are not valid audio
MIN_FORWARD_BYTES = 640  # small frames are coalesced into chunks of at least 20 ms (at most 50 Wyoming events/s)
MAX_TEXT_BYTES = 4 * 1024
MAX_FIELD = 64
AUDIO_BYTES_PER_S = 48_000  # 1.5 x real time of 16 kHz PCM16
AUDIO_BURST_BYTES = 96_000
QUEUE_CHUNKS = 100
CONNECT_TIMEOUT_S = 5.0
FRAME_TIMEOUT_S = 5.0  # a Wyoming frame must be complete this long after its first byte
BACKOFF_START_S = 1.0
BACKOFF_MAX_S = 30.0
HEALTHY_S = 10.0  # a connection that lived this long resets the reconnect backoff
MAX_HEADER = 64 * 1024
MAX_WYOMING_BODY = 1024 * 1024
SEND_TIMEOUT_S = 5.0
STOP_TIMEOUT_S = 5.0
RATE, WIDTH, CHANNELS = 16000, 2, 1


# ---- Wyoming framing ---------------------------------------------------------------------------
def _length(head: dict[str, Any], key: str) -> int:
    n = head.get(key, 0)
    if n is None:
        return 0
    if isinstance(n, bool) or not isinstance(n, int) or not 0 <= n <= MAX_WYOMING_BODY:
        raise ValueError(f"bad {key}")
    return n


async def read_event(reader: asyncio.StreamReader) -> tuple[str, dict[str, Any]] | None:
    """One event (type, data) or None on EOF. Waits without a deadline for the first byte; the rest of the frame (header,
    data, payload) must arrive within ``FRAME_TIMEOUT_S``. Raises ValueError on a malformed frame."""
    try:
        first = await reader.readexactly(1)
    except asyncio.IncompleteReadError:
        return None
    async with asyncio.timeout(FRAME_TIMEOUT_S):
        head = json.loads(first + await reader.readline())
        if not isinstance(head, dict) or not isinstance(head.get("type"), str):
            raise ValueError("bad wyoming header")
        data = head.get("data", {})
        if not isinstance(data, dict):
            raise ValueError("bad wyoming data")
        data = dict(data)
        n, p = _length(head, "data_length"), _length(head, "payload_length")
        if n:
            extra = json.loads(await reader.readexactly(n))
            if not isinstance(extra, dict):
                raise ValueError("bad wyoming data")
            data.update(extra)
        if p:
            await reader.readexactly(p)  # payloads are never needed from the server
    return head["type"], data


def encode_event(type_: str, data: dict[str, Any] | None = None, payload: bytes | None = None) -> bytes:
    head: dict[str, Any] = {"type": type_, "version": "1.8.0"}
    body = json.dumps(data, ensure_ascii=False).encode() if data else b""
    if body:
        head["data_length"] = len(body)
    if payload:
        head["payload_length"] = len(payload)
    return json.dumps(head, ensure_ascii=False).encode() + b"\n" + body + (payload or b"")


def parse_uri(uri: str) -> tuple[str, int] | None:
    try:
        u = urlsplit(uri.strip())
        if u.scheme == "tcp" and u.hostname and u.port:
            return u.hostname, u.port
    except ValueError:
        pass
    return None


# ---- service -----------------------------------------------------------------------------------
class WakewordService:
    def __init__(self, assistant: Any) -> None:
        self.a = assistant
        self.streams: set[WakeStream] = set()  # includes streams admitted but not yet accepted
        self.closing = False
        if self.cfg.wakeword_uri.strip() and self.target is None:
            log.warning("WAKEWORD_URI must look like tcp://host:port; wake word disabled")

    @property
    def cfg(self) -> Any:
        return self.a.settings

    @property
    def names(self) -> list[str]:
        return [n.strip() for n in self.cfg.wakeword_names.split(",") if n.strip()] or ["hey_jarvis"]

    @property
    def target(self) -> tuple[str, int] | None:
        return parse_uri(self.cfg.wakeword_uri) if self.cfg.wakeword_uri.strip() else None

    def admit(self, ws: WebSocket, credential: str) -> tuple[WakeStream | None, str]:
        """Synchronous, before ``ws.accept()``: reserves a stream slot. Returns ``(stream, "ok")`` (the caller must ``release``
        it) or ``(None, "disabled" | "closing" | "too_many_streams")``."""
        if self.target is None:  # empty or unusable uri (the latter is warned about at startup)
            return None, "disabled"
        if self.closing:
            return None, "closing"
        if len(self.streams) >= self.cfg.wakeword_max_streams:
            return None, "too_many_streams"
        stream = WakeStream(self, ws, credential)
        self.streams.add(stream)
        return stream, "ok"

    def release(self, stream: WakeStream) -> None:
        self.streams.discard(stream)

    async def refuse(self, ws: WebSocket, reason: str) -> None:
        if reason == "disabled":
            msg, code = {"type": "status", "wakeword": "disabled"}, 1000
        elif reason == "closing":
            msg, code = {"type": "error", "code": "unavailable", "message": "hub is shutting down"}, 1001
        else:
            msg, code = {"type": "error", "code": "too_many_streams",
                         "message": f"at most {self.cfg.wakeword_max_streams} wake word streams at a time"}, 1013
        with contextlib.suppress(Exception):
            async with asyncio.timeout(SEND_TIMEOUT_S):
                await ws.send_text(json.dumps(msg))
                await ws.close(code=code, reason=reason)

    async def serve(self, ws: WebSocket, credential: str) -> None:
        """The whole endpoint: reserve, accept, run, release."""
        stream, state = self.admit(ws, credential)
        try:
            await ws.accept()
            if stream is None:
                await self.refuse(ws, state)
            else:
                await stream.run()
        finally:
            if stream is not None:
                self.release(stream)

    async def stop(self) -> None:
        self.closing = True
        streams = list(self.streams)
        for s in streams:
            s.end("shutdown")
        for s in streams:
            if s.running:
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(s.finished.wait(), STOP_TIMEOUT_S)


class WakeStream:
    def __init__(self, svc: WakewordService, ws: WebSocket, credential: str) -> None:
        self.svc, self.ws, self.credential = svc, ws, credential
        self.reason: str | None = None
        self.done = asyncio.Event()
        self.finished = asyncio.Event()
        self.running = False
        self.paused = False
        self.status: str | None = None
        self.gen = 0  # bumped by every pause; a detection counts only when its connection has the current value
        self.active = asyncio.Event()  # set while not paused
        self.active.set()
        self.pause_seen = asyncio.Event()  # set by pause, wakes the connection owner
        self.queue: asyncio.Queue[bytes] = asyncio.Queue(QUEUE_CHUNKS)
        self.coalesce = bytearray()
        self.connected = False
        self.last_audio = time.monotonic()
        self.last_wake = -1e9
        self.tokens = float(AUDIO_BURST_BYTES)
        self.token_t = time.monotonic()
        self.audio_ms = 0
        self.terminal: str | None = None
        self.room: str | None = None
        self.send_lock = asyncio.Lock()

    def end(self, reason: str) -> None:
        if self.reason is None:
            self.reason = reason
            self.done.set()

    async def send(self, msg: dict[str, Any]) -> None:
        if self.ws.client_state != WebSocketState.CONNECTED:
            self.end("client")
            return
        try:
            async with self.send_lock, asyncio.timeout(SEND_TIMEOUT_S):
                await self.ws.send_text(json.dumps(msg, ensure_ascii=False))
        except Exception:  # noqa: BLE001 - disconnects, timeouts
            self.end("client")

    async def set_status(self, value: str) -> None:
        if value != self.status:
            self.status = value
            await self.send({"type": "status", "wakeword": value})

    async def run(self) -> None:
        self.running = True
        tasks: list[asyncio.Task[Any]] = []
        try:
            if not await self._hello():
                return
            tasks = [asyncio.create_task(self._guard(c)) for c in (self._client_loop(), self._upstream(), self._watchdog())]
            await self.done.wait()
        finally:
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if self.ws.client_state == WebSocketState.CONNECTED:
                with contextlib.suppress(Exception):
                    async with asyncio.timeout(SEND_TIMEOUT_S):
                        await self.ws.close(code=1001 if self.reason == "shutdown" else 1000, reason=self.reason or "")
            self.finished.set()

    async def _guard(self, coro: Any) -> None:
        try:
            await coro
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.exception("wake stream task failed")
            self.end("error")

    @staticmethod
    def _field(v: Any) -> str | None:
        return v if isinstance(v, str) and 0 < len(v) <= MAX_FIELD else None

    async def _receive(self, timeout: float | None) -> dict[str, Any] | None:
        """One ASGI receive, or None on timeout or when the stream is ending (shutdown)."""
        rt = asyncio.ensure_future(self.ws.receive())
        dt = asyncio.ensure_future(self.done.wait())
        try:
            await asyncio.wait({rt, dt}, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
            if rt.done():
                return rt.result()
            return None
        finally:
            for t in (rt, dt):
                if not t.done():
                    t.cancel()
            await asyncio.gather(rt, dt, return_exceptions=True)

    async def _hello(self) -> bool:
        deadline = time.monotonic() + HELLO_TIMEOUT_S
        while True:
            left = deadline - time.monotonic()
            if left <= 0 or self.done.is_set():
                self.end("idle")
                return False
            try:
                m = await self._receive(left)
            except RuntimeError:
                self.end("client")
                return False
            if m is None:
                self.end("idle")
                return False
            if m["type"] == "websocket.disconnect":
                self.end("client")
                return False
            raw = m.get("text")
            if raw is None:
                continue  # audio before hello is dropped
            msg = self._parse(raw)
            if msg and msg.get("type") == "hello":
                self.terminal, self.room = self._field(msg.get("terminal")), self._field(msg.get("room"))
                self.last_audio = time.monotonic()
                return True
            await self.send({"type": "error", "code": "expected_hello", "message": "send {\"type\":\"hello\"} first"})

    @staticmethod
    def _parse(raw: str) -> dict[str, Any] | None:
        if len(raw.encode()) > MAX_TEXT_BYTES:
            return None
        try:
            msg = json.loads(raw)
        except ValueError:
            return None
        return msg if isinstance(msg, dict) else None

    # ---- client -> hub -------------------------------------------------------------------------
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
                self._on_audio(data)
                continue
            msg = self._parse(m.get("text") or "")
            kind = msg.get("type") if msg else None
            if kind == "pause":
                self._pause()
            elif kind == "resume":
                self._resume()
            elif kind == "hello":
                pass
            else:
                await self.send({"type": "error", "code": "invalid_message", "message": "expected {type: pause|resume}"})

    def _pause(self) -> None:
        """Drop audio, invalidate every detection of the current connection and make the owner close it."""
        self.paused = True
        self.gen += 1
        self.active.clear()
        self.pause_seen.set()
        self._drain()

    def _resume(self) -> None:
        if self.paused:
            self.paused = False
            self.last_audio = time.monotonic()
            self.pause_seen.clear()
            self.active.set()  # the owner opens a fresh Wyoming connection

    def _drain(self) -> None:
        self.coalesce.clear()
        while not self.queue.empty():
            self.queue.get_nowait()

    def _on_audio(self, data: bytes) -> None:
        """Mic frame: only whole PCM16 samples of at least 10 ms count. Dropped when paused, oversized, beyond 1.5x real
        time (the budget) or while the server is unreachable; only a valid frame within the budget refreshes the idle time."""
        if self.paused or not MIN_AUDIO_FRAME <= len(data) <= MAX_AUDIO_FRAME or len(data) % 2:
            return
        now = time.monotonic()
        self.tokens = min(AUDIO_BURST_BYTES, self.tokens + (now - self.token_t) * AUDIO_BYTES_PER_S)
        self.token_t = now
        if len(data) > self.tokens:
            return
        self.tokens -= len(data)
        self.last_audio = now
        if not self.connected:
            return
        self.coalesce += data
        if len(self.coalesce) >= MIN_FORWARD_BYTES:
            chunk, self.coalesce = bytes(self.coalesce), bytearray()
            if self.queue.full():
                self.queue.get_nowait()  # drop the oldest audio, never block the client loop
            self.queue.put_nowait(chunk)

    async def _watchdog(self) -> None:
        while True:
            await asyncio.sleep(min(WATCHDOG_INTERVAL_S, IDLE_TIMEOUT_S / 4))
            if not self.paused and time.monotonic() - self.last_audio > IDLE_TIMEOUT_S:
                await self.send({"type": "error", "code": "idle", "message": "no audio received for 60 s"})
                self.end("idle")
                return

    # ---- hub -> Wyoming server -----------------------------------------------------------------
    async def _upstream(self) -> None:
        """Owns the Wyoming connections: connect, run a session, reconnect with backoff; idle while paused."""
        backoff = BACKOFF_START_S
        while True:
            await self.active.wait()
            began = time.monotonic()
            try:
                outcome = await self._session()
            except Exception as exc:  # noqa: BLE001 - connect, framing or protocol failure: reconnect with backoff
                log.debug("wake stream: wyoming connection failed: %s", exc.__class__.__name__)
                outcome = "lost"
            if outcome == "paused":
                continue  # resume gives a fresh connection at once, without a status change
            await self.set_status("unavailable")
            if time.monotonic() - began >= HEALTHY_S:
                backoff = BACKOFF_START_S
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, BACKOFF_MAX_S)

    async def _session(self) -> str:
        """One Wyoming connection. Returns ``"paused"`` or ``"lost"``; raises for connect / protocol failures."""
        host, port = self.svc.target  # type: ignore[misc]
        reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port, limit=MAX_HEADER), CONNECT_TIMEOUT_S)
        tasks: list[asyncio.Task[Any]] = []
        try:
            writer.write(encode_event("detect", {"names": self.svc.names}))
            writer.write(encode_event("audio-start", self._fmt()))
            await asyncio.wait_for(writer.drain(), CONNECT_TIMEOUT_S)
            if self.paused:
                return "paused"
            self._drain()
            self.audio_ms = 0
            self.connected = True
            await self.set_status("ok")
            gen = self.gen
            tasks = [asyncio.create_task(self._read(reader, gen)), asyncio.create_task(self._write(writer)),
                     asyncio.create_task(self.pause_seen.wait())]
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            return "paused" if tasks[2].done() else self._lost(tasks)
        finally:
            self.connected = False
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            writer.close()
            with contextlib.suppress(Exception):
                await asyncio.wait_for(writer.wait_closed(), 2)

    def _lost(self, tasks: list[asyncio.Task[Any]]) -> str:
        for t in tasks[:2]:  # surface a reader / writer failure to the owner instead of an unretrieved task
            if t.done() and not t.cancelled() and t.exception() is not None:
                raise t.exception()  # type: ignore[misc]
        return "lost"

    @staticmethod
    def _fmt() -> dict[str, int]:
        return {"rate": RATE, "width": WIDTH, "channels": CHANNELS}

    async def _write(self, writer: asyncio.StreamWriter) -> None:
        while True:
            chunk = await self.queue.get()
            writer.write(encode_event("audio-chunk", {**self._fmt(), "timestamp": self.audio_ms}, chunk))
            self.audio_ms += len(chunk) * 1000 // (RATE * WIDTH * CHANNELS)
            await asyncio.wait_for(writer.drain(), SEND_TIMEOUT_S)

    async def _read(self, reader: asyncio.StreamReader, gen: int) -> None:
        while True:
            ev = await read_event(reader)
            if ev is None:
                return  # server closed the connection
            if ev[0] == "detection":
                await self._on_detection(ev[1].get("name"), gen)

    async def _on_detection(self, name: Any, gen: int) -> None:
        if gen != self.gen or self.paused:
            return  # late reply of a connection from before a pause
        if not isinstance(name, str) or name not in self.svc.names:
            return
        now = time.monotonic()
        if now - self.last_wake < self.svc.cfg.wakeword_cooldown_s:
            return
        try:
            self.svc.a.live.count_wake(self.credential)  # same hub-wide / per-credential windows as POST /live/wake
        except AssistantError:
            return
        self.last_wake = now
        await self.send({"type": "wake", "name": name})
