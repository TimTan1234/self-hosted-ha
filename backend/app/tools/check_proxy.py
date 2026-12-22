"""Read-only post-deploy check from the backend container through Compose's web service."""

from __future__ import annotations

import asyncio
import json

import httpx
from websockets.asyncio.client import connect

from app.settings import Settings


async def check_proxy(token: str, host: str = "web") -> int:
    async with httpx.AsyncClient(timeout=5, trust_env=False) as client:
        health = (await client.get(f"http://{host}/health")).raise_for_status().json()
    if health.get("ha_auth_failed"):
        raise RuntimeError("HA rejected the configured credentials")
    if health.get("status") != "ok" or health.get("ha_connected") is not True:
        raise RuntimeError("web and backend are live, HA is disconnected")
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    async with connect(f"ws://{host}/ws", additional_headers=headers, origin=f"http://{host}",
                       open_timeout=5, close_timeout=2, proxy=None, max_size=8 * 1024 * 1024) as ws:
        snapshot = json.loads(await asyncio.wait_for(ws.recv(), timeout=8))
    devices = snapshot.get("devices")
    if (snapshot.get("type") != "snapshot" or snapshot.get("ha_connected") is not True
            or not isinstance(snapshot.get("rooms"), list) or not isinstance(devices, dict)
            or len(devices) != health.get("devices") or not devices):
        raise RuntimeError("expected a fresh, connected snapshot matching /health")
    return len(devices)


def main() -> None:
    try:
        settings = Settings.load()
        token = next(iter(settings.token_map()), "")
        if settings.auth_enabled and not token:
            raise RuntimeError("no static API token available, check the paired browser manually")
        count = asyncio.run(check_proxy(token))
    except RuntimeError as exc:
        raise SystemExit(f"Check failed: {exc}") from None
    except Exception as exc:
        # Do not print HTTP headers, server bodies, environment or credentials.
        raise SystemExit(f"Check failed: {type(exc).__name__}") from None
    print(f"OK: web /health, ha_connected=true, fresh /ws snapshot with {count} devices")


if __name__ == "__main__":
    main()
