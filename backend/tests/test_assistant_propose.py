"""Assistant proposals (propose_scene / propose_scene_update / propose_schedule / propose_delete), confirmation and
re-validation, suggestions (refresh, accept, dismiss, stats snapshot) and WS events ``assistant_pending`` and
``assistant_suggestions``. Gemini is scripted, HA is FakeHA, the live WS uses a real uvicorn server.
Every await has a timeout."""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from websockets.asyncio.client import connect

from app.assistant import pending as pending_mod
from assistant_support import (
    AUTH, BED, CHARGER, DECOR, PHONE_TOKEN, TIMEOUT, Gemini, shift_clock, Hold, boot, chat, delete, fc, get, make_app, post,
    seed, seed_user_actions, service_calls, txt,
)
from fake_ha import FakeHA
from test_scenes_crud import recv_until, serve

AUTO_BLOCK = {"enabled": True, "triggers": [{"device": DECOR, "kind": "state", "to": True}], "cooldown_minutes": 0}


def sched_then(device: str = BED, action: str = "turn_on") -> dict[str, Any]:
    return {"device": device, "action": action, "params": {}}


async def scenes(env) -> list[dict[str, Any]]:
    return (await get(env, "/api/scenes")).json()


async def schedules(env) -> list[dict[str, Any]]:
    return (await get(env, "/api/schedules")).json()


async def make_scene(env, name: str, device: str = BED, action: str = "turn_off", auto: dict | None = None) -> str:
    body: dict[str, Any] = {"name": name, "actions": [{"device": device, "action": action, "params": {}}]}
    if auto is not None:
        body["auto"] = auto
    r = await post(env, "/api/scenes", json=body)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def make_schedule(env, name: str, then: dict[str, Any] | None = None) -> str:
    body = {"name": name, "enabled": True, "days": [1], "at": "08:00", "then": then or sched_then()}
    r = await post(env, "/api/schedules", json=body)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def propose_one(env, name: str, args: dict[str, Any], text: str = "帮我设置") -> dict[str, Any]:
    env.gemini.add(fc(name, **args), txt("已提交，等你确认"))
    j = (await chat(env, text)).json()
    assert len(j["pending"]) == 1, j
    return j["pending"][0]


async def confirm(env, pid: str) -> httpx.Response:
    return await post(env, f"/api/assistant/pending/{pid}/confirm")


# ============================================================================ proposals and confirmation
async def test_invalid_scene_error_goes_to_model_then_corrected_scene_is_created_on_confirm(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("propose_scene", name="晚安", actions=[{"device": "nope", "action": "turn_off"}]),
                       fc("propose_scene", name="晚安", actions=[{"device": BED, "action": "turn_off"}]),
                       txt("已提交"))
        j = (await chat(env, "建一个晚安场景")).json()
        assert "nope" in json.dumps(env.gemini.last_tool(1), ensure_ascii=False)
        assert len(j["pending"]) == 1 and j["pending"][0]["kind"] == "scene_create"
        assert "新建场景「晚安」" in j["pending"][0]["summary"]
        assert await scenes(env) == []  # nothing saved before confirm
        r = await confirm(env, j["pending"][0]["id"])
        assert r.status_code == 200 and r.json()["result"]["name"] == "晚安", r.text
        assert [s["name"] for s in await scenes(env)] == ["晚安"]


async def test_scene_with_auto_run_is_created_on_confirm(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        pend = await propose_one(env, "propose_scene", {
            "name": "开门开灯", "actions": [{"device": BED, "action": "turn_on"}],
            "auto": {"triggers": [{"device": DECOR, "kind": "state", "to": "true"}]}})
        assert "自动触发" in pend["summary"]
        assert (await confirm(env, pend["id"])).status_code == 200
        scene = next(s for s in await scenes(env) if s["name"] == "开门开灯")
        assert scene["auto"]["triggers"][0]["device"] == DECOR and scene["auto"]["triggers"][0]["to"] is True


async def test_schedule_proposal_is_created_on_confirm(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        pend = await propose_one(env, "propose_schedule", {
            "name": "早灯", "days": [1, 2], "at": "07:00", "then": {"device": BED, "action": "turn_on"}})
        assert pend["kind"] == "schedule_create" and "07:00" in pend["summary"]
        assert await schedules(env) == []
        assert (await confirm(env, pend["id"])).status_code == 200
        assert [s["name"] for s in await schedules(env)] == ["早灯"]


@pytest.mark.parametrize("name, args", [
    ("propose_scene", {"name": "充电", "actions": [{"device": CHARGER, "action": "start"}]}),
    ("propose_scene", {"name": "停充", "actions": [{"device": CHARGER, "action": "stop"}]}),
    ("propose_schedule", {"name": "定时充", "days": [1], "at": "10:00", "then": {"device": CHARGER, "action": "schedule"}}),
    ("propose_schedule", {"name": "定时充2", "days": [1], "at": "10:00", "then": {"device": CHARGER, "action": "start"}}),
])
async def test_charger_start_stop_schedule_refused_in_proposals(fake_ha: FakeHA, tmp_path: Path, name, args):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc(name, **args), txt("不行"))
        j = (await chat(env, "充电")).json()
        assert j["pending"] == []
        assert env.gemini.last_tool()["error"], env.gemini.last_tool()
        assert await scenes(env) == [] and await schedules(env) == []


async def test_propose_scene_update_keeps_auto_run_and_actions(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        sid = await make_scene(env, "旧名字", BED, "turn_on", auto=AUTO_BLOCK)
        pend = await propose_one(env, "propose_scene_update", {"id": sid, "name": "新名字"})
        assert pend["kind"] == "scene_update"
        assert (await confirm(env, pend["id"])).status_code == 200
        scene = next(s for s in await scenes(env) if s["id"] == sid)
        assert scene["name"] == "新名字"
        assert scene["actions"][0]["device"] == BED and scene["actions"][0]["action"] == "turn_on"
        assert scene["auto"] is not None and scene["auto"]["triggers"][0]["device"] == DECOR


async def test_propose_schedule_with_id_updates_that_schedule(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        sch = await make_schedule(env, "旧定时")
        pend = await propose_one(env, "propose_schedule", {
            "id": sch, "name": "新定时", "days": [6], "at": "09:30", "then": {"device": BED, "action": "turn_off"}})
        assert pend["kind"] == "schedule_update"
        assert (await confirm(env, pend["id"])).status_code == 200
        got = next(s for s in await schedules(env) if s["id"] == sch)
        assert got["name"] == "新定时" and got["at"] == "09:30" and got["days"] == [6]


async def test_propose_delete_scene_and_schedule(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        sid = await make_scene(env, "待删场景")
        pend = await propose_one(env, "propose_delete", {"kind": "scene", "id": sid})
        assert pend["kind"] == "delete" and "删除场景" in pend["summary"]
        assert any(s["id"] == sid for s in await scenes(env))
        assert (await confirm(env, pend["id"])).status_code == 200
        assert not any(s["id"] == sid for s in await scenes(env))

        sch = await make_schedule(env, "待删定时")
        pend = await propose_one(env, "propose_delete", {"kind": "schedule", "id": sch})
        assert (await confirm(env, pend["id"])).status_code == 200
        assert await schedules(env) == []


async def test_propose_delete_of_scene_used_by_schedule_is_refused(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        sid = await make_scene(env, "被定时用")
        await make_schedule(env, "用它的定时", then={"scene": sid})
        env.gemini.add(fc("propose_delete", kind="scene", id=sid), txt("不能删"))
        j = (await chat(env, "删掉")).json()
        assert j["pending"] == [] and "used by schedules" in env.gemini.last_tool()["error"]
        assert any(s["id"] == sid for s in await scenes(env))


async def test_confirm_revalidates_scene_deleted_after_proposal(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        sid = await make_scene(env, "会被删")
        pend = await propose_one(env, "propose_scene_update", {"id": sid, "name": "改名"})
        assert (await delete(env, f"/api/scenes/{sid}")).status_code == 204
        r = await confirm(env, pend["id"])
        assert r.status_code in (409, 422), r.text
        assert r.json()["code"] in ("assistant_stale", "assistant_invalid"), r.text
        assert await scenes(env) == []


async def test_confirm_revalidates_schedule_whose_scene_vanished(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        sid = await make_scene(env, "一会儿没了")
        pend = await propose_one(env, "propose_schedule", {"name": "引用场景", "days": [1], "at": "06:00",
                                                           "then": {"scene": sid}})
        assert (await delete(env, f"/api/scenes/{sid}")).status_code == 204
        r = await confirm(env, pend["id"])
        assert r.status_code == 422 and r.json()["code"] == "assistant_invalid", r.text
        assert await schedules(env) == []
        assert (await get(env, "/api/assistant/pending")).json() == []


async def test_proposed_device_action_still_runs_only_after_confirm(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        pend = await propose_one(env, "control_device", {"alias": DECOR, "action": "turn_on"})
        assert service_calls(fake_ha) == []
        assert (await confirm(env, pend["id"])).status_code == 200
        assert [s["service"] for s in service_calls(fake_ha)] == ["turn_on"]


# ============================================================================ WS events
async def test_ws_pending_events_created_confirmed_rejected_expired(fake_ha: FakeHA, tmp_path: Path, monkeypatch):
    await seed(fake_ha)
    gemini = Gemini()
    app = make_app(fake_ha, tmp_path, gemini)
    async with serve(app) as port:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=TIMEOUT, headers=AUTH) as http:
            async with connect(f"ws://127.0.0.1:{port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
                await recv_until(ws, lambda m: m.get("type") == "snapshot")

                async def ask(alias: str) -> str:
                    gemini.add(fc("control_device", alias=alias, action="turn_on"), txt("已提交"))
                    r = await asyncio.wait_for(http.post("/api/assistant/chat", json={"text": "x"}), TIMEOUT)
                    return r.json()["pending"][0]["id"]

                pid = await ask(DECOR)
                msg = await recv_until(ws, lambda m: m.get("type") == "assistant_pending" and m.get("event") == "created")
                assert msg[-1]["pending"]["id"] == pid and msg[-1]["pending"]["status"] == "pending"
                assert "payload" not in msg[-1]["pending"]

                r = await asyncio.wait_for(http.post(f"/api/assistant/pending/{pid}/confirm"), TIMEOUT)
                assert r.status_code == 200, r.text
                await recv_until(ws, lambda m: m.get("type") == "assistant_pending" and m.get("event") == "confirmed"
                                 and m["pending"]["id"] == pid)

                pid = await ask(DECOR)
                await recv_until(ws, lambda m: m.get("type") == "assistant_pending" and m.get("event") == "created"
                                 and m["pending"]["id"] == pid)
                r = await asyncio.wait_for(http.post(f"/api/assistant/pending/{pid}/reject"), TIMEOUT)
                assert r.status_code == 200
                await recv_until(ws, lambda m: m.get("type") == "assistant_pending" and m.get("event") == "rejected"
                                 and m["pending"]["id"] == pid)

                pid = await ask(DECOR)
                await recv_until(ws, lambda m: m.get("type") == "assistant_pending" and m.get("event") == "created"
                                 and m["pending"]["id"] == pid)
                shift_clock(monkeypatch, pending_mod.TTL_S + 5)
                assert (await asyncio.wait_for(http.get("/api/assistant/pending"), TIMEOUT)).json() == []
                await recv_until(ws, lambda m: m.get("type") == "assistant_pending" and m.get("event") == "expired"
                                 and m["pending"]["id"] == pid)
        assert [c["service"] for c in service_calls(fake_ha)] == ["turn_on"]  # only the confirmed action ran


# ============================================================================ suggestions
def suggestion(kind: str, title: str, payload: dict[str, Any]) -> dict[str, Any]:
    return {"kind": kind, "title": title, "reason": "常一起做", "payload": payload}


SCENE_OK = suggestion("scene", "晚上全关", {"name": "全关", "actions": [{"device": BED, "action": "turn_off", "params": {}}]})
SCHED_OK = suggestion("schedule", "早上开灯", {"name": "早灯", "days": [1, 2], "at": "07:00", "then": sched_then()})
AUTO_OK = suggestion("auto", "开门开灯", {"name": "门灯", "actions": [{"device": BED, "action": "turn_on", "params": {}}],
                                       "auto": {"triggers": [{"device": DECOR, "kind": "state", "to": True}]}})
SCENE_BAD = suggestion("scene", "坏设备", {"name": "坏", "actions": [{"device": "ghost", "action": "turn_off", "params": {}}]})
CHARGER_BAD = suggestion("scene", "充电", {"name": "充", "actions": [{"device": CHARGER, "action": "start", "params": {}}]})
UNKNOWN_KIND = suggestion("routine", "未知类型", {"name": "x"})
MISSING_PAYLOAD = {"kind": "scene", "title": "没有 payload", "reason": "x"}


async def refresh(env) -> httpx.Response:
    return await asyncio.wait_for(env.http.post("/api/assistant/suggestions/refresh"), TIMEOUT)


async def test_refresh_keeps_valid_suggestions_and_drops_invalid_ones(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_OK, SCENE_BAD, SCHED_OK, CHARGER_BAD, AUTO_OK]},
                                      ensure_ascii=False)))
        env.gemini.add(txt('{"suggestions": []}'))  # repair round (dropped items): nothing repairable
        r = await refresh(env)
        assert r.status_code == 200, r.text
        kinds = sorted((s["kind"], s["title"]) for s in r.json())
        assert kinds == sorted([("scene", "晚上全关"), ("schedule", "早上开灯"), ("auto", "开门开灯")]), kinds
        req = env.gemini.requests[0]["body"]
        assert req["generationConfig"]["responseMimeType"] == "application/json"
        assert "responseSchema" in req["generationConfig"]


async def test_unknown_kind_and_missing_payload_are_dropped(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [UNKNOWN_KIND, MISSING_PAYLOAD, SCHED_OK]})))
        env.gemini.add(txt('{"suggestions": []}'))  # repair round (dropped items): nothing repairable
        assert [s["title"] for s in (await refresh(env)).json()] == ["早上开灯"]


async def test_invalid_entries_do_not_use_up_the_five_slots(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        extra = [suggestion("scene", f"晚上全关{i}", SCENE_OK["payload"]) for i in range(1, 3)]  # distinct titles
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_BAD, CHARGER_BAD, SCENE_OK, SCHED_OK, AUTO_OK, *extra]},
                                      ensure_ascii=False)))
        assert len((await refresh(env)).json()) == 5


async def test_refresh_caps_suggestions_at_five(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        many = [suggestion("scene", f"晚上全关{i}", SCENE_OK["payload"]) for i in range(8)]  # distinct titles
        env.gemini.add(txt(json.dumps({"suggestions": many})))
        assert len((await refresh(env)).json()) == 5


async def test_refresh_context_has_aliases_not_entity_ids(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt('{"suggestions": []}'))
        assert (await refresh(env)).json() == []
        text = env.gemini.requests[0]["body"]["contents"][0]["parts"][0]["text"]
        assert BED in text and "light.bed_light" not in text and "switch." not in text


async def test_suggestion_without_array_clears_list(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_OK]})))
        assert len((await refresh(env)).json()) == 1
        env.gemini.add(txt('{"suggestions": "oops"}'))
        r = await refresh(env)
        assert r.status_code == 200 and r.json() == []
        assert (await get(env, "/api/assistant/suggestions")).json() == []


async def test_refresh_with_invalid_json_is_502_and_keeps_old_list(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_OK]})))
        await refresh(env)
        env.gemini.add(txt("这不是 JSON"))
        r = await refresh(env)
        assert r.status_code == 502 and r.json()["code"] == "assistant_bad_response", r.text
        assert len((await get(env, "/api/assistant/suggestions")).json()) == 1


async def test_second_refresh_while_running_is_409(fake_ha: FakeHA, tmp_path: Path):
    hold = Hold(txt('{"suggestions": []}'))
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(hold)
        first = asyncio.create_task(refresh(env))
        await asyncio.wait_for(hold.started.wait(), TIMEOUT)
        r = await refresh(env)
        assert r.status_code == 409 and r.json()["code"] == "assistant_busy"
        hold.release.set()
        assert (await asyncio.wait_for(first, TIMEOUT)).status_code == 200
        env.gemini.add(txt('{"suggestions": []}'))
        assert (await refresh(env)).status_code == 200


async def test_refresh_over_quota_is_429_without_gemini_call(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path, assistant_daily_request_limit=1) as env:
        env.gemini.add(txt("好"))
        await chat(env, "先用掉配额")
        r = await refresh(env)
        assert r.status_code == 429 and r.json()["code"] == "assistant_quota"
        assert len(env.gemini.requests) == 1


async def test_accept_scene_schedule_and_auto_then_dismiss(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_OK, SCHED_OK, AUTO_OK]}, ensure_ascii=False)))
        items = (await refresh(env)).json()
        by_title = {s["title"]: s["id"] for s in items}
        r = await post(env, f"/api/assistant/suggestions/{by_title['晚上全关']}/accept")
        assert r.status_code == 200 and r.json()["kind"] == "scene", r.text
        r = await post(env, f"/api/assistant/suggestions/{by_title['早上开灯']}/accept")
        assert r.status_code == 200 and r.json()["kind"] == "schedule", r.text
        r = await post(env, f"/api/assistant/suggestions/{by_title['开门开灯']}/accept")
        assert r.status_code == 200, r.text
        assert [s["name"] for s in await scenes(env)] == ["全关", "门灯"]
        assert next(s for s in await scenes(env) if s["name"] == "门灯")["auto"] is not None
        assert [s["name"] for s in await schedules(env)] == ["早灯"]
        assert (await post(env, f"/api/assistant/suggestions/{by_title['晚上全关']}/accept")).status_code == 404
        assert (await get(env, "/api/assistant/suggestions")).json() == []


async def test_dismiss_removes_suggestion_and_creates_nothing(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_OK]})))
        sid = (await refresh(env)).json()[0]["id"]
        assert (await post(env, f"/api/assistant/suggestions/{sid}/dismiss")).json() == {"ok": True}
        assert (await get(env, "/api/assistant/suggestions")).json() == []
        assert (await post(env, f"/api/assistant/suggestions/{sid}/dismiss")).status_code == 404
        assert await scenes(env) == []


async def test_accept_of_suggestion_whose_scene_vanished_is_422_and_stays_open(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        sid_scene = await make_scene(env, "参照的场景")
        env.gemini.add(txt(json.dumps({"suggestions": [suggestion("schedule", "引用", {
            "name": "引用定时", "days": [1], "at": "06:00", "then": {"scene": sid_scene}})]})))
        sugg = (await refresh(env)).json()[0]["id"]
        assert (await delete(env, f"/api/scenes/{sid_scene}")).status_code == 204
        r = await post(env, f"/api/assistant/suggestions/{sugg}/accept")
        assert r.status_code == 422 and r.json()["code"] == "assistant_invalid", r.text
        assert await schedules(env) == []
        assert len((await get(env, "/api/assistant/suggestions")).json()) == 1


async def test_refresh_writes_daily_stats_snapshot_row(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt('{"suggestions": []}'))
        await refresh(env)
        day = env.svc._today()
        con = sqlite3.connect(str(tmp_path / "hub.db"))
        try:
            rows = con.execute("SELECT day, stats FROM assistant_stats").fetchall()
        finally:
            con.close()
        assert [r[0] for r in rows] == [day]
        stats = json.loads(rows[0][1])
        assert {"generated", "days", "manual_actions", "repeated_sequences", "left_on_long"} <= set(stats)


async def test_ws_suggestions_event_after_refresh_accept_and_dismiss(fake_ha: FakeHA, tmp_path: Path):
    await seed(fake_ha)
    gemini = Gemini()
    app = make_app(fake_ha, tmp_path, gemini)
    async with serve(app) as port:
        await seed_user_actions(app)
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=TIMEOUT, headers=AUTH) as http:
            async with connect(f"ws://127.0.0.1:{port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
                await recv_until(ws, lambda m: m.get("type") == "snapshot")
                gemini.add(txt(json.dumps({"suggestions": [SCENE_OK, SCHED_OK]})))
                items = (await asyncio.wait_for(http.post("/api/assistant/suggestions/refresh"), TIMEOUT)).json()
                msg = await recv_until(ws, lambda m: m.get("type") == "assistant_suggestions" and m.get("count") == 2)
                assert msg[-1]["count"] == 2
                sid = items[0]["id"]
                assert (await asyncio.wait_for(http.post(f"/api/assistant/suggestions/{sid}/dismiss"), TIMEOUT)).status_code == 200
                await recv_until(ws, lambda m: m.get("type") == "assistant_suggestions" and m.get("count") == 1)


# ============================================================================ refresh: skip, warnings, repair, status
async def status_suggestions(env) -> dict[str, Any] | None:
    return (await get(env, "/api/assistant/status")).json()["suggestions_last_refresh"]


async def test_not_enough_data_skips_gemini_and_keeps_the_previous_list(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:  # no user actions: no manual actions, no repeated sequences
        prev = {"id": "keep01", "created_at": time.time(), "kind": "scene", "title": "旧建议", "reason": "x",
                "payload": SCENE_OK["payload"]}
        await env.svc.store.replace_suggestions([prev])
        items = (await refresh(env)).json()
        assert env.gemini.requests == []  # Gemini never called
        assert [i["id"] for i in items] == ["keep01"]
        st = await status_suggestions(env)
        assert st["reasons"] == ["not_enough_data"] and st["returned"] == 0 and st["valid"] == 0
        assert st["dropped"] == 0 and st["repaired"] == 0


async def test_dropped_suggestion_is_logged_at_warning_with_its_reason(fake_ha: FakeHA, tmp_path: Path, caplog):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_BAD]})), txt('{"suggestions": []}'))
        with caplog.at_level(logging.WARNING):
            await refresh(env)
        hits = [r for r in caplog.records if r.levelno == logging.WARNING and "dropped invalid assistant suggestion" in r.getMessage()]
        assert hits, [r.getMessage() for r in caplog.records]
        assert "ghost" in hits[0].getMessage(), hits[0].getMessage()  # the field error, not just the exception class


async def test_repair_round_fixes_a_dropped_suggestion_with_exactly_one_extra_call(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_BAD]})), txt(json.dumps({"suggestions": [SCENE_OK]})))
        items = (await refresh(env)).json()
        assert [i["title"] for i in items] == ["晚上全关"]
        assert len(env.gemini.requests) == 2  # the first response and the single repair request
        repair_text = env.gemini.requests[1]["body"]["contents"][0]["parts"][0]["text"]
        assert "ghost" in repair_text  # the dropped item and its error were sent back
        st = await status_suggestions(env)
        assert (st["returned"], st["valid"], st["dropped"], st["repaired"]) == (1, 1, 0, 1), st


async def test_no_repair_round_when_the_daily_quota_is_used_up(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path, assistant_daily_request_limit=1) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_BAD]})))
        assert (await refresh(env)).json() == []
        assert len(env.gemini.requests) == 1  # quota spent by the first call: no repair request
        st = await status_suggestions(env)
        assert st["dropped"] == 1 and st["repaired"] == 0


async def test_repair_round_failure_is_swallowed_and_the_refresh_succeeds(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_OK, SCENE_BAD]})), txt("这不是 JSON"))
        r = await refresh(env)
        assert r.status_code == 200, r.text
        assert [i["title"] for i in r.json()] == ["晚上全关"]
        assert len(env.gemini.requests) == 2
        st = await status_suggestions(env)
        assert (st["valid"], st["dropped"], st["repaired"]) == (1, 1, 0), st


async def test_status_carries_suggestions_last_refresh_with_the_documented_shape(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        assert (await status_suggestions(env)) is None  # before any refresh
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_OK] + [SCENE_BAD] * 7})), txt('{"suggestions": []}'))
        assert len((await refresh(env)).json()) == 1
        st = await status_suggestions(env)
        assert set(st) == {"at", "returned", "valid", "dropped", "repaired", "reasons"}, st
        assert st["returned"] == 8 and st["valid"] == 1 and st["repaired"] == 0
        assert isinstance(datetime.fromisoformat(st["at"]), datetime)
        assert 1 <= len(st["reasons"]) <= 5 and all(isinstance(x, str) for x in st["reasons"])


async def test_status_dropped_counts_every_first_round_invalid_item_the_repair_did_not_recover(fake_ha: FakeHA, tmp_path: Path):
    """dropped = first-round invalid items not recovered by repair (invalid - repaired), even when the repair omits them."""
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_OK] + [SCENE_BAD] * 7})), txt('{"suggestions": []}'))
        assert len((await refresh(env)).json()) == 1
        st = await status_suggestions(env)
        assert (st["valid"], st["repaired"], st["dropped"]) == (1, 0, 7), st


async def test_status_dropped_after_partial_repair_is_invalid_minus_repaired(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE_BAD, SCENE_BAD]})),
                       txt(json.dumps({"suggestions": [SCENE_OK]})))  # one of the two repaired, one omitted
        assert [i["title"] for i in (await refresh(env)).json()] == ["晚上全关"]
        st = await status_suggestions(env)
        assert (st["valid"], st["repaired"], st["dropped"]) == (1, 1, 1), st
