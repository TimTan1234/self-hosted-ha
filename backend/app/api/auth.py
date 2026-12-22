"""Static admin tokens, issued device tokens and optional Tailscale identity."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import secrets
import unicodedata
from dataclasses import dataclass
from ipaddress import ip_address
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from starlette.requests import HTTPConnection
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.db import Database


@dataclass(frozen=True)
class Principal:
    """``name``: token name, shown in origins and logs (not unique for device tokens). ``person``: display name behind a personal
    device token, None = household; never authorization. ``key``: stable identity for conversations, busy guard, Live device
    replacement and wake budgets (``dev:<id>``, ``static:<name>``, ``ts:<login>``, ``anonymous``)."""

    name: str
    person: str | None = None
    key: str = ""

    def __post_init__(self) -> None:
        if not self.key:
            object.__setattr__(self, "key", self.name)

    @property
    def label(self) -> str:
        """What the assistant origin shows: ``ai:<label>``."""
        return self.person or self.name


def token_digest(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def device_token_name(name: str) -> str:
    name = name.strip()
    if not 1 <= len(name) <= 100 or not name.isprintable():
        raise ValueError("name must contain 1–100 printable characters")
    return name


def _person_char_ok(ch: str) -> bool:
    return ch in " -_." or unicodedata.category(ch)[0] in "LN"


def clean_person(value: str) -> str:
    """The person label reduced to letters, digits (any script, CJK included), space, ``-``, ``_`` and ``.``; at most 32 chars."""
    return "".join(ch for ch in value if _person_char_ok(ch)).strip()[:32]


def person_name(value: str) -> str:
    value = value.strip()
    if not 1 <= len(value) <= 32 or not all(_person_char_ok(ch) for ch in value):
        raise ValueError("person must be 1–32 characters: letters, digits, spaces, - _ .")
    return value


async def issue_device_token(db: Database, name: str, person: str | None = None) -> dict[str, Any]:
    name = device_token_name(name)
    person = None if person is None else person_name(person)
    token = secrets.token_urlsafe(32)
    metadata = await db.create_device_token(name, token_digest(token), person)
    return {**metadata, "token": token}


class Authenticator:
    def __init__(
        self,
        tokens: dict[str, str],
        enabled: bool = True,
        *,
        db: Database | None = None,
        tailscale_auth_enabled: bool = False,
        tailscale_trusted_proxies: str = "",
    ) -> None:
        self.enabled = enabled
        self._db = db
        self._sockets: dict[int, set[asyncio.Event]] = {}
        self._tokens = {token_digest(token): name for token, name in tokens.items()}
        self._trusted_proxies = {
            ip_address(peer.strip())
            for peer in tailscale_trusted_proxies.split(",") if peer.strip()
        } if tailscale_auth_enabled else set()

    async def revoke(self, token_id: int) -> bool:
        if self._db is None or not await self._db.revoke_device_token(token_id):
            return False
        for stop in self._sockets.get(token_id, ()):
            stop.set()
        return True

    def verify_admin(self, token: str | None) -> Principal | None:
        if not token:
            return None
        digest = token_digest(token)
        found = None
        for known, name in self._tokens.items():
            if hmac.compare_digest(known, digest):
                found = Principal(name, None, f"static:{name}")
        return found

    def verify(self, token: str | None) -> Principal | None:
        return self.verify_admin(token) if self.enabled else Principal("anonymous", None, "anonymous")

    def authenticate(self, conn: HTTPConnection) -> Principal | None:
        # The existing WebSocket endpoint reads the result of asynchronous handshake auth here.
        return conn.scope.get("hub_ws_principal")

    async def authenticate_request(self, conn: HTTPConnection) -> Principal | None:
        token = extract_token(conn)
        principal = self.verify(token)
        if principal is not None:
            return principal
        if token and self._db is not None:
            digest = token_digest(token)
            match = None
            for token_id, known in await self._db.active_device_token_hashes():
                if hmac.compare_digest(known, digest):
                    match = token_id
            if match is not None:
                used = await self._db.use_device_token(match)
                if used is not None:
                    return Principal(used[0], used[1], f"dev:{match}")
            return None
        if not token and self._trusted_proxies and conn.client is not None:
            try:
                peer = ip_address(conn.client.host)
            except ValueError:
                return None
            logins = conn.headers.getlist("tailscale-user-login")
            if peer in self._trusted_proxies and len(logins) == 1:
                login = logins[0].strip()
                if login and login.isprintable():
                    return Principal(login, None, f"ts:{login}")
        return None


class WebSocketAuthMiddleware:
    def __init__(self, app: ASGIApp, auth: Authenticator) -> None:
        self.app = app
        self.auth = auth

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "websocket":
            return await self.app(scope, receive, send)
        principal = await self.auth.authenticate_request(HTTPConnection(scope))
        scope["hub_ws_principal"] = principal
        if not principal or not principal.key.startswith("dev:"):
            return await self.app(scope, receive, send)

        token_id = int(principal.key[4:])
        stop = asyncio.Event()
        sockets = self.auth._sockets.setdefault(token_id, set())
        sockets.add(stop)
        db = self.auth._db
        assert db is not None

        async def send_if_active(message):
            if not stop.is_set():
                await send(message)

        async def receive_if_active():
            message = await receive()
            if stop.is_set():
                return {"type": "websocket.disconnect", "code": 4401}
            return message

        async def watch_revocation():
            while not stop.is_set():
                try:
                    await asyncio.wait_for(stop.wait(), 15)
                except TimeoutError:  # CLI revocations happen in a different process.
                    if not await db.device_token_active(token_id):
                        stop.set()

        tasks = []
        try:
            # Cover a revoke racing with handshake authentication before registration.
            if not await db.device_token_active(token_id) or stop.is_set():
                await send({"type": "websocket.close", "code": 4401})
                return
            session = asyncio.create_task(self.app(scope, receive_if_active, send_if_active))
            watcher = asyncio.create_task(watch_revocation())
            tasks = [session, watcher]
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            if stop.is_set():
                await send({"type": "websocket.close", "code": 4401})
            elif session in done:
                await session
            else:
                await watcher
        finally:
            sockets.discard(stop)
            if not sockets:
                self.auth._sockets.pop(token_id, None)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


def bearer_token(conn: HTTPConnection) -> str | None:
    header = conn.headers.get("authorization", "")
    scheme, _, value = header.partition(" ")
    if scheme.lower() == "bearer":
        return value.strip() or None
    return None


def extract_token(conn: HTTPConnection) -> str | None:
    return bearer_token(conn) or conn.query_params.get("token")


def unauthorized() -> HTTPException:
    return HTTPException(
        status.HTTP_401_UNAUTHORIZED,
        detail="invalid or missing token",
        headers={"WWW-Authenticate": "Bearer"},
    )


async def require_auth(conn: HTTPConnection) -> Principal:
    principal = await conn.app.state.services.auth.authenticate_request(conn)
    if principal is None:
        raise unauthorized()
    return principal


async def require_admin(conn: HTTPConnection) -> Principal:
    auth = conn.app.state.services.auth
    principal = auth.verify_admin(bearer_token(conn))
    if principal is not None:
        return principal
    if auth.enabled and await auth.authenticate_request(conn) is None:
        raise unauthorized()
    raise HTTPException(status.HTTP_403_FORBIDDEN, detail="admin bearer token required")


class CredentialLogFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        # Protocol debug logs can include entire requests or WebSocket frames.
        if record.levelno < logging.INFO:
            return False
        if record.name in {"uvicorn.access", "uvicorn.error"} and isinstance(record.args, tuple):
            record.args = tuple(
                arg.partition("?")[0] if isinstance(arg, str) and arg.startswith("/") else arg
                for arg in record.args
            )
        return True


def protect_credential_logs() -> None:
    for name in ("uvicorn.access", "uvicorn.error", "uvicorn.asgi", "websockets.client", "websockets.server"):
        logger = logging.getLogger(name)
        if not any(isinstance(existing, CredentialLogFilter) for existing in logger.filters):
            logger.addFilter(CredentialLogFilter())


metrics_router = APIRouter(dependencies=[Depends(require_admin)])


@metrics_router.get("/api/metrics")
async def metrics(conn: HTTPConnection) -> dict[str, Any]:
    services = conn.app.state.services
    client = services.client
    calls_total = getattr(client, "calls_total", 0)
    calls_failed = getattr(client, "calls_failed", 0)
    return {
        "ha_disconnects": getattr(client, "disconnect_count", 0),
        "calls_total": calls_total,
        "calls_failed": calls_failed,
        "call_failure_rate": calls_failed / calls_total if calls_total else 0.0,
        "rule_durations": await services.db.rule_durations(),
    }
