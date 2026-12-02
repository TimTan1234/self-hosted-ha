"""In-process fake of the Feyree EV charger service (/workspace/feyree-ev-charger) for driver tests.

Mirrors the parts the backend driver (app/drivers/feyree.py, backend/README.md) uses:

* ``WS /ws`` with ``Authorization: Bearer <token>`` or, without a Bearer header, ``?token=<token>`` (the rule of the
  service's ``token_is_valid``: the header wins when present, a wrong one is not retried with the query): first a
  ``snapshot`` ``{"data": {"state", "vehicle"}}``, then ``state``, ``vehicle`` and ``log`` events pushed by the test.
  A wrong token is refused before accept (HTTP 403 at the handshake, as the real service closes with 4401 before accept).
* REST with ``Authorization: Bearer <token>``: ``POST /api/charge/start|stop``,
  ``POST /api/charge/current {amps}``, ``POST /api/charge/schedule {delay_minutes}``,
  ``DELETE /api/charge/schedule``, ``POST /api/charge/duration-limit {hours}``,
  ``PUT /api/vehicle/target {target_soc}``. Every request is recorded; REST replies ``{"result": "ok"}``.

Test hooks (on the ``FakeCharger`` instance): ``fail_next`` (force a status; ``None`` method/path = any request),
``clear_failures``, ``push_state``, ``push_vehicle``, ``push_log``, ``drop_ws`` (close all sockets), ``accepting``
(``False``: refuse handshakes), ``ws_attempts``.
Runs under uvicorn on 127.0.0.1 with an ephemeral port; ``start()`` / ``stop()`` are awaited.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import socket
import time
from dataclasses import dataclass
from typing import Any

import uvicorn
from fastapi import FastAPI, HTTPException, Request, Response, WebSocket

from support import wait_until

CHARGER_TOKEN = "feyree-test-token"

REST_ROUTES: tuple[tuple[str, str], ...] = (
    ("POST", "/api/charge/start"),
    ("POST", "/api/charge/stop"),
    ("POST", "/api/charge/current"),
    ("POST", "/api/charge/schedule"),
    ("DELETE", "/api/charge/schedule"),
    ("POST", "/api/charge/duration-limit"),
    ("PUT", "/api/vehicle/target"),
)


def initial_state() -> dict[str, Any]:
    return {
        "status": "plugged_in", "connected": True, "power_kw": 0.0, "voltage_v": 230.0,
        "current_a": 0, "current_limit_a": 16, "temperature_c": 31.0, "session_energy_kwh": 0.0,
        "total_energy_kwh": 120.5, "charge_duration_s": 0,
        "schedule": {"active": False, "start_at": None, "source": None}, "faults": [], "warnings": [],
    }


def initial_vehicle() -> dict[str, Any]:
    return {"enabled": True, "reading": {"soc": 62, "range_km": 210, "charging": "not_charging"}, "target_soc": 80}


@dataclass
class Recorded:
    method: str
    path: str
    body: Any  # parsed JSON; None when the request had no body
    authorized: bool


@dataclass
class _Held:
    method: str
    path: str
    seconds: float
    remaining: int


@dataclass
class _Forced:
    method: str | None  # None: any method / any path
    path: str | None
    status: int
    detail: str
    remaining: int | None  # None = until cleared


@dataclass
class _Text:
    method: str
    path: str
    body: str
    remaining: int


class FakeCharger:
    def __init__(self, token: str = CHARGER_TOKEN) -> None:
        self.token = token
        self.state = initial_state()
        self.vehicle = initial_vehicle()
        self.requests: list[Recorded] = []
        self.ws_attempts: list[tuple[float, bool]] = []  # (time.monotonic(), accepted) per handshake
        self.http_url = ""
        self._forced: list[_Forced] = []
        self._text: list[_Text] = []
        self._held: list[_Held] = []
        self.send_snapshot = True  # False: accept the WebSocket but never send a snapshot
        self.accepting = True  # False: refuse WebSocket handshakes (HTTP 403), as a charger service that is down
        self._queues: set[asyncio.Queue[str | None]] = set()
        self._server: uvicorn.Server | None = None
        self._task: asyncio.Task[None] | None = None
        self._sock: socket.socket | None = None
        self.app = self._build_app()

    # ------------------------------------------------------------------ server
    def _build_app(self) -> FastAPI:
        app = FastAPI()

        def make_endpoint(method: str, path: str):
            async def endpoint(request: Request) -> dict[str, str]:
                raw = await request.body()
                authorized = request.headers.get("authorization") == f"Bearer {self.token}"
                self.requests.append(Recorded(method, path, json.loads(raw) if raw else None, authorized))
                if not authorized:
                    raise HTTPException(401, detail="invalid or missing API token")
                await self._hold(method, path)
                self._raise_forced(method, path)
                for text in self._text:
                    if (text.method, text.path) == (method, path):
                        text.remaining -= 1
                        if text.remaining <= 0:
                            self._text.remove(text)
                        return Response(text.body, media_type="text/plain")
                return {"result": "ok"}

            return endpoint

        for method, path in REST_ROUTES:
            app.add_api_route(path, make_endpoint(method, path), methods=[method])

        @app.websocket("/ws")
        async def ws_endpoint(ws: WebSocket) -> None:
            auth = ws.headers.get("authorization", "")
            supplied = auth[7:] if auth.lower().startswith("bearer ") else ws.query_params.get("token", "")
            accepted = supplied == self.token and self.accepting
            self.ws_attempts.append((time.monotonic(), accepted))
            if not accepted:
                await ws.close(code=4401)  # before accept: the client sees HTTP 403
                return
            await ws.accept()
            queue: asyncio.Queue[str | None] = asyncio.Queue()
            self._queues.add(queue)
            if self.send_snapshot:
                queue.put_nowait(json.dumps({"type": "snapshot", "data": {"state": self.state, "vehicle": self.vehicle}}))

            async def sender() -> None:
                while (msg := await queue.get()) is not None:
                    await ws.send_text(msg)

            async def receiver() -> None:  # the driver sends nothing; this returns when the client leaves
                while True:
                    await ws.receive_text()

            tasks = [asyncio.ensure_future(sender()), asyncio.ensure_future(receiver())]
            try:
                await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            finally:
                self._queues.discard(queue)
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

        return app

    async def start(self, port: int = 0) -> None:
        self._sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._sock.bind(("127.0.0.1", port))
        self._sock.listen(128)
        port = self._sock.getsockname()[1]
        self._server = uvicorn.Server(uvicorn.Config(self.app, lifespan="off", log_level="warning", access_log=False))
        self._server.capture_signals = contextlib.nullcontext  # SIGINT belongs to the host process (dev stack / pytest)
        self._task = asyncio.get_running_loop().create_task(self._server.serve(sockets=[self._sock]))
        await wait_until(lambda: self._server is not None and self._server.started, timeout=5, message="fake charger up")
        self.http_url = f"http://127.0.0.1:{port}"

    async def stop(self) -> None:
        if self._server is None:
            return
        server, task, sock = self._server, self._task, self._sock
        self._server = self._task = self._sock = None
        server.should_exit = True
        await asyncio.wait_for(task, 10)
        if sock is not None:
            sock.close()

    # ------------------------------------------------------------------ test hooks
    def fail_next(self, method: str, path: str, status: int, detail: str = "simulated", *, times: int | None = 1) -> None:
        """Answer the next ``times`` requests to ``method path`` with ``status`` (``None``: until cleared)."""
        self._forced.append(_Forced(method, path, status, detail, times))

    def clear_failures(self) -> None:
        self._forced.clear()

    def reply_text_next(self, method: str, path: str, body: str, *, times: int = 1) -> None:
        """Answer the next ``times`` requests to ``method path`` with HTTP 200 and a plain-text (non-JSON) body."""
        self._text.append(_Text(method, path, body, times))

    def delay_next(self, method: str, path: str, seconds: float, *, times: int = 1) -> None:
        """Hold the next ``times`` replies to ``method path`` for ``seconds`` before answering."""
        self._held.append(_Held(method, path, seconds, times))

    async def _hold(self, method: str, path: str) -> None:
        for held in self._held:
            if (held.method, held.path) == (method, path):
                held.remaining -= 1
                if held.remaining <= 0:
                    self._held.remove(held)
                await asyncio.sleep(held.seconds)
                return

    def _raise_forced(self, method: str, path: str) -> None:
        for forced in self._forced:
            if forced.method in (None, method) and forced.path in (None, path):
                if forced.remaining is not None:
                    forced.remaining -= 1
                    if forced.remaining <= 0:
                        self._forced.remove(forced)
                raise HTTPException(forced.status, detail=forced.detail)

    def _broadcast(self, message: dict[str, Any]) -> None:
        text = json.dumps(message)
        for queue in list(self._queues):
            queue.put_nowait(text)

    def push_state(self, **changes: Any) -> None:
        """Change charger state fields and push a ``state`` event with the full state."""
        self.state.update(changes)
        self._broadcast({"type": "state", "data": dict(self.state)})

    def push_vehicle(self, **changes: Any) -> None:
        """Change vehicle fields (``reading`` replaces the whole reading) and push a ``vehicle`` event."""
        self.vehicle.update(changes)
        self._broadcast({"type": "vehicle", "data": dict(self.vehicle)})

    def push_log(self, message: str) -> None:
        self._broadcast({"type": "log", "data": {"message": message}})

    def drop_ws(self) -> None:
        """Close every WebSocket (the charger restarting)."""
        for queue in list(self._queues):
            queue.put_nowait(None)

    def recorded(self, method: str | None = None, path: str | None = None) -> list[Recorded]:
        return [r for r in self.requests if (method is None or r.method == method) and (path is None or r.path == path)]
