"""Request body cap for JSON API routes (everything under /api except the wallpaper and assistant voice uploads)."""

from __future__ import annotations

import json

from starlette.types import ASGIApp, Message, Receive, Scope, Send

MAX_JSON_BODY = 1024 * 1024


class BodyLimitMiddleware:
    def __init__(self, app: ASGIApp, max_bytes: int = MAX_JSON_BODY) -> None:
        self.app, self.max_bytes = app, max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        if scope["type"] != "http" or not path.startswith("/api") or (scope["method"] == "POST" and path in {"/api/wallpapers", "/api/assistant/voice"}):
            await self.app(scope, receive, send)
            return
        headers = dict(scope["headers"])
        declared = headers.get(b"content-length", b"")
        if declared.isdigit() and int(declared) > self.max_bytes:
            await self._reject(send)
            return
        chunks: list[Message] = []
        seen = 0
        while True:  # buffer up to the cap, so an oversized body gets a clean 413
            msg = await receive()
            chunks.append(msg)
            if msg["type"] != "http.request":
                break  # http.disconnect
            seen += len(msg.get("body", b""))
            if seen > self.max_bytes:
                await self._reject(send)
                return
            if not msg.get("more_body", False):
                break
        replay = iter(chunks)

        async def replaying_receive() -> Message:
            return next(replay, None) or await receive()

        await self.app(scope, replaying_receive, send)

    async def _reject(self, send: Send) -> None:
        body = json.dumps({"detail": f"request body larger than {self.max_bytes} bytes"}).encode()
        await send({"type": "http.response.start", "status": 413,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})
