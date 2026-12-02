"""The dev stack's backend wiring against FakeHA, using the real config/ folder.

Checks that every device in config/devices.yaml is backed by an entity the fake seeds, so the
frontend sees every alias available (and that the history endpoint works on the real config).
"""

from __future__ import annotations

import asyncio

import httpx
import pytest
import pytest_asyncio
import yaml

from dev_stack import DEV_TOKEN, REPO_CONFIG_DIR, build_app
from fake_ha import FakeHA
from support import wait_until

pytestmark = pytest.mark.asyncio

TIMEOUT = 5.0


@pytest_asyncio.fixture(loop_scope="function")
async def dev_client():
    fake = FakeHA()  # no simulation: the assertions must not depend on timing
    await fake.start()
    try:
        app = build_app(fake.http_url)  # :memory: activity log, real config/
        async with app.router.lifespan_context(app):
            store = app.state.services.store
            await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="HA sync")
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
                yield http
    finally:
        await asyncio.wait_for(fake.stop(), TIMEOUT)
    assert fake.errors == []


def _configured_aliases() -> set[str]:
    data = yaml.safe_load((REPO_CONFIG_DIR / "devices.yaml").read_text(encoding="utf-8"))
    return set(data["devices"])


async def test_every_configured_device_is_available(dev_client):
    r = await dev_client.get("/api/devices", headers={"Authorization": f"Bearer {DEV_TOKEN}"})
    assert r.status_code == 200
    devices = r.json()
    assert set(devices) == _configured_aliases()
    unavailable = sorted(alias for alias, dev in devices.items() if dev["available"] is not True)
    assert unavailable == []


async def test_history_works_on_the_real_config(dev_client):
    r = await dev_client.get(
        "/api/devices/outdoor.temp/history", params={"hours": 24}, headers={"Authorization": f"Bearer {DEV_TOKEN}"}
    )
    assert r.status_code == 200
    points = r.json()["points"]
    assert len(points) >= 90
    assert all({"t", "v"} <= set(p) for p in points)


async def test_dev_token_is_the_only_frontend_token(dev_client):
    r = await dev_client.get("/api/rooms", headers={"Authorization": "Bearer dev-token-wrong"})
    assert r.status_code == 401
    r = await dev_client.get("/api/rooms", headers={"Authorization": f"Bearer {DEV_TOKEN}"})
    assert r.status_code == 200
    assert [room["id"] for room in r.json()] == ["living_room", "bedroom", "kitchen", "outdoor"]
