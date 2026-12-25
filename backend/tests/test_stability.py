"""Regression tests for Track A/B stability fixes."""

from __future__ import annotations

import asyncio
import hashlib
import math
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.api.routes import downsample
from app.api.ws import WSHub, ws_endpoint
from app.assistant.errors import AssistantError
from app.assistant.service import AssistantService
from app.assistant.store import AssistantStore
from app.assistant.tools import AssistantTools
from app.core.db import Database
from app.core.ha_client import HAClient, HACommandError
from app.core.state_store import StateStore
from app.core.mapper import DeviceConfig, DeviceMapper, RoomConfig
from app.core.event_bus import EventBus
from app.settings import Settings


async def test_db_transaction_isolates_failing_replace_from_concurrent_activity(tmp_path: Path) -> None:
    db = Database(tmp_path / "hub.db")
    await db.connect()
    try:
        original = [{"id": "s1", "name": "Keep", "icon": "mdi:lightbulb", "actions": [], "order": 0, "auto": None}]
        await db.save_scenes(original, replace=True)

        delete_started = asyncio.Event()
        release_failure = asyncio.Event()

        real_upsert = db._upsert_scene

        async def failing_upsert(c, scene):
            delete_started.set()
            await release_failure.wait()
            raise RuntimeError("boom after delete")

        db._upsert_scene = failing_upsert  # type: ignore[method-assign]
        t_replace = asyncio.create_task(db.save_scenes(original, replace=True))
        await delete_started.wait()
        t_log = asyncio.create_task(db.log_activity(source="test", kind="action", alias="a", action="turn_on"))
        await asyncio.sleep(0.02)
        release_failure.set()

        with pytest.raises(RuntimeError, match="boom after delete"):
            await t_replace
        await t_log
        db._upsert_scene = real_upsert  # type: ignore[method-assign]

        scenes = await db.load_scenes()
        assert [s["id"] for s in scenes] == ["s1"]
        activity = await db.recent_activity(10)
        assert len(activity) == 1
        assert activity[0]["alias"] == "a"
    finally:
        await db.close()


async def test_db_concurrent_core_and_assistant_writes(tmp_path: Path) -> None:
    db = Database(tmp_path / "hub.db")
    await db.connect()
    store = AssistantStore(db)
    await store.init()
    try:
        scene = [{"id": "s1", "name": "S1", "icon": None, "actions": [], "order": 0, "auto": None}]
        sugs = [{"id": "sg1", "created_at": time.time(), "kind": "scene", "title": "T", "reason": "R", "payload": {}}]
        await asyncio.gather(
            *(db.save_scenes(scene, replace=True) for _ in range(10)),
            *(db.log_activity(source="test", alias=f"d{i}", action="turn_on") for i in range(20)),
            *(store.replace_suggestions(sugs) for _ in range(10)),
        )
        assert [s["id"] for s in await db.load_scenes()] == ["s1"]
        assert len(await db.recent_activity(50)) == 20
        assert [s["id"] for s in await store.list_suggestions()] == ["sg1"]
    finally:
        await db.close()


async def test_lookup_and_touch_device_token_throttles_and_respects_revoke(tmp_path: Path) -> None:
    db = Database(tmp_path / "hub.db")
    await db.connect()
    try:
        digest = hashlib.sha256(b"secret-token").digest()
        meta = await db.create_device_token("Phone", digest, "Alice")
        assert meta["last_used_at"] is None

        first = await db.lookup_and_touch_device_token(digest, touch_interval_s=60.0)
        assert first == (meta["id"], "Phone", "Alice")
        ts1 = (await db.list_device_tokens())[0]["last_used_at"]
        assert ts1 is not None

        await asyncio.sleep(0.01)
        second = await db.lookup_and_touch_device_token(digest, touch_interval_s=60.0)
        assert second == (meta["id"], "Phone", "Alice")
        ts2 = (await db.list_device_tokens())[0]["last_used_at"]
        assert ts2 == ts1  # throttled within 60s

        assert await db.revoke_device_token(meta["id"]) is True
        assert await db.lookup_and_touch_device_token(digest, touch_interval_s=60.0) is None
    finally:
        await db.close()


async def test_ha_client_subscribe_raises_when_rejected() -> None:
    mapper = DeviceMapper([RoomConfig(id="living", name="Living")], {})
    store = StateStore(mapper, EventBus())
    client = HAClient("http://127.0.0.1:8123", "tok", store=store, entity_ids=["light.a"])
    client._request = AsyncMock(return_value={"type": "result", "success": False, "error": {"code": "denied", "message": "nope"}})  # type: ignore[method-assign]

    with pytest.raises(HACommandError, match="nope"):
        await client._subscribe()
    assert client._connected is False
    assert store.ha_connected is False


def test_downsample_skips_unavailable_and_non_finite() -> None:
    entries = [
        {"lu": 1, "s": "20.0"},
        {"lu": 2, "s": "unavailable"},
        {"lu": 3, "s": "unknown"},
        {"lu": 4, "s": "nan"},
        {"lu": 5, "s": "inf"},
        {"lu": 6, "s": ""},
        {"lu": 7, "s": "22.5"},
    ]
    out = downsample(entries)
    assert out == [{"t": 1.0, "v": 20.0}, {"t": 7.0, "v": 22.5}]
    assert all(math.isfinite(p["v"]) for p in out)

    state_entries = [{"lu": 1, "s": "on"}, {"lu": 2, "s": "off"}]
    assert downsample(state_entries) == [{"t": 1.0, "s": "on"}, {"t": 2.0, "s": "off"}]


async def test_ws_endpoint_cleans_up_when_sender_fails() -> None:
    class BrokenWS:
        def __init__(self, services):
            self.app = SimpleNamespace(state=SimpleNamespace(services=services))
            self.headers = {"origin": "http://localhost"}
            self.query_params = {"token": "t"}
            self.client_state = None
            self.closed = False

        async def accept(self):
            return None

        async def send_text(self, _text: str):
            raise RuntimeError("socket write failed")

        async def receive_text(self):
            await asyncio.sleep(30)

        async def close(self, code: int = 1000):
            self.closed = True

    mapper = DeviceMapper([RoomConfig(id="living", name="Living")], {})
    bus = EventBus()
    store = StateStore(mapper, bus)
    auth = SimpleNamespace(
        enabled=True,
        authenticate=lambda _ws: SimpleNamespace(name="phone", key="dev:1"),
        verify_admin=lambda _t: None,
    )
    settings = Settings(ha_url="http://127.0.0.1:8123", allowed_origins="http://localhost")
    services = SimpleNamespace(
        settings=settings, bus=bus, mapper=mapper, store=store, auth=auth,
        scene_service=None, scenes=[], schedules=None, kiosk=None, discovery=None,
    )
    hub = WSHub(services)  # type: ignore[arg-type]
    services.hub = hub

    ws = BrokenWS(services)
    await asyncio.wait_for(ws_endpoint(ws), timeout=2.0)  # type: ignore[arg-type]
    assert hub.client_count == 0


async def test_assistant_refresh_suggestions_is_mutually_exclusive(tmp_path: Path) -> None:
    settings = Settings(db_path=str(tmp_path / "hub.db"), gemini_api_key="fake-key", assistant_daily_request_limit=10)
    db = Database(settings.db_path)
    await db.connect()
    try:
        svc_ns = SimpleNamespace(
            settings=settings,
            db=db,
            bus=EventBus(),
            store=SimpleNamespace(device_states=lambda: {}),
            scenes=[],
            schedules=SimpleNamespace(list=lambda: []),
        )
        assistant = AssistantService(svc_ns)
        entered = asyncio.Event()
        release = asyncio.Event()

        async def slow_usage():
            entered.set()
            await release.wait()
            return 0

        assistant.usage_today = slow_usage  # type: ignore[method-assign]
        assistant.snapshot_stats = AsyncMock(return_value={"manual_actions": 0, "repeated_sequences": []})  # type: ignore[method-assign]
        assistant.list_suggestions = AsyncMock(return_value=[])  # type: ignore[method-assign]

        t1 = asyncio.create_task(assistant.refresh_suggestions())
        await entered.wait()
        with pytest.raises(AssistantError) as exc:
            await assistant.refresh_suggestions()
        assert exc.value.code == "assistant_busy"
        assert exc.value.status == 409
        release.set()
        await t1
        assert assistant._refreshing is False
    finally:
        await db.close()


def test_assistant_cleanup_audio_concurrent_safe(tmp_path: Path) -> None:
    settings = Settings(db_path=str(tmp_path / "hub.db"), gemini_api_key="fake-key")
    svc_ns = SimpleNamespace(settings=settings, db=Database(":memory:"), bus=EventBus())
    assistant = AssistantService(svc_ns)
    assistant.audio_dir.mkdir(parents=True, exist_ok=True)
    old_ts = time.time() - 86400 * 30
    for i in range(40):
        p = assistant.audio_dir / f"{i:032x}.wav"
        p.write_bytes(b"0" * 1024)
        import os
        os.utime(p, (old_ts, old_ts))

    async def run() -> None:
        await asyncio.gather(*(asyncio.to_thread(assistant._cleanup_audio) for _ in range(8)))

    asyncio.run(run())
    assert list(assistant.audio_dir.glob("*.wav")) == []


async def test_assistant_tools_catches_bad_numeric_args() -> None:
    mapper = DeviceMapper(
        [RoomConfig(id="living", name="Living")],
        {"living.s": DeviceConfig(entity="sensor.s", room="living", type="sensor")},
    )
    svc_ns = SimpleNamespace(settings=Settings(), mapper=mapper)
    tools = AssistantTools(svc_ns, SimpleNamespace(), "phone", "cid", voice=False)  # type: ignore[arg-type]

    for bad in ("nan", "inf", "abc"):
        res = await tools.call("get_history", {"alias": "living.s", "hours": bad})
        assert "error" in res
        res_act = await tools.call("get_activity", {"hours": bad})
        assert "error" in res_act
