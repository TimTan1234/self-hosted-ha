"""Gemini assistant core (app/assistant/*, app/api/assistant_routes.py): disabled mode, request format, tool loop and
policy, upstream errors, quota, busy guard, conversations, secret hygiene. Gemini is scripted with httpx.MockTransport
(``assistant_support.Gemini``); HA is FakeHA. Pending / voice / TTS / proposals live in the other test_assistant_*.py.
Every await has a timeout."""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.assistant import pending as pending_mod
from assistant_support import (
    shift_clock,
    AUTH, BED, CHARGER, DECOR, FAN, GEMINI_KEY, HUB_PUBLIC, OTHER_AUTH, OTHER_TOKEN, PHONE_TOKEN, PURIFIER, TIMEOUT,
    TV, AC, WINDOW, Gemini, Hold, anon_client, boot, chat, delete, fc, get, post, service_calls, txt,
)
from fake_ha import VALID_TOKEN, FakeHA

EXPECTED_TOOLS = {
    "list_rooms_and_devices", "get_device_state", "get_history", "get_activity", "list_scenes", "list_schedules",
    "control_device", "run_scene", "propose_scene", "propose_scene_update", "propose_schedule", "propose_delete",
}


async def activity(env, **q: Any) -> list[dict[str, Any]]:
    qs = "&".join(f"{k}={v}" for k, v in {"limit": 500, **q}.items())
    r = await get(env, f"/api/activity?{qs}")
    assert r.status_code == 200, r.text
    return r.json()


async def make_scene(env, name: str, device: str, action: str = "turn_off") -> str:
    r = await post(env, "/api/scenes", json={"name": name, "actions": [{"device": device, "action": action, "params": {}}]})
    assert r.status_code == 201, r.text
    return r.json()["id"]


# ============================================================================ disabled
DISABLED_CALLS = [
    ("post", "/api/assistant/chat", {"json": {"text": "hi"}}),
    ("post", "/api/assistant/voice", {"content": b"abc", "headers": {"Content-Type": "audio/wav"}}),
    ("post", "/api/assistant/speak", {"json": {"text": "hi"}}),
    ("get", "/api/assistant/conversations/" + "a" * 32, {}),
    ("delete", "/api/assistant/conversations/" + "a" * 32, {}),
    ("get", "/api/assistant/pending", {}),
    ("post", "/api/assistant/pending/abc/confirm", {}),
    ("post", "/api/assistant/pending/abc/reject", {}),
    ("get", "/api/assistant/suggestions", {}),
    ("post", "/api/assistant/suggestions/refresh", {}),
    ("post", "/api/assistant/suggestions/abc/accept", {}),
    ("post", "/api/assistant/suggestions/abc/dismiss", {}),
]


async def test_disabled_every_endpoint_is_503_and_status_is_200(fake_ha: FakeHA, tmp_path: Path):
    gemini = Gemini()
    async with boot(fake_ha, tmp_path, gemini, key="") as env:
        for method, path, kw in DISABLED_CALLS:
            r = await asyncio.wait_for(getattr(env.http, method)(path, **kw), TIMEOUT)
            assert r.status_code == 503, (method, path, r.text)
            assert r.json()["code"] == "assistant_disabled", (method, path, r.text)
        status = await get(env, "/api/assistant/status")
        assert status.status_code == 200
        assert status.json()["enabled"] is False
        assert gemini.requests == [], "disabled assistant must not call Gemini"


@pytest.mark.parametrize("uri,key,remaining,configured,available", [
    ("", GEMINI_KEY, 60, False, True),
    ("tcp://wake.local:10400", "", 60, False, False),
    ("bad://invalid", GEMINI_KEY, 60, False, True),
    ("tcp://wake.local:10400", GEMINI_KEY, 5, True, True),
    ("tcp://wake.local:10400", GEMINI_KEY, 4, True, False),
])
async def test_status_only_exposes_wake_capabilities(fake_ha, tmp_path, uri, key, remaining, configured, available):
    async with asyncio.timeout(10), boot(fake_ha, tmp_path, key=key, wakeword_uri=uri, live_daily_seconds=remaining) as env:
        response = await get(env, "/api/assistant/status")
        assert response.json()["wakeword_enabled"] is configured
        assert response.json()["live_quota_available"] is available
        assert "wake.local" not in response.text and GEMINI_KEY not in response.text
        assert env.gemini.requests == []


async def test_disabled_audio_fetch_is_503(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path, key="") as env:
        r = await get(env, "/api/assistant/audio/" + "a" * 32)
        assert r.status_code == 503 and r.json()["code"] == "assistant_disabled", r.text


# ============================================================================ request format
async def test_request_carries_key_only_in_header_and_declares_tools(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("好的"))
        r = await chat(env, "你好")
        assert r.status_code == 200, r.text
        req = env.gemini.requests[0]
        assert req["path"] == f"/v1beta/models/{env.svc.settings.gemini_model}:generateContent"
        assert req["headers"]["x-goog-api-key"] == GEMINI_KEY
        assert "key" not in req["url"].lower().split("?")[-1] and GEMINI_KEY not in req["url"]
        assert GEMINI_KEY not in json.dumps(req["body"], ensure_ascii=False)
        decls = req["body"]["tools"][0]["functionDeclarations"]
        assert {d["name"] for d in decls} == EXPECTED_TOOLS  # text chat: no report_transcript
        assert "toolConfig" not in req["body"]


async def test_system_instruction_has_no_tokens_ips_or_public_url(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("好的"))
        await chat(env, "你好")
        system = env.gemini.requests[0]["body"]["systemInstruction"]["parts"][0]["text"]
        for secret in (PHONE_TOKEN, OTHER_TOKEN, VALID_TOKEN, GEMINI_KEY, HUB_PUBLIC, "hub.lan", "8007", "127.0.0.1",
                       fake_ha.http_url, "http"):
            assert secret not in system, secret
        assert "http" not in system.lower()


async def test_request_body_never_carries_ha_entity_ids_or_tokens(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("list_rooms_and_devices"), txt("有很多设备"))
        await chat(env, "家里有什么")
        result = json.dumps(env.gemini.last_tool(), ensure_ascii=False)
        assert "light." not in result and "switch." not in result and "entity" not in result
        assert VALID_TOKEN not in json.dumps(env.gemini.bodies(), ensure_ascii=False)


# ============================================================================ tool loop and policy
async def test_light_runs_directly_and_is_logged_as_ai(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("control_device", alias=BED, action="turn_on", params={"brightness": 50}), txt("好的，灯开了"))
        j = (await chat(env, "开床头灯")).json()
        assert j["reply_text"] == "好的，灯开了" and j["pending"] == []
        assert j["actions_done"][0]["ok"] is True
        calls = service_calls(fake_ha)
        assert [(c["domain"], c["service"]) for c in calls] == [("light", "turn_on")]
        assert "light.bed_light" in json.dumps(calls[0])
        acts = await activity(env, source="ai:phone")
        assert any(a["alias"] == BED and a["action"] == "turn_on" and a["source"] == "ai:phone" for a in acts), acts


async def test_fan_runs_directly(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("control_device", alias=FAN, action="turn_on"), txt("风扇开了"))
        j = (await chat(env, "开风扇")).json()
        assert j["pending"] == [] and j["actions_done"][0]["ok"] is True
        assert [(c["domain"], c["service"]) for c in service_calls(fake_ha)] == [("fan", "turn_on")]


async def test_purifier_switch_runs_directly_because_displayed_as_purifier(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("control_device", alias=PURIFIER, action="turn_on"), txt("净化器开了"))
        j = (await chat(env, "开净化器")).json()
        assert j["pending"] == [] and j["actions_done"][0]["ok"] is True
        assert [(c["domain"], c["service"]) for c in service_calls(fake_ha)] == [("switch", "turn_on")]


async def test_plain_switch_is_pending_then_confirm_executes_once(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("control_device", alias=DECOR, action="turn_on"), txt("已提交，等你确认"))
        j = (await chat(env, "开装饰灯")).json()
        assert j["actions_done"] == [] and len(j["pending"]) == 1
        assert service_calls(fake_ha) == []
        pid = j["pending"][0]["id"]
        r = await post(env, f"/api/assistant/pending/{pid}/confirm")
        assert r.status_code == 200 and r.json()["ok"] is True, r.text
        assert [(c["domain"], c["service"]) for c in service_calls(fake_ha)] == [("switch", "turn_on")]
        acts = await activity(env, source="ai:phone")
        assert any(a["alias"] == DECOR and a["action"] == "turn_on" for a in acts)
        again = await post(env, f"/api/assistant/pending/{pid}/confirm")
        assert again.status_code == 404 and again.json()["code"] == "assistant_pending_not_found"
        assert len(service_calls(fake_ha)) == 1


async def test_reject_drops_action_and_second_answer_is_404(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("control_device", alias=DECOR, action="turn_off"), txt("好"))
        pid = (await chat(env, "关装饰灯")).json()["pending"][0]["id"]
        r = await post(env, f"/api/assistant/pending/{pid}/reject")
        assert r.status_code == 200 and r.json()["pending"]["status"] == "rejected", r.text
        assert (await post(env, f"/api/assistant/pending/{pid}/confirm")).status_code == 404
        assert (await post(env, f"/api/assistant/pending/{pid}/reject")).status_code == 404
        assert service_calls(fake_ha) == []
        assert (await get(env, "/api/assistant/pending")).json() == []


async def test_expired_pending_returns_410_and_executes_nothing(fake_ha: FakeHA, tmp_path: Path, monkeypatch):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("control_device", alias=DECOR, action="turn_on"), txt("好"))
        pid = (await chat(env, "开装饰灯")).json()["pending"][0]["id"]
        shift_clock(monkeypatch, pending_mod.TTL_S + 5)
        r = await post(env, f"/api/assistant/pending/{pid}/confirm")
        assert r.status_code == 410 and r.json()["code"] == "assistant_pending_expired", r.text
        assert (await post(env, f"/api/assistant/pending/{pid}/confirm")).status_code == 404
        assert service_calls(fake_ha) == []


@pytest.mark.parametrize("alias, action, params, pending_kind", [
    (AC, "set_mode", {"mode": "cool"}, "control"),
    (WINDOW, "open", {}, "control"),
    (TV, "set_volume", {"volume": 30}, "control"),
    (CHARGER, "set_current", {"current_a": 10}, "control"),
])
async def test_non_light_devices_become_pending_not_executed(fake_ha: FakeHA, tmp_path: Path, alias, action, params,
                                                             pending_kind):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("control_device", alias=alias, action=action, params=params), txt("已提交"))
        j = (await chat(env, "操作一下")).json()
        assert j["actions_done"] == [], j
        assert [p["kind"] for p in j["pending"]] == [pending_kind], j
        assert service_calls(fake_ha) == []


async def test_run_scene_runs_directly(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        sid = await make_scene(env, "晚安", BED, "turn_off")
        env.gemini.add(fc("run_scene", id=sid), txt("晚安"))
        j = (await chat(env, "晚安")).json()
        assert j["pending"] == [] and j["actions_done"][0]["scene"] == sid and j["actions_done"][0]["ok"] is True
        assert [(c["domain"], c["service"]) for c in service_calls(fake_ha)] == [("light", "turn_off")]


@pytest.mark.parametrize("action", ["start", "stop", "schedule"])
async def test_charger_start_stop_schedule_refused_and_nothing_runs(fake_ha: FakeHA, tmp_path: Path, action: str):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("control_device", alias=CHARGER, action=action), txt("充电桩需要你自己操作"))
        j = (await chat(env, "充电")).json()
        assert j["actions_done"] == [] and j["pending"] == []
        assert "refused" in env.gemini.last_tool()["error"]
        assert service_calls(fake_ha) == []


async def test_unknown_alias_error_is_fed_back_to_model(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("control_device", alias="ghost.lamp", action="turn_on"), txt("找不到这个设备"))
        j = (await chat(env, "开幽灵灯")).json()
        assert j["reply_text"] == "找不到这个设备" and j["actions_done"] == [] and j["pending"] == []
        assert env.gemini.last_tool()["error"] == "unknown device 'ghost.lamp'"
        assert service_calls(fake_ha) == []


async def test_tool_rounds_are_bounded_to_six(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(*[fc("list_rooms_and_devices") for _ in range(6)], txt("最终回答"))
        j = (await chat(env, "一直查")).json()
        assert j["reply_text"] == "最终回答"
        reqs = env.gemini.requests
        assert len(reqs) == 7  # 6 tool rounds + 1 forced plain answer
        assert all("toolConfig" not in r["body"] for r in reqs[:6])
        assert reqs[6]["body"]["toolConfig"] == {"functionCallingConfig": {"mode": "NONE"}}


async def test_model_that_keeps_calling_tools_stops_after_seven_requests(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(*[fc("list_rooms_and_devices") for _ in range(7)])
        r = await chat(env, "无限循环")
        assert r.status_code == 200, r.text
        assert len(env.gemini.requests) == 7 and r.json()["reply_text"]


# ============================================================================ upstream errors
async def test_429_and_503_are_retried_once(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(429, txt("重试成功"))
        r = await chat(env, "a")
        assert r.status_code == 200 and r.json()["reply_text"] == "重试成功"
        assert len(env.gemini.requests) == 2
        env.gemini.add(503, txt("又成功"))
        assert (await chat(env, "b")).json()["reply_text"] == "又成功"


async def test_two_503_map_to_502_upstream(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(503, 503)
        r = await chat(env, "a")
        assert r.status_code == 502 and r.json()["code"] == "assistant_upstream", r.text
        assert len(env.gemini.requests) == 2


async def test_two_429_map_to_429_rate_limited_not_quota(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(429, 429)
        r = await chat(env, "a")
        assert r.status_code == 429 and r.json()["code"] == "assistant_rate_limited", r.text
        assert len(env.gemini.requests) == 2


@pytest.mark.parametrize("status, code, http", [
    (401, "assistant_auth", 502), (403, "assistant_auth", 502), (404, "assistant_model", 502),
    (400, "assistant_bad_request", 502),
])
async def test_client_errors_are_not_retried_and_mapped(fake_ha: FakeHA, tmp_path: Path, status, code, http):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(status)
        r = await chat(env, "a")
        assert r.status_code == http and r.json()["code"] == code, r.text
        assert len(env.gemini.requests) == 1


async def test_timeout_maps_to_504(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(httpx.ReadTimeout("slow"))
        r = await chat(env, "a")
        assert r.status_code == 504 and r.json()["code"] == "assistant_timeout", r.text


async def test_network_error_maps_to_502_unreachable(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(httpx.ConnectError("no route"))
        r = await chat(env, "a")
        assert r.status_code == 502 and r.json()["code"] == "assistant_unreachable", r.text


@pytest.mark.parametrize("item, code, http", [
    ({"candidates": []}, "assistant_empty", 502),
    ({}, "assistant_empty", 502),
    ({"promptFeedback": {"blockReason": "SAFETY"}}, "assistant_blocked", 422),
    (httpx.Response(200, text="<html>not json</html>"), "assistant_bad_response", 502),
])
async def test_unusable_answer_is_mapped_not_crashing(fake_ha: FakeHA, tmp_path: Path, item, code, http):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(item)
        r = await chat(env, "a")
        assert r.status_code == http and r.json()["code"] == code, r.text


# ============================================================================ quota
async def test_quota_counts_every_gemini_request_including_tool_rounds(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path, assistant_daily_request_limit=3) as env:
        env.gemini.add(fc("list_rooms_and_devices"), txt("一"))
        await chat(env, "a")
        assert (await get(env, "/api/assistant/status")).json()["requests_today"] == 2
        env.gemini.add(txt("二"))
        await chat(env, "b")
        st = (await get(env, "/api/assistant/status")).json()
        assert st["requests_today"] == 3 and st["daily_limit"] == 3
        sent = len(env.gemini.requests)
        r = await chat(env, "c")
        assert r.status_code == 429 and r.json()["code"] == "assistant_quota", r.text
        assert len(env.gemini.requests) == sent, "over-quota request must not reach Gemini"


async def test_tts_request_counts_toward_quota(fake_ha: FakeHA, tmp_path: Path):
    from assistant_support import wav_part

    async with boot(fake_ha, tmp_path, assistant_daily_request_limit=2) as env:
        env.gemini.add(wav_part(b"\x00\x00" * 10))
        assert (await post(env, "/api/assistant/speak", json={"text": "你好"})).status_code == 200
        assert (await get(env, "/api/assistant/status")).json()["requests_today"] == 1
        env.gemini.add(txt("好"))
        assert (await chat(env, "a")).status_code == 200
        assert (await chat(env, "b")).status_code == 429


async def test_quota_resets_on_next_local_day(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path, assistant_daily_request_limit=1) as env:
        env.gemini.add(txt("一"))
        assert (await chat(env, "a")).status_code == 200
        assert (await chat(env, "b")).status_code == 429
        env.svc._today = lambda: "2099-01-01"  # next local day
        env.gemini.add(txt("二"))
        assert (await chat(env, "c")).status_code == 200
        assert (await get(env, "/api/assistant/status")).json()["requests_today"] == 1


async def test_quota_persisted_across_restart(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path, assistant_daily_request_limit=2) as env:
        env.gemini.add(txt("一"))
        assert (await chat(env, "a")).status_code == 200
    async with boot(fake_ha, tmp_path, assistant_daily_request_limit=2) as env:
        assert (await get(env, "/api/assistant/status")).json()["requests_today"] == 1
        env.gemini.add(txt("二"))
        assert (await chat(env, "b")).status_code == 200
        r = await chat(env, "c")
        assert r.status_code == 429 and r.json()["code"] == "assistant_quota"


async def test_retry_request_is_counted_in_quota(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(429, txt("ok"))
        assert (await chat(env, "a")).status_code == 200
        assert (await get(env, "/api/assistant/status")).json()["requests_today"] == 2


# ============================================================================ busy guard
async def test_same_user_second_request_is_409_while_first_runs(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        hold = Hold(txt("第一句完成"))
        env.gemini.add(hold)
        first = asyncio.create_task(chat(env, "第一句"))
        await asyncio.wait_for(hold.started.wait(), TIMEOUT)
        second = await chat(env, "第二句")
        assert second.status_code == 409 and second.json()["code"] == "assistant_busy", second.text
        hold.release.set()
        r = await asyncio.wait_for(first, TIMEOUT)
        assert r.status_code == 200 and r.json()["reply_text"] == "第一句完成"
        env.gemini.add(txt("第三句完成"))
        assert (await chat(env, "第三句")).status_code == 200


async def test_other_user_is_not_blocked_by_running_request(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        hold = Hold(txt("慢的"))
        env.gemini.add(hold, txt("快的"))
        slow = asyncio.create_task(chat(env, "慢"))
        await asyncio.wait_for(hold.started.wait(), TIMEOUT)
        r = await asyncio.wait_for(env.http.post("/api/assistant/chat", json={"text": "快"}, headers=OTHER_AUTH), TIMEOUT)
        assert r.status_code == 200 and r.json()["reply_text"] == "快的", r.text
        hold.release.set()
        assert (await asyncio.wait_for(slow, TIMEOUT)).status_code == 200


async def test_guard_released_after_upstream_failure(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(500, 500, txt("恢复"))
        assert (await chat(env, "a")).status_code == 502
        assert (await chat(env, "b")).json()["reply_text"] == "恢复"


async def test_guard_released_after_cancelled_request(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        hold = Hold(txt("不会送达"))
        env.gemini.add(hold, txt("取消后可用"))
        task = asyncio.create_task(chat(env, "会被取消"))
        await asyncio.wait_for(hold.started.wait(), TIMEOUT)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, TIMEOUT)
        r = await chat(env, "再来")
        assert r.status_code == 200 and r.json()["reply_text"] == "取消后可用", r.text


# ============================================================================ conversations
async def test_multi_turn_context_is_sent_back_to_gemini(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("开好了"), txt("不客气"))
        first = (await chat(env, "开床头灯")).json()
        cid = first["conversation_id"]
        await chat(env, "谢谢", conversation_id=cid)
        contents = env.gemini.requests[1]["body"]["contents"]
        assert [c["role"] for c in contents] == ["user", "model", "user"]
        assert contents[0]["parts"][0]["text"] == "开床头灯"
        assert contents[1]["parts"][0]["text"] == "开好了"
        assert contents[2]["parts"][0]["text"] == "谢谢"


async def test_conversation_keeps_last_20_turns(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(*[txt(f"回{i}") for i in range(11)])
        cid = (await chat(env, "问0")).json()["conversation_id"]
        for i in range(1, 11):
            assert (await chat(env, f"问{i}", conversation_id=cid)).status_code == 200
        turns = (await get(env, f"/api/assistant/conversations/{cid}")).json()["turns"]
        assert len(turns) == 20
        assert turns[0]["text"] == "问1" and turns[-1]["text"] == "回10"
        assert len(env.gemini.requests[-1]["body"]["contents"]) == 21  # 20 stored turns + the new message


async def test_conversation_get_and_delete(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("好"))
        cid = (await chat(env, "你好")).json()["conversation_id"]
        got = await get(env, f"/api/assistant/conversations/{cid}")
        assert got.status_code == 200 and got.json()["conversation_id"] == cid and len(got.json()["turns"]) == 2
        assert (await delete(env, f"/api/assistant/conversations/{cid}")).status_code == 204
        assert (await get(env, f"/api/assistant/conversations/{cid}")).status_code == 404
        assert (await delete(env, f"/api/assistant/conversations/{cid}")).status_code == 404


async def test_conversation_is_private_to_its_user(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("好"))
        cid = (await chat(env, "秘密")).json()["conversation_id"]
        assert (await get(env, f"/api/assistant/conversations/{cid}", OTHER_AUTH)).status_code == 404
        assert (await delete(env, f"/api/assistant/conversations/{cid}", OTHER_AUTH)).status_code == 404
        env.gemini.add(txt("不该发生"))
        r = await asyncio.wait_for(env.http.post("/api/assistant/chat", json={"text": "x", "conversation_id": cid},
                                                 headers=OTHER_AUTH), TIMEOUT)
        assert r.status_code == 404 and r.json()["code"] == "assistant_conversation_not_found"
        assert len(env.gemini.requests) == 1
        assert (await get(env, f"/api/assistant/conversations/{cid}")).status_code == 200


async def test_unknown_conversation_id_is_404(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        r = await chat(env, "x", conversation_id="0" * 32)
        assert r.status_code == 404 and r.json()["code"] == "assistant_conversation_not_found"


async def test_conversation_expires_after_seven_days(fake_ha: FakeHA, tmp_path: Path, monkeypatch):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("好"))
        cid = (await chat(env, "你好")).json()["conversation_id"]
        shift_clock(monkeypatch, 6 * 86400)
        assert (await get(env, f"/api/assistant/conversations/{cid}")).status_code == 200
        shift_clock(monkeypatch, 8 * 86400)
        r = await get(env, f"/api/assistant/conversations/{cid}")
        assert r.status_code == 404 and r.json()["code"] == "assistant_conversation_not_found"


# ============================================================================ secret hygiene
async def test_api_key_never_reaches_logs_responses_activity_or_database(fake_ha: FakeHA, tmp_path: Path, caplog):
    caplog.set_level(logging.DEBUG)
    bodies: list[str] = []
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("list_rooms_and_devices"), txt("好"), 401, 503, 503)
        bodies.append((await chat(env, "一")).text)
        bodies.append((await chat(env, "二", conversation_id=json.loads(bodies[0])["conversation_id"])).text)  # 401 path
        bodies.append((await chat(env, "三")).text)  # 503, 503
        bodies.append((await get(env, "/api/assistant/status")).text)
        bodies.append(json.dumps(await activity(env)))
        bodies.append(json.dumps((await get(env, "/api/assistant/pending")).json()))
    assert any(r.name.startswith("app") or r.name == "httpx" for r in caplog.records), "nothing was logged"
    for blob in bodies + [caplog.text]:
        assert GEMINI_KEY not in blob
    for name in ("hub.db", "hub.db-wal"):
        path = tmp_path / name
        if path.exists():
            assert GEMINI_KEY.encode() not in path.read_bytes(), name
    for path in (tmp_path / "config").rglob("*"):
        assert path.is_dir() or GEMINI_KEY.encode() not in path.read_bytes()


async def test_api_key_absent_from_error_bodies_of_disabled_and_auth_failures(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path, key="") as env:
        r = await chat(env, "a")
        assert GEMINI_KEY not in r.text
        assert GEMINI_KEY not in (await get(env, "/api/assistant/status")).text


async def test_whitespace_only_chat_text_is_rejected_before_gemini(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("不该调用"))
        r = await chat(env, "   ")
        assert r.status_code == 422, r.text
        assert env.gemini.requests == []
