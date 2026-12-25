"""Frontend WebSocket ``/ws`` (PLAN.md 7.2).

server -> client: snapshot (first message), device_update, device_added {alias, state}, device_removed {alias},
discovery {count, candidates} (new-device candidates changed; also ``discovery`` in the snapshot), connection, activity,
scenes, schedules, action_result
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

from urllib.parse import urlsplit

from fastapi import APIRouter, WebSocket
from starlette.websockets import WebSocketDisconnect, WebSocketState

from app.api.auth import extract_token
from app.services import Services

log = logging.getLogger(__name__)
router = APIRouter()

QUEUE_SIZE = 512
SEND_TIMEOUT_S = 10.0
MAX_INFLIGHT_ACTIONS = 32


class WSHub:
    """Fan-out of bus events to connected frontend clients."""

    def __init__(self, services: Services) -> None:
        self.s = services
        self._clients: set[asyncio.Queue[dict[str, Any]]] = set()
        self._admins: set[asyncio.Queue[dict[str, Any]]] = set()  # clients that may see device discovery
        self._unsubs: list[Any] = []

    def attach(self) -> None:
        bus = self.s.bus
        self._unsubs = [
            bus.subscribe("device_update", lambda p: self.broadcast({"type": "device_update", "alias": p["alias"], "state": p["state"]})),
            bus.subscribe("device_added", lambda p: self.broadcast({"type": "device_added", "alias": p["alias"], "state": p["state"]})),
            bus.subscribe("device_removed", lambda p: self.broadcast({"type": "device_removed", "alias": p["alias"]})),
            bus.subscribe("discovery", lambda p: self.broadcast({"type": "discovery", **p}, admin_only=True)),
            bus.subscribe("connection", lambda p: self.broadcast({"type": "connection", "ha_connected": p["ha_connected"]})),
            bus.subscribe("activity", lambda p: self.broadcast({"type": "activity", "item": p["item"]})),
            bus.subscribe("kiosk", lambda p: self.broadcast({"type": "kiosk", "room": p["room"], "layout": p["layout"]})),
            bus.subscribe("scenes", lambda p: self.broadcast({"type": "scenes", "scenes": p["scenes"]})),
            bus.subscribe("countdowns", lambda p: self.broadcast({"type": "countdowns", **p})),
            bus.subscribe("schedules", lambda p: self.broadcast({"type": "schedules", "schedules": p["schedules"]})),
            bus.subscribe("automation", lambda p: self.broadcast({"type": "automation", **p})),
            bus.subscribe("assistant_wake", lambda p: self.broadcast({"type": "assistant.wake", **p})),
            bus.subscribe("assistant_pending", lambda p: self.broadcast({"type": "assistant_pending", **p})),
            bus.subscribe("assistant_suggestions", lambda p: self.broadcast({"type": "assistant_suggestions", **p})),
        ]

    def detach(self) -> None:
        for u in self._unsubs:
            u()
        self._unsubs = []

    def snapshot(self, admin: bool = False) -> dict[str, Any]:
        snap = {
            "type": "snapshot",
            "devices": self.s.store.device_states(),
            "rooms": self.s.mapper.rooms_list(),
            "ha_connected": bool(self.s.store.ha_connected),
            "scenes": self.s.scene_service.list() if self.s.scene_service else [sc.model_dump() for sc in self.s.scenes],
            "schedules": self.s.schedules.list() if self.s.schedules is not None else [],
            "countdowns": self.s.schedules.countdowns.list() if self.s.schedules is not None else [],
            "kiosk_layouts": self.s.kiosk.snapshot() if self.s.kiosk is not None else {},
        }
        if admin:  # candidates are admin-only
            snap["discovery"] = self.s.discovery.payload() if self.s.discovery is not None else {"count": 0, "total": 0, "candidates": []}
        return snap

    def add(self, admin: bool = False) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(QUEUE_SIZE)
        q.put_nowait(self.snapshot(admin))  # snapshot first; registered in the same tick -> no gap
        self._clients.add(q)
        if admin:
            self._admins.add(q)
        return q

    def remove(self, q: asyncio.Queue[dict[str, Any]]) -> None:
        self._clients.discard(q)
        self._admins.discard(q)

    @property
    def client_count(self) -> int:
        return len(self._clients)

    def broadcast(self, message: dict[str, Any], *, admin_only: bool = False) -> None:
        for q in list(self._admins if admin_only else self._clients):
            self._put(q, message)

    def _put(self, q: asyncio.Queue[dict[str, Any]], message: dict[str, Any]) -> None:
        try:
            q.put_nowait(message)
        except asyncio.QueueFull:
            # slow client: drop its backlog and resync with a fresh snapshot
            while not q.empty():
                q.get_nowait()
            q.put_nowait(self.snapshot(q in self._admins))

    def send_to(self, q: asyncio.Queue[dict[str, Any]], message: dict[str, Any]) -> None:
        if q in self._clients:
            self._put(q, message)


def origin_ok(ws: WebSocket, s: Services) -> bool:
    """Cross-site WebSocket hijacking guard. A browser Origin must be this hub's own host (Host / X-Forwarded-Host, which
    nginx sets to the client-visible host:port) or listed in ALLOWED_ORIGINS. Without an Origin header (non-browser client)
    an explicit token (Authorization header or ?token=) is required, so an ambient identity (Tailscale) alone is not enough;
    the only exception is a hub running with AUTH_ENABLED=false."""
    origin = ws.headers.get("origin")
    if origin is None:
        return bool(extract_token(ws)) or not s.auth.enabled
    try:
        o = urlsplit(origin)
    except ValueError:
        return False
    if not o.scheme or not o.netloc:
        return False
    allowed = {x.strip().rstrip("/").lower() for x in s.settings.allowed_origins.split(",") if x.strip()}
    if f"{o.scheme}://{o.netloc}".lower() in allowed:
        return True
    hosts = {h.split(",")[0].strip().lower() for h in (ws.headers.get("host"), ws.headers.get("x-forwarded-host")) if h}
    return o.netloc.lower() in hosts


async def _sender(ws: WebSocket, q: asyncio.Queue[dict[str, Any]]) -> None:
    try:
        while True:
            msg = await q.get()
            await asyncio.wait_for(ws.send_text(json.dumps(msg, ensure_ascii=False)), SEND_TIMEOUT_S)
    except (WebSocketDisconnect, RuntimeError, TimeoutError):
        return


@router.websocket("/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    s: Services = ws.app.state.services
    principal = s.auth.authenticate(ws)
    if principal is None or not origin_ok(ws, s):
        await ws.close(code=4401)  # before accept -> HTTP 403
        return
    await ws.accept()
    hub: WSHub = s.hub
    q = hub.add(admin=s.auth.verify_admin(extract_token(ws)) is not None)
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

    async def _receiver() -> None:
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
                    if len(tasks) >= MAX_INFLIGHT_ACTIONS:
                        hub.send_to(q, {
                            "type": "action_result",
                            "request_id": msg.get("request_id"),
                            "ok": False,
                            "error": "rate_limited",
                            "message": "操作过于频繁，请稍后再试",
                        })
                        continue
                    task = asyncio.create_task(run_action(msg))
                    tasks.add(task)
                    task.add_done_callback(tasks.discard)
                elif mtype == "ping":
                    hub.send_to(q, {"type": "pong"})
                else:
                    hub.send_to(q, {"type": "error", "error": "unknown_message_type", "request_id": msg.get("request_id")})
        except WebSocketDisconnect:
            return

    receiver = asyncio.create_task(_receiver())
    try:
        done, pending = await asyncio.wait({receiver, sender}, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        for task in done:
            if not task.cancelled():
                task.result()
    finally:
        hub.remove(q)
        receiver.cancel()
        sender.cancel()
        for t in tasks:
            t.cancel()
        await asyncio.gather(receiver, sender, *tasks, return_exceptions=True)
        if ws.client_state == WebSocketState.CONNECTED:
            with contextlib.suppress(Exception):
                await ws.close()


@router.websocket("/ws/assistant/live")
async def live_endpoint(ws: WebSocket) -> None:
    """Real-time voice proxy to Gemini Live (protocol: README, "Live voice")."""
    s: Services = ws.app.state.services
    principal = s.auth.authenticate(ws)
    if principal is None or not origin_ok(ws, s):
        await ws.close(code=4401)  # before accept -> HTTP 403
        return
    await ws.accept()
    await s.assistant.live.run(ws, principal.key, principal.person, principal.label)


@router.websocket("/ws/assistant/wake")
async def wake_endpoint(ws: WebSocket) -> None:
    """Mic audio to the openWakeWord server, ``wake`` messages back (protocol: README, "Wake word (openWakeWord)")."""
    s: Services = ws.app.state.services
    principal = s.auth.authenticate(ws)
    if principal is None or not origin_ok(ws, s):
        await ws.close(code=4401)  # before accept -> HTTP 403
        return
    await s.assistant.wakeword.serve(ws, principal.key)  # reserves a slot before the upgrade is accepted
