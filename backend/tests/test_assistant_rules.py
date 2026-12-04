"""Assistant action rules: ``is_direct`` and display_as, run_scene direct only when every action is direct, stale
confirm of scene edits (fingerprint, 409 assistant_stale), redaction of tool results and stored turns, get_activity
without assistant rows, function call ids. Gemini scripted, HA is FakeHA. Every await has a timeout."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.assistant.tools import NOTICE, is_direct
from assistant_support import (
    AUTH, BED, DECOR, FAN, FAN_AC, FAN_PLUG, FAN_WINDOW, PURIFIER, TIMEOUT, TV, WINDOW, boot, chat, delete, fc,
    fc_id, get, post, service_calls, txt,
)
from fake_ha import FakeHA
from support import wait_until


def act(device: str, action: str, **params: Any) -> dict[str, Any]:
    return {"device": device, "action": action, "params": params}


async def make_scene(env, name: str, actions: list[dict[str, Any]]) -> str:
    r = await post(env, "/api/scenes", json={"name": name, "actions": actions})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def scene_list(env) -> list[dict[str, Any]]:
    return (await get(env, "/api/scenes")).json()


def calls(fake_ha: FakeHA) -> list[tuple[str, str]]:
    return [(c["domain"], c["service"]) for c in service_calls(fake_ha)]


# ============================================================================ 1. is_direct (pure rule)
@pytest.mark.parametrize("type_, display, action, direct", [
    ("light", None, "turn_on", True),
    ("light", "plug", "set_brightness", True),
    ("fan", None, "set_percentage", True),
    ("switch", "purifier", "turn_on", True),
    ("switch", "fan", "turn_off", True),
    ("switch", "light", "toggle", True),
    ("switch", "fan", "set_direction", False),  # not a plain on/off action
    ("switch", None, "turn_on", False),  # plain switch: confirmation needed
    ("switch", "heater", "turn_on", False),  # display_as not in the direct set
    ("cover", "fan", "open", False),  # display_as alone never grants direct control
    ("climate", "fan", "set_mode", False),
    ("media_player", "fan", "play_media", False),
    ("ev_charger", "fan", "set_current", False),
    ("vehicle", "light", "turn_on", False),
])
def test_is_direct_is_decided_by_real_type_and_display_for_switch_only(type_, display, action, direct):
    assert is_direct(type_, display, action) is direct


# ============================================================================ 1. display_as through control_device
@pytest.mark.parametrize("alias, action, direct", [
    (FAN_PLUG, "turn_on", True),
    (FAN_PLUG, "turn_off", True),
    (FAN_PLUG, "toggle", True),
    (PURIFIER, "turn_off", True),
    (FAN_WINDOW, "open", False),  # cover displayed as fan: pending
    (FAN_AC, "set_mode", False),  # climate displayed as fan: pending
])
async def test_display_as_grants_direct_only_for_switch_plain_actions(fake_ha: FakeHA, tmp_path: Path, alias, action, direct):
    await fake_ha.set_state("switch.fan_plug", "off", {"friendly_name": "Fan plug"})
    async with boot(fake_ha, tmp_path) as env:
        params = {"mode": "cool"} if action == "set_mode" else {}
        env.gemini.add(fc("control_device", alias=alias, action=action, params=params), txt("好"))
        j = (await chat(env, "操作")).json()
        if direct:
            assert j["pending"] == [] and j["actions_done"][0]["ok"] is True, j
            assert len(service_calls(fake_ha)) == 1
        else:
            assert j["actions_done"] == [] and len(j["pending"]) == 1, j
            assert service_calls(fake_ha) == []


# ============================================================================ 1. run_scene direct only when all direct
SCENES = {
    "light_only": ([act(BED, "turn_on")], True),
    "light_and_purifier": ([act(BED, "turn_on"), act(PURIFIER, "turn_on")], True),
    "light_and_fan_plug_toggle": ([act(BED, "turn_on"), act(FAN_PLUG, "toggle")], True),
    "light_and_plain_switch": ([act(BED, "turn_on"), act(DECOR, "turn_on")], False),
    "light_and_cover": ([act(BED, "turn_on"), act(WINDOW, "open")], False),
}


@pytest.mark.parametrize("key", list(SCENES))
async def test_run_scene_is_direct_only_when_every_action_is_direct(fake_ha: FakeHA, tmp_path: Path, key: str):
    actions, direct = SCENES[key]
    await fake_ha.set_state("switch.fan_plug", "off", {"friendly_name": "Fan plug"})
    async with boot(fake_ha, tmp_path) as env:
        sid = await make_scene(env, key, actions)
        env.gemini.add(fc("run_scene", id=sid), txt("好"))
        j = (await chat(env, "运行")).json()
        if direct:
            assert j["pending"] == [] and j["actions_done"][0]["scene"] == sid and j["actions_done"][0]["ok"] is True, j
            assert len(service_calls(fake_ha)) == len(actions)
        else:
            assert j["actions_done"] == [] and [p["kind"] for p in j["pending"]] == ["run_scene"], j
            assert service_calls(fake_ha) == []


async def test_pending_run_scene_runs_all_actions_only_after_confirm(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        sid = await make_scene(env, "客厅换装", [act(BED, "turn_on"), act(DECOR, "turn_on")])
        env.gemini.add(fc("run_scene", id=sid), txt("已提交，等你确认"))
        pid = (await chat(env, "客厅换装")).json()["pending"][0]["id"]
        assert service_calls(fake_ha) == []
        r = await post(env, f"/api/assistant/pending/{pid}/confirm")
        assert r.status_code == 200, r.text
        assert calls(fake_ha) == [("light", "turn_on"), ("switch", "turn_on")]


async def test_pending_run_scene_is_stale_when_scene_edited_before_confirm(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        sid = await make_scene(env, "会改的场景", [act(BED, "turn_on"), act(DECOR, "turn_on")])
        env.gemini.add(fc("run_scene", id=sid), txt("已提交"))
        pid = (await chat(env, "运行")).json()["pending"][0]["id"]
        r = await asyncio.wait_for(env.http.put(f"/api/scenes/{sid}", json={"name": "会改的场景", "actions": [act(BED, "turn_off")]}), TIMEOUT)
        assert r.status_code == 200, r.text
        r = await post(env, f"/api/assistant/pending/{pid}/confirm")
        assert r.status_code == 409 and r.json()["code"] == "assistant_stale", r.text
        assert service_calls(fake_ha) == []


# ============================================================================ 4. stale confirm of a scene edit
async def test_scene_update_summary_and_stale_confirm_changes_nothing(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        sid = await make_scene(env, "旧名", [act(BED, "turn_on")])
        r = await post(env, "/api/schedules", json={"name": "晚间定时", "enabled": True, "days": [1], "at": "20:00",
                                                    "then": {"scene": sid}})
        assert r.status_code == 201, r.text
        env.gemini.add(fc("propose_scene_update", id=sid, name="新名", actions=[act(BED, "turn_off")]), txt("已提交"))
        pend = (await chat(env, "改场景")).json()["pending"][0]
        summary = pend["summary"]
        assert "→" in summary and "旧名" in summary and "新名" in summary, summary
        assert "保留现有自动触发" in summary, summary  # auto omitted by the proposal
        assert "被定时引用" in summary and "晚间定时" in summary, summary

        r = await asyncio.wait_for(env.http.put(f"/api/scenes/{sid}", json={"name": "别人改的", "actions": [act(BED, "turn_on")]}), TIMEOUT)
        assert r.status_code == 200, r.text
        r = await post(env, f"/api/assistant/pending/{pend['id']}/confirm")
        assert r.status_code == 409 and r.json()["code"] == "assistant_stale", r.text
        scenes = await scene_list(env)
        assert [(s["name"], s["actions"][0]["action"]) for s in scenes] == [("别人改的", "turn_on")]


# ============================================================================ 3. redaction and notice
TITLE = "u http://h.lan/x 10.0.0.7 fe80::1 aa:bb:cc:dd:ee:ff 0123456789abcdef01234567"
RAW_SECRETS = ["h.lan", "10.0.0.7", "fe80::1", "aa:bb:cc:dd:ee:ff", "0123456789abcdef01234567", "http://"]


async def test_tool_results_to_gemini_are_redacted_and_carry_notice(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await fake_ha.set_state("media_player.tv", "playing", {"friendly_name": "TV", "media_title": TITLE})
        await wait_until(lambda: (env.app.state.services.store.device_state(TV) or {}).get("title") == TITLE,
                         timeout=TIMEOUT, message="TV title in store")
        env.gemini.add(fc("get_device_state", alias=TV), txt("电视在播放"))
        assert (await chat(env, "看看电视")).status_code == 200
        response = env.gemini.last_tool()
        assert response["_notice"] == NOTICE
        assert response["state"]["title"] == "u [url] [ip] [ip] [mac] [token]", response
        everything = json.dumps(env.gemini.bodies(), ensure_ascii=False)
        for secret in RAW_SECRETS:
            assert secret not in everything, secret


async def test_user_text_with_addresses_is_stored_redacted(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("好的，记下 10.0.0.7"))
        j = (await chat(env, "记住 http://192.168.3.34:8123/secret 这个地址 10.0.0.7")).json()
        turns = (await get(env, f"/api/assistant/conversations/{j['conversation_id']}")).json()["turns"]
        stored = json.dumps(turns, ensure_ascii=False)
        for secret in ("192.168.3.34", "/secret", "10.0.0.7"):
            assert secret not in stored, secret
        assert "[url]" in stored and "[ip]" in stored


async def test_get_activity_omits_assistant_rows(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("control_device", alias=BED, action="turn_on"), txt("好"))
        await chat(env, "开灯")
        kinds = {a["kind"] for a in (await get(env, "/api/activity?limit=500")).json()}
        assert "assistant" in kinds and "action" in kinds, kinds  # the rows exist, they are just not shown to the model
        env.gemini.add(fc("get_activity", hours=24), txt("好"))
        await chat(env, "最近做了什么")
        entries = env.gemini.last_tool()["entries"]
        assert any(e["action"] == "turn_on" for e in entries), entries
        assert not any(e["kind"] == "assistant" for e in entries), entries


# ============================================================================ 8. function call ids
async def test_function_call_ids_are_echoed_and_parallel_calls_all_answered(fake_ha: FakeHA, tmp_path: Path):
    parallel = {"candidates": [{"content": {"role": "model", "parts": [
        {"functionCall": {"name": "control_device", "args": {"alias": BED, "action": "turn_on"}, "id": "call-a"}},
        {"functionCall": {"name": "control_device", "args": {"alias": FAN, "action": "turn_on"}, "id": "call-b"}},
    ]}}]}
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(parallel, txt("两个都开了"))
        j = (await chat(env, "都开")).json()
        assert j["reply_text"] == "两个都开了" and len(j["actions_done"]) == 2
        assert sorted(calls(fake_ha)) == [("fan", "turn_on"), ("light", "turn_on")]
        parts = env.gemini.requests[1]["body"]["contents"][-1]["parts"]
        replies = [p["functionResponse"] for p in parts if "functionResponse" in p]
        assert [r["id"] for r in replies] == ["call-a", "call-b"], replies
        assert [r["name"] for r in replies] == ["control_device", "control_device"]
        assert all(r["response"]["ok"] is True for r in replies)


async def test_single_call_with_id_round_trips_id(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc_id("list_scenes", "solo-1"), txt("没有场景"))
        assert (await chat(env, "有哪些场景")).status_code == 200
        parts = env.gemini.requests[1]["body"]["contents"][-1]["parts"]
        assert parts[0]["functionResponse"]["id"] == "solo-1"
