"""Scriptable fake of the Gemini Live WebSocket (BidiGenerateContent) for test_assistant_live.py.

Listens on 127.0.0.1 with an ephemeral port; ``url`` is what tests put into ``GEMINI_LIVE_URL``. Each handshake takes the
next entry of ``plan`` (default ``"ok"``):

* ``ok``: answers the setup message with ``setupComplete`` and hands the connection to the test (``accept()``).
* ``hold``: like ``ok`` but answers ``setupComplete`` only after ``release`` is set (``arrived`` tells the test the
  setup message came in).
* ``http<status>`` (e.g. ``http503``, ``http400``): refuses the handshake with that HTTP status.
* ``redirect``: refuses the handshake with HTTP 302 to ``sink_url``; any request that reaches the sink is recorded in
  ``sink_hits`` (headers, lower-cased names).
* ``error``: answers the setup with an error object and closes (1008).
* ``close``: closes right after the setup message.
* ``silent``: never answers the setup (the hub's setup timeout applies).

The test drives an accepted connection with ``send`` / ``close`` / ``abort`` and reads what the hub sent in ``frames``.
Every handshake is recorded in ``conns``, including refused ones. Handler errors go to ``errors``; the fixture fails the
test on them. Every await has a timeout.
"""

from __future__ import annotations

import asyncio
import base64
import json
import time
from typing import Any, Callable

from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed

TIMEOUT = 5.0
PATH = "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"


def _decode(raw: str | bytes) -> Any:
    if isinstance(raw, bytes):
        return raw
    try:
        return json.loads(raw)
    except ValueError:
        return raw  # invalid JSON from the hub is kept as text so the test can assert on it


class Upstream:
    """One handshake as seen by the test (the hub is the client)."""

    def __init__(self, path: str, headers: dict[str, str], mode: str) -> None:
        self.path, self.headers, self.mode = path, headers, mode
        self.setup: dict[str, Any] | None = None  # the "setup" object the hub sent
        self.frames: list[Any] = []  # every frame from the hub, in order: dict, str (invalid JSON) or bytes
        self.closed = asyncio.Event()
        self.close_code: int | None = None
        self._ws: ServerConnection | None = None

    def json_frames(self) -> list[dict[str, Any]]:
        return [f for f in self.frames if isinstance(f, dict)]

    def audio_in(self) -> list[bytes]:
        """Decoded mic audio the hub forwarded (``realtimeInput.audio``), in order."""
        return [base64.b64decode(f["realtimeInput"]["audio"]["data"]) for f in self.json_frames()
                if isinstance(f.get("realtimeInput"), dict) and "audio" in f["realtimeInput"]]

    def text_in(self) -> list[str]:
        return [f["realtimeInput"]["text"] for f in self.json_frames()
                if isinstance(f.get("realtimeInput"), dict) and "text" in f["realtimeInput"]]

    def tool_responses(self) -> list[dict[str, Any]]:
        """Every ``functionResponse`` the hub sent back, in order."""
        return [r for f in self.json_frames() if "toolResponse" in f
                for r in f["toolResponse"]["functionResponses"]]

    async def send(self, msg: dict[str, Any]) -> None:
        assert self._ws is not None
        await asyncio.wait_for(self._ws.send(json.dumps(msg, ensure_ascii=False)), TIMEOUT)

    async def close(self, code: int = 1000) -> None:
        assert self._ws is not None
        await asyncio.wait_for(self._ws.close(code), TIMEOUT)

    def abort(self) -> None:
        """Drop the TCP connection without a close frame."""
        assert self._ws is not None
        self._ws.transport.abort()

    async def wait_for_frame(self, pred: Callable[[dict[str, Any]], bool], timeout: float = TIMEOUT) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while True:
            hit = next((f for f in self.json_frames() if pred(f)), None)
            if hit is not None:
                return hit
            if time.monotonic() >= deadline:
                raise AssertionError(f"timed out after {timeout}s waiting for a hub frame; got {self.json_frames()!r}")
            await asyncio.sleep(0.01)

    async def wait_closed(self, timeout: float = TIMEOUT) -> None:
        await asyncio.wait_for(self.closed.wait(), timeout)


class FakeGeminiLive:
    def __init__(self) -> None:
        self.plan: list[str] = []
        self.conns: list[Upstream] = []  # every handshake, in order
        self.accepted: asyncio.Queue[Upstream] = asyncio.Queue()  # connections that completed setup
        self.arrived: asyncio.Queue[Upstream] = asyncio.Queue()  # connections whose setup message arrived
        self.release = asyncio.Event()  # releases a "hold" setup
        self.errors: list[BaseException] = []
        self.url = ""
        self.sink_url = ""  # redirect target of mode "redirect"
        self.sink_hits: list[dict[str, str]] = []  # every handshake that reached the redirect target
        self._server: Any = None
        self._sink: Any = None
        self._by_ws: dict[ServerConnection, Upstream] = {}

    async def start(self) -> None:
        self._server = await serve(self._handle, "127.0.0.1", 0, process_request=self._process_request)
        port = self._server.sockets[0].getsockname()[1]
        self.url = f"ws://127.0.0.1:{port}{PATH}"
        self._sink = await serve(self._sink_handle, "127.0.0.1", 0, process_request=self._sink_request)
        self.sink_url = f"ws://127.0.0.1:{self._sink.sockets[0].getsockname()[1]}{PATH}"

    async def stop(self) -> None:
        for srv in (self._server, self._sink):
            srv.close()
            await asyncio.wait_for(srv.wait_closed(), TIMEOUT)

    def _sink_request(self, conn: ServerConnection, request: Any) -> None:
        self.sink_hits.append({k.lower(): v for k, v in request.headers.raw_items()})
        return None

    async def _sink_handle(self, ws: ServerConnection) -> None:
        with contextlib.suppress(Exception):  # the hub may send its setup here if it followed the redirect
            await asyncio.wait_for(ws.recv(), TIMEOUT)

    async def accept(self) -> Upstream:
        return await asyncio.wait_for(self.accepted.get(), TIMEOUT)

    async def arrive(self) -> Upstream:
        return await asyncio.wait_for(self.arrived.get(), TIMEOUT)

    def _process_request(self, conn: ServerConnection, request: Any) -> Any:
        mode = self.plan.pop(0) if self.plan else "ok"
        up = Upstream(request.path, {k.lower(): v for k, v in request.headers.raw_items()}, mode)
        self.conns.append(up)
        self._by_ws[conn] = up
        if mode.startswith("http"):
            return conn.respond(int(mode[4:]), "scripted refusal\n")
        if mode == "redirect":
            resp = conn.respond(302, "moved\n")
            resp.headers["Location"] = self.sink_url
            return resp
        return None

    async def _handle(self, ws: ServerConnection) -> None:
        up = self._by_ws[ws]
        up._ws = ws
        try:
            msg = _decode(await asyncio.wait_for(ws.recv(), TIMEOUT))
            up.frames.append(msg)
            up.setup = msg.get("setup") if isinstance(msg, dict) else None
            self.arrived.put_nowait(up)
            if up.mode == "error":
                await ws.send(json.dumps({"error": {"code": 400, "message": "scripted setup rejection"}}))
                await ws.close(1008)
                return
            if up.mode == "close":
                await ws.close(1011)
                return
            if up.mode == "hold":
                await asyncio.wait_for(self.release.wait(), TIMEOUT)
            if up.mode != "silent":
                await ws.send(json.dumps({"setupComplete": {}}))
                self.accepted.put_nowait(up)
            async for raw in ws:
                up.frames.append(_decode(raw))
        except ConnectionClosed as exc:
            up.close_code = exc.rcvd.code if exc.rcvd is not None else None
        except Exception as exc:  # noqa: BLE001 - surfaced by the fixture
            self.errors.append(exc)
        finally:
            up.closed.set()
