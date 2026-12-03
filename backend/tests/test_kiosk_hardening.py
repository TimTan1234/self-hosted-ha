"""Kiosk hardening: upload concurrency (429), upload deadline (408), startup reconciliation, the 1 MB JSON body cap
(app/api/limits.py), readings attr resolution and the one-transaction wallpaper delete. Helpers and the ``env``
fixture come from test_kiosk.py. Every await has a timeout.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any

import httpx
import pytest

import app.core.kiosk as kiosk_mod
from app.core.db import Database
from fake_ha import FakeHA
from support import wait_until
from test_kiosk import (  # noqa: F401  (env is a fixture re-exported here)
    MOTION,
    TEMP,
    TIMEOUT,
    Env,
    chunks,
    create_scene,
    env,
    files_in,
    get_layout,
    kiosk_for,
    live,
    png,
    start,
    upload,
    upload_id,
)
from test_scenes_crud import recv_until

HUGE_JSON = b'{"name": "x", "pad": "' + b"a" * (1024 * 1024 + 10) + b'"}'
PRIMARY_SENSOR = "kitchen.temp"


async def db_op(db: Path, op: Callable[[Database], Awaitable[Any]]) -> None:
    """Run one DB operation on the SQLite file while no app is running (or a second connection)."""

    async def run() -> None:
        database = Database(str(db))
        await database.connect(prune_activity=False)
        try:
            await op(database)
        finally:
            await database.close()

    await asyncio.wait_for(run(), TIMEOUT)


async def put_readings(http: httpx.AsyncClient, readings: list[dict[str, Any]]) -> httpx.Response:
    return await http.put("/api/kiosk/kitchen", json={"readings": readings})


# ============================================================================ 1. upload concurrency
async def test_third_concurrent_upload_is_429_while_two_stream(env: Env):
    started = [asyncio.Event(), asyncio.Event()]
    release = asyncio.Event()

    async def held(i: int) -> AsyncIterator[bytes]:
        yield png()
        started[i].set()
        await asyncio.wait_for(release.wait(), TIMEOUT)
        yield b"\x00" * 16

    async def post(i: int) -> httpx.Response:
        return await env.http.post("/api/wallpapers", content=held(i), headers={"Content-Type": "image/png"})

    t1 = asyncio.create_task(post(0))
    t2 = asyncio.create_task(post(1))
    await asyncio.wait_for(asyncio.gather(started[0].wait(), started[1].wait()), TIMEOUT)

    third = await upload(env.http, png())
    assert third.status_code == 429, third.text
    assert "too many uploads" in third.text

    release.set()
    r1, r2 = await asyncio.wait_for(asyncio.gather(t1, t2), TIMEOUT)
    assert (r1.status_code, r2.status_code) == (201, 201)
    assert len((await env.http.get("/api/wallpapers")).json()) == 2
    assert len(files_in(env.wallpapers)) == 2  # no .part left behind


# ============================================================================ 2. upload deadline
async def test_upload_past_the_deadline_is_408_and_leaves_no_part_file(env: Env, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(kiosk_mod, "UPLOAD_DEADLINE_S", 1.0)

    async def slow() -> AsyncIterator[bytes]:
        yield png()
        for _ in range(40):  # about 4 s in total, each step bounded
            await asyncio.sleep(0.1)
            yield b"\x00" * 8

    r = await env.http.post("/api/wallpapers", content=slow(), headers={"Content-Type": "image/png"})
    assert r.status_code == 408, r.text
    assert "longer than 1s" in r.text
    assert files_in(env.wallpapers) == []  # no .part file
    assert (await env.http.get("/api/wallpapers")).json() == []


# ============================================================================ 3. startup reconciliation
async def test_startup_removes_orphans_and_parts_and_drops_rows_without_files(fake_ha: FakeHA, tmp_path: Path):
    async with start(fake_ha, tmp_path) as first:
        keep = await upload_id(first.http)
    folder = tmp_path / "wallpapers"
    (folder / "0123456789abcdef.png").write_bytes(png())  # orphan file: no row
    (folder / ".89abcdef01234567.part").write_bytes(b"half written")  # temp file of a dead upload
    ghost = {"id": "fedcba9876543210", "name": "gone", "content_type": "image/png", "size": 33,
             "width": 5, "height": 7, "created_at": "2026-01-01T00:00:00+00:00"}
    await db_op(tmp_path / "hub.db", lambda d: d.add_wallpaper(ghost))  # row whose file is missing

    async with start(fake_ha, tmp_path) as second:
        assert [w["id"] for w in (await second.http.get("/api/wallpapers")).json()] == [keep]
        assert files_in(folder) == [f"{keep}.png"]
        assert (await second.http.get(f"/api/wallpapers/{keep}")).status_code == 200
        assert (await second.http.get(f"/api/wallpapers/{ghost['id']}")).status_code == 404


# ============================================================================ 4. 1 MB JSON body cap
async def test_json_post_over_1mb_with_content_length_is_413(env: Env):
    r = await env.http.post("/api/scenes", content=HUGE_JSON, headers={"Content-Type": "application/json"})
    assert r.status_code == 413, r.text
    assert "larger than 1048576 bytes" in r.text
    assert (await env.http.get("/api/scenes")).json() == []


async def test_json_post_over_1mb_chunked_is_413(env: Env):
    r = await env.http.post("/api/scenes", content=chunks(HUGE_JSON, 64 * 1024),
                            headers={"Content-Type": "application/json"})
    assert r.status_code == 413, r.text
    assert r.request.headers.get("transfer-encoding") == "chunked"
    assert (await env.http.get("/api/scenes")).json() == []


async def test_small_json_post_still_passes_the_cap(env: Env):
    await create_scene(env.http, "small")
    assert [s["id"] for s in (await env.http.get("/api/scenes")).json()] == ["small"]


async def test_wallpaper_upload_is_exempt_from_the_json_cap(env: Env):
    data = png() + bytes(2 * 1024 * 1024)  # 2 MB, under the 10 MB wallpaper limit
    r = await upload(env.http, data)  # Content-Length
    assert r.status_code == 201, r.text
    assert r.json()["size"] == len(data)
    r = await env.http.post("/api/wallpapers", content=chunks(data, 256 * 1024),  # chunked
                            headers={"Content-Type": "image/png"})
    assert r.status_code == 201, r.text
    assert len((await env.http.get("/api/wallpapers")).json()) == 2


# ============================================================================ 5. readings attr resolution
async def test_omitted_and_explicit_primary_attr_are_duplicates(env: Env):
    r = await put_readings(env.http, [{"device": TEMP}, {"device": TEMP, "attr": "value"}])
    assert r.status_code == 422, r.text
    assert "duplicates" in r.text
    r = await put_readings(env.http, [{"device": MOTION}, {"device": MOTION, "attr": "active"}])
    assert r.status_code == 422, r.text
    assert "duplicates" in r.text
    assert (await get_layout(env.http, "kitchen"))["customized"] is False


async def test_explicit_primary_attr_alone_is_accepted_and_kept(env: Env):
    r = await put_readings(env.http, [{"device": TEMP, "attr": "value"}])
    assert r.status_code == 200, r.text
    assert r.json()["readings"] == [{"device": TEMP, "attr": "value"}]


async def test_binary_sensor_accepts_only_primary_active(env: Env):
    assert (await put_readings(env.http, [{"device": MOTION, "attr": "active"}])).status_code == 200
    r = await put_readings(env.http, [{"device": MOTION, "attr": "on"}])
    assert r.status_code == 422 and "not a numeric" in r.text


async def test_default_readings_do_not_depend_on_live_availability(env: Env, fake_ha: FakeHA):
    before = (await get_layout(env.http, "kitchen"))["readings"]
    assert before[0]["device"] == TEMP
    await fake_ha.remove_state("sensor.outside_temperature")
    store = env.app.state.services.store
    await wait_until(lambda: store.get_raw("sensor.outside_temperature") is None, timeout=TIMEOUT,
                     message="temperature state removed")
    after = (await get_layout(env.http, "kitchen"))["readings"]
    assert after == before  # unavailable temperature still first, at its class slot


# ============================================================================ 6. one-transaction wallpaper delete
async def test_delete_in_use_wallpaper_clears_refs_file_and_broadcasts(fake_ha: FakeHA, tmp_path: Path):
    async with live(fake_ha, tmp_path) as lv:
        wid = await upload_id(lv.http)
        assert (await lv.http.put("/api/kiosk/kitchen", json={
            "screensaver": {"mode": "wallpaper", "wallpapers": [wid]},
        })).status_code == 200
        await recv_until(lv.ws, kiosk_for("kitchen"))

        assert (await lv.http.delete(f"/api/wallpapers/{wid}")).status_code == 204
        msg = (await recv_until(lv.ws, kiosk_for("kitchen")))[-1]
        assert msg["layout"]["screensaver"]["wallpapers"] == []
        assert files_in(lv.root / "wallpapers") == []
        assert (await lv.http.get("/api/kiosk/kitchen")).json()["screensaver"]["wallpapers"] == []


def _failing_unlink(monkeypatch: pytest.MonkeyPatch) -> None:
    original_unlink = Path.unlink

    def failing_unlink(self: Path, missing_ok: bool = False) -> None:
        if self.suffix == ".png" and self.parent.name == "wallpapers":
            raise PermissionError("simulated unlink failure")
        original_unlink(self, missing_ok)

    monkeypatch.setattr(Path, "unlink", failing_unlink)


async def test_unlink_failure_after_commit_still_answers_204_and_broadcasts(
    fake_ha: FakeHA, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    async with live(fake_ha, tmp_path) as lv:
        wid = await upload_id(lv.http)
        assert (await lv.http.put("/api/kiosk/kitchen", json={
            "screensaver": {"mode": "wallpaper", "wallpapers": [wid]},
        })).status_code == 200
        await recv_until(lv.ws, kiosk_for("kitchen"))

        _failing_unlink(monkeypatch)
        try:
            r = await lv.http.delete(f"/api/wallpapers/{wid}")
        finally:
            monkeypatch.undo()
        assert r.status_code == 204, r.text  # the DB delete committed; file removal is best effort
        msg = (await recv_until(lv.ws, kiosk_for("kitchen")))[-1]
        assert msg["layout"]["screensaver"]["wallpapers"] == []
        assert (await lv.http.get("/api/kiosk/kitchen")).json()["screensaver"]["wallpapers"] == []


async def test_unlink_failure_leaves_orphan_and_next_start_removes_it(
    fake_ha: FakeHA, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    async with live(fake_ha, tmp_path) as lv:
        wid = await upload_id(lv.http)
        _failing_unlink(monkeypatch)
        try:
            await lv.http.delete(f"/api/wallpapers/{wid}")  # status not asserted: the 204 contract is tested in its own test
        finally:
            monkeypatch.undo()
        assert [w["id"] for w in (await lv.http.get("/api/wallpapers")).json()] == []  # row committed away
        assert files_in(lv.root / "wallpapers") == [f"{wid}.png"]  # orphan file

    async with start(fake_ha, tmp_path) as restarted:
        assert (await restarted.http.get("/api/wallpapers")).json() == []
        assert files_in(restarted.root / "wallpapers") == []  # startup reconciliation removed it
