"""Automation REST/WS layer on the real app (repo config, shipped rules, FakeHA).

The app runs its own engine (real clock, real APScheduler); only the manual-run and state paths are
exercised here, so nothing waits on a real timer.
"""

from __future__ import annotations

import asyncio
import json
import socket
from pathlib import Path

import httpx
import pytest
import pytest_asyncio
import uvicorn
from websockets.asyncio.client import connect

from app.main import create_app
from fake_ha import FakeHA
from support import PHONE_TOKEN, make_settings, wait_until

REPO_CONFIG = Path(__file__).resolve().parents[2] / "config"
TIMEOUT = 5.0
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}
SHIPPED = {"backyard_motion_light_on", "backyard_motion_light_off", "night_ac_setpoint", "evening_scene"}


@pytest_asyncio.fixture(loop_scope="function")
async def api(fake_ha: FakeHA, tmp_path):
    """App with the repo config, a file-backed SQLite (for restarts) and the shipped rules."""
    app = create_app(make_settings(REPO_CONFIG, fake_ha.http_url, db_path=str(tmp_path / "hub.db")))
    async with app.router.lifespan_context(app):
        store = app.state.services.store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="HA sync")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            yield app, http


async def start_app(fake: FakeHA, db_file: Path, **overrides):
    """A second app instance over the same SQLite file: used by the restart test."""
    app = create_app(make_settings(REPO_CONFIG, fake.http_url, db_path=str(db_file), **overrides))
    return app


# ---------------------------------------------------------------------------- list / shape
async def test_list_shape_and_shipped_rule_names(api):
    app, http = api
    r = await http.get("/api/automations", headers=AUTH)
    assert r.status_code == 200
    rules = r.json()
    assert {x["name"] for x in rules} == SHIPPED
    keys = {"name", "description", "module", "triggers", "enabled", "last_run", "last_result", "last_error",
            "last_duration_ms", "run_count", "error_count", "skipped_count", "load_error"}
    for x in rules:
        assert keys <= set(x), x
        assert x["load_error"] is None and isinstance(x["triggers"], list) and x["triggers"]
    evening = next(x for x in rules if x["name"] == "evening_scene")
    assert evening["enabled"] is True
    assert evening["description"].startswith("15 minutes before sunset")
    assert any("sunset" in t for t in evening["triggers"])
    by_name = {r["name"]: r for r in rules}
    motion = by_name["backyard_motion_light_on"]
    assert motion["target_aliases"] == ["living_room.decor_lights"]
    assert motion["references"] == ["outdoor.backyard_motion"]
    assert not motion["next_run"]
    assert evening["target_scenes"] == ["home"]
    ac = by_name["night_ac_setpoint"]
    assert ac["target_aliases"] == ["living_room.hvac"] and "T23:30" in ac["next_run"]
    paused = (await http.post("/api/automations/night_ac_setpoint/disable", headers=AUTH)).json()
    assert paused["next_run"] is None


async def test_list_requires_a_token(api):
    app, http = api
    assert (await http.get("/api/automations")).status_code == 401


# ---------------------------------------------------------------------------- run
async def test_manual_run_returns_200_and_the_result(api):
    app, http = api
    r = await http.post("/api/automations/backyard_motion_light_on/run", headers=AUTH)
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True and body["rule"] == "backyard_motion_light_on"
    assert body["error"] is None and body["trigger"] == "manual"  # manual runs report "manual"


async def test_failing_run_returns_500(api, fake_ha: FakeHA):
    app, http = api
    # night_ac_setpoint sends set_temperature while the AC is cooling (the fake's hvac starts cooling)
    r = await http.post("/api/automations/night_ac_setpoint/run", headers=AUTH)
    assert r.status_code == 200  # sanity: it succeeds before HA is made to fail
    fake_ha.fail_call_service("boom", times=1)
    r = await http.post("/api/automations/night_ac_setpoint/run", headers=AUTH)
    assert r.status_code == 500
    assert r.json()["ok"] is False
    assert r.json()["error"].startswith("ActionFailed")


async def test_unknown_automation_is_404_for_run_enable_and_disable(api):
    app, http = api
    for path in ("run", "enable", "disable"):
        r = await http.post(f"/api/automations/no_such_rule/{path}", headers=AUTH)
        assert r.status_code == 404, path


# ---------------------------------------------------------------------------- enable / disable / persistence
async def test_disable_and_enable_are_reflected_in_the_list(api):
    app, http = api
    r = await http.post("/api/automations/evening_scene/disable", headers=AUTH)
    assert r.status_code == 200 and r.json()["enabled"] is False
    listed = {x["name"]: x for x in (await http.get("/api/automations", headers=AUTH)).json()}
    assert listed["evening_scene"]["enabled"] is False
    r = await http.post("/api/automations/evening_scene/enable", headers=AUTH)
    assert r.json()["enabled"] is True


async def test_enabled_state_persists_across_an_app_restart(fake_ha: FakeHA, tmp_path):
    db_file = tmp_path / "hub.db"
    app1 = await start_app(fake_ha, db_file)
    async with app1.router.lifespan_context(app1):
        await wait_until(lambda: app1.state.services.store.synced, timeout=TIMEOUT, message="sync 1")
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app1), base_url="http://test") as http:
            assert (await http.post("/api/automations/evening_scene/disable", headers=AUTH)).status_code == 200
            assert (await http.post("/api/automations/night_ac_setpoint/disable", headers=AUTH)).status_code == 200

    app2 = await start_app(fake_ha, db_file)  # same SQLite file, new process state
    async with app2.router.lifespan_context(app2):
        await wait_until(lambda: app2.state.services.store.synced, timeout=TIMEOUT, message="sync 2")
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app2), base_url="http://test") as http:
            listed = {x["name"]: x["enabled"] for x in (await http.get("/api/automations", headers=AUTH)).json()}
            assert listed["evening_scene"] is False and listed["night_ac_setpoint"] is False
            assert listed["backyard_motion_light_on"] is True
            await http.post("/api/automations/evening_scene/enable", headers=AUTH)

    app3 = await start_app(fake_ha, db_file)
    async with app3.router.lifespan_context(app3):
        await wait_until(lambda: app3.state.services.store.synced, timeout=TIMEOUT, message="sync 3")
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app3), base_url="http://test") as http:
            listed = {x["name"]: x["enabled"] for x in (await http.get("/api/automations", headers=AUTH)).json()}
            assert listed["evening_scene"] is True  # re-enable persisted too


# ---------------------------------------------------------------------------- disabled entirely
async def test_automations_disabled_gives_empty_list_and_503(fake_ha: FakeHA, tmp_path):
    app = create_app(make_settings(REPO_CONFIG, fake_ha.http_url, db_path=str(tmp_path / "x.db"),
                                   automations_enabled=False))
    async with app.router.lifespan_context(app):
        await wait_until(lambda: app.state.services.store.synced, timeout=TIMEOUT, message="sync")
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as http:
            assert (await http.get("/api/automations", headers=AUTH)).json() == []
            assert (await http.post("/api/automations/evening_scene/enable", headers=AUTH)).status_code == 503
            assert (await http.post("/api/automations/evening_scene/run", headers=AUTH)).status_code == 503


# ---------------------------------------------------------------------------- activity
async def test_run_writes_automation_scene_and_action_activity_attributed_to_the_rule(api):
    app, http = api
    r = await http.post("/api/automations/evening_scene/run", headers=AUTH)
    assert r.status_code == 200 and r.json()["ok"] is True
    acts = (await http.get("/api/activity", params={"limit": 200}, headers=AUTH)).json()
    assert any(a["kind"] == "automation" and a["source"] == "rule:evening_scene" and a["ok"] for a in acts)
    assert any(a["kind"] == "scene" and a["source"] == "rule:evening_scene" for a in acts)
    device_actions = [a for a in acts if a["kind"] == "action" and a["source"] == "rule:evening_scene"]
    assert {a["alias"] for a in device_actions} >= {"living_room.hvac", "living_room.ceiling_light"}


# ---------------------------------------------------------------------------- WebSocket
@pytest_asyncio.fixture(loop_scope="function")
async def live(fake_ha: FakeHA, tmp_path):
    app = create_app(make_settings(REPO_CONFIG, fake_ha.http_url, db_path=str(tmp_path / "live.db")))
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(64)
    port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, lifespan="on", log_level="warning", access_log=False))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        await wait_until(lambda: server.started, timeout=TIMEOUT, message="uvicorn")
        await wait_until(lambda: app.state.services.store.synced, timeout=TIMEOUT, message="sync")
        yield app, f"http://127.0.0.1:{port}", f"ws://127.0.0.1:{port}/ws?token={PHONE_TOKEN}"
    finally:
        server.should_exit = True
        await asyncio.wait_for(task, 10)
        sock.close()


async def test_ws_receives_an_automation_message_per_run(live):
    app, base, ws_url = live
    async with connect(ws_url, open_timeout=TIMEOUT, ping_interval=None) as ws:
        assert json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))["type"] == "snapshot"
        async with httpx.AsyncClient(base_url=base, timeout=TIMEOUT, trust_env=False) as http:
            assert (await http.post("/api/automations/backyard_motion_light_on/run", headers=AUTH)).status_code == 200
        msg = None
        for _ in range(20):  # bounded: other messages (device_update, activity) may come first
            m = json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))
            if m.get("type") == "automation":
                msg = m
                break
        assert msg is not None, "no automation message"
        assert msg["rule"] == "backyard_motion_light_on" and msg["ok"] is True
        assert msg["run_count"] == 1 and msg["error"] is None and "duration_ms" in msg and "last_run" in msg


async def next_automation(ws, change: str | None = None, limit: int = 20) -> dict:
    """Next ``automation`` WS message (with ``change`` if given); other message types are skipped, bounded."""
    for _ in range(limit):
        m = json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))
        if m.get("type") == "automation" and (change is None or m.get("change") == change):
            return m
    raise AssertionError(f"no automation message (change={change!r}) within {limit} messages")


async def test_ws_enable_disable_is_published_to_every_client(live):
    app, base, ws_url = live
    async with connect(ws_url, open_timeout=TIMEOUT, ping_interval=None) as ws1:
        async with connect(ws_url, open_timeout=TIMEOUT, ping_interval=None) as ws2:
            for ws in (ws1, ws2):
                assert json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))["type"] == "snapshot"
            async with httpx.AsyncClient(base_url=base, timeout=TIMEOUT, trust_env=False) as http:
                assert (await http.post("/api/automations/evening_scene/disable", headers=AUTH)).status_code == 200
                for ws in (ws1, ws2):
                    m = await next_automation(ws, "enabled")
                    assert m == {"type": "automation", "change": "enabled", "rule": "evening_scene",
                                 "enabled": False, "next_run": None}
                response = await http.post("/api/automations/evening_scene/enable", headers=AUTH)
                assert response.status_code == 200
                for ws in (ws1, ws2):
                    m = await next_automation(ws, "enabled")
                    assert m == {"type": "automation", "change": "enabled", "rule": "evening_scene",
                                 "enabled": True, "next_run": response.json()["next_run"]}


async def test_ws_manual_run_message_has_change_run_and_enabled(live):
    app, base, ws_url = live
    async with connect(ws_url, open_timeout=TIMEOUT, ping_interval=None) as ws:
        assert json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))["type"] == "snapshot"
        async with httpx.AsyncClient(base_url=base, timeout=TIMEOUT, trust_env=False) as http:
            assert (await http.post("/api/automations/backyard_motion_light_on/run", headers=AUTH)).status_code == 200
        m = await next_automation(ws, "run")
        assert m["rule"] == "backyard_motion_light_on" and m["enabled"] is True and m["ok"] is True
        assert m["next_run"] is None


async def test_ws_unknown_rule_publishes_nothing(live):
    app, base, ws_url = live
    async with connect(ws_url, open_timeout=TIMEOUT, ping_interval=None) as ws:
        assert json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))["type"] == "snapshot"
        async with httpx.AsyncClient(base_url=base, timeout=TIMEOUT, trust_env=False) as http:
            for path in ("run", "enable", "disable"):
                r = await http.post(f"/api/automations/no_such_rule/{path}", headers=AUTH)
                assert r.status_code == 404, path
            # One WS connection keeps order: the first automation message must be the real change below.
            assert (await http.post("/api/automations/evening_scene/disable", headers=AUTH)).status_code == 200
        m = await next_automation(ws)
        assert m["rule"] == "evening_scene" and m["change"] == "enabled" and m["enabled"] is False
