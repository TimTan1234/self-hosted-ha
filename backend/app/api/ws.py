"""Frontend WebSocket ``/ws`` (PLAN.md 7.2).

server -> client: snapshot (first message), device_update, connection, activity, scenes, schedules, action_result
client -> server: action {request_id, alias, action, params}, ping
Auth: ``Authorization: Bearer`` header or ``?token=``; unauthenticated connections are
rejected before the handshake completes (HTTP 403).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from typing import Any

from fastapi import APIRouter, WebSocket
from starlette.websockets import WebSocketDisconnect, WebSocketState

from app.services import Services

log = logging.getLogger(__name__)
router = APIRouter()

QUEUE_SIZE = 512


class WSHub:
    """Fan-out of bus events to connected frontend clients."""

    def __init__(self, services: Services) -> None:
        self.s = services
        self._clients: set[asyncio.Queue[dict[str, Any]]] = set()
        self._unsubs: list[Any] = []

    def attach(self) -> None:
        bus = self.s.bus
        self._unsubs = [
            bus.subscribe("device_update", lambda p: self.broadcast({"type": "device_update", "alias": p["alias"], "state": p["state"]})),
            bus.subscribe("connection", lambda p: self.broadcast({"type": "connection", "ha_connected": p["ha_connected"]})),
            bus.subscribe("activity", lambda p: self.broadcast({"type": "activity", "item": p["item"]})),
            bus.subscribe("kiosk", lambda p: self.broadcast({"type": "kiosk", "room": p["room"], "layout": p["layout"]})),
            bus.subscribe("scenes", lambda p: self.broadcast({"type": "scenes", "scenes": p["scenes"]})),
            bus.subscribe("schedules", lambda p: self.broadcast({"type": "schedules", "schedules": p["schedules"]})),
            bus.subscribe("automation", lambda p: self.broadcast({"type": "automation", **p})),
        ]

    def detach(self) -> None:
        for u in self._unsubs:
            u()
        self._unsubs = []

    def snapshot(self) -> dict[str, Any]:
        return {
            "type": "snapshot",
            "devices": self.s.store.device_states(),
            "rooms": self.s.mapper.rooms_list(),
            "ha_connected": bool(self.s.store.ha_connected),
            "scenes": [sc.model_dump() for sc in self.s.scenes],
            "schedules": self.s.schedules.list() if self.s.schedules is not None else [],
            "kiosk_layouts": self.s.kiosk.snapshot() if self.s.kiosk is not None else {},
        }

    def add(self) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(QUEUE_SIZE)
        q.put_nowait(self.snapshot())  # snapshot first; registered in the same tick -> no gap
        self._clients.add(q)
        return q

    def remove(self, q: asyncio.Queue[dict[str, Any]]) -> None:
        self._clients.discard(q)

    @property
    def client_count(self) -> int:
        return len(self._clients)

    def broadcast(self, message: dict[str, Any]) -> None:
        for q in list(self._clients):
            self._put(q, message)

    def _put(self, q: asyncio.Queue[dict[str, Any]], message: dict[str, Any]) -> None:
        try:
            q.put_nowait(message)
        except asyncio.QueueFull:
            # slow client: drop its backlog and resync with a fresh snapshot
            while not q.empty():
                q.get_nowait()
            q.put_nowait(self.snapshot())

    def send_to(self, q: asyncio.Queue[dict[str, Any]], message: dict[str, Any]) -> None:
        if q in self._clients:
            self._put(q, message)


async def _sender(ws: WebSocket, q: asyncio.Queue[dict[str, Any]]) -> None:
    try:
        while True:
            msg = await q.get()
            await ws.send_text(json.dumps(msg, ensure_ascii=False))
    except (WebSocketDisconnect, RuntimeError):
        return


@router.websocket("/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    s: Services = ws.app.state.services
    principal = s.auth.authenticate(ws)
    if principal is None:
        await ws.close(code=4401)  # before accept -> HTTP 403
        return
    await ws.accept()
    hub: WSHub = s.hub
    q = hub.add()
    sender = asyncio.create_task(_sender(ws, q))
    tasks: set[asyncio.Task[None]] = set()

    async def run_action(req: dict[str, Any]) -> None:
        rid = req.get("request_id")
        try:
            params = req.get("params")
            if params is None:
                params = {}
            if not isinstance(params, dict):
                raise ValueError("params must be an object")
            result = await s.actions.execute(
                str(req.get("alias", "")), str(req.get("action", "")), params, source=f"user:{principal.name}"
            )
            out = {"type": "action_result", "request_id": rid, "ok": result.ok, "error": result.error, "message": result.message, "superseded": result.superseded}
        except ValueError as exc:
            out = {"type": "action_result", "request_id": rid, "ok": False, "error": "invalid_params", "message": str(exc)}
        except Exception as exc:  # noqa: BLE001
            log.exception("ws action failed")
            out = {"type": "action_result", "request_id": rid, "ok": False, "error": "internal", "message": str(exc)}
        hub.send_to(q, out)

    try:
        while True:
            text = await ws.receive_text()
            try:
                msg = json.loads(text)
                if not isinstance(msg, dict):
                    raise ValueError
            except ValueError:
                hub.send_to(q, {"type": "error", "error": "invalid_message"})
                continue
            mtype = msg.get("type")
            if mtype == "action":
                task = asyncio.create_task(run_action(msg))
                tasks.add(task)
                task.add_done_callback(tasks.discard)
            elif mtype == "ping":
                hub.send_to(q, {"type": "pong"})
            else:
                hub.send_to(q, {"type": "error", "error": "unknown_message_type", "request_id": msg.get("request_id")})
    except WebSocketDisconnect:
        pass
    finally:
        hub.remove(q)
        sender.cancel()
        for t in tasks:
            t.cancel()
        await asyncio.gather(sender, *tasks, return_exceptions=True)
        if ws.client_state == WebSocketState.CONNECTED:
            with contextlib.suppress(Exception):
                await ws.close()
