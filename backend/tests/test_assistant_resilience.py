"""Assistant robustness: concurrent confirm and restart while executing, quota reservations, partial failure after
executed actions, suggestion accept / refresh races, signed audio url garbage, voice upload slots and deadline,
start failure isolation, public URL validation. Gemini scripted, HA is FakeHA. Every await has a timeout."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.api import assistant_routes
from app.assistant.store import AssistantStore
from assistant_support import (
    AUTH, BED, DECOR, OTHER_AUTH, TIMEOUT, TV, Hold, anon_client, boot, chat, fc, get, post, seed_user_actions, service_calls, txt, wav_part,
)
from fake_ha import FakeHA
from support import wait_until

VOICE = "/api/assistant/voice"


def db(root: Path) -> sqlite3.Connection:
    return sqlite3.connect(str(root / "hub.db"))


async def pending_for(env, text: str = "开装饰灯") -> str:
    env.gemini.add(fc("control_device", alias=DECOR, action="turn_on"), txt("已提交"))
    return (await chat(env, text)).json()["pending"][0]["id"]


# ============================================================================ 5. confirm races and restart
async def test_four_parallel_confirms_execute_once(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        pid = await pending_for(env)
        rs = await asyncio.wait_for(asyncio.gather(
            *(env.http.post(f"/api/assistant/pending/{pid}/confirm") for _ in range(4))), TIMEOUT)
        assert sorted(r.status_code for r in rs) == [200, 404, 404, 404], [r.text for r in rs]
        assert [(c["domain"], c["service"]) for c in service_calls(fake_ha)] == [("switch", "turn_on")]


async def test_restart_while_executing_marks_interrupted_and_never_replays(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        pid = await pending_for(env)
    con = db(tmp_path)
    try:
        con.execute("UPDATE assistant_pending SET status = 'executing' WHERE id = ?", (pid,))
        con.commit()
    finally:
        con.close()
    fake_ha.clear_received()
    async with boot(fake_ha, tmp_path) as env:
        assert (await get(env, "/api/assistant/pending")).json() == []
        r = await post(env, f"/api/assistant/pending/{pid}/confirm")
        assert r.status_code == 404, r.text
        assert service_calls(fake_ha) == [], "an interrupted action must never be replayed"
    con = db(tmp_path)
    try:
        status = con.execute("SELECT status FROM assistant_pending WHERE id = ?", (pid,)).fetchone()[0]
    finally:
        con.close()
    assert status == "interrupted"


# ============================================================================ 6. quota
async def test_concurrent_reservations_never_exceed_the_limit(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path, assistant_daily_request_limit=3) as env:
        day = env.svc._today()
        results = await asyncio.wait_for(asyncio.gather(
            *(env.svc.store.reserve_usage(day, 3) for _ in range(12))), TIMEOUT)
        assert sum(results) == 3
        assert await env.svc.store.get_usage(day) == 3


async def test_retry_consumes_quota_and_limit_is_enforced(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path, assistant_daily_request_limit=2) as env:
        env.gemini.add(429, txt("重试后成功"))
        assert (await chat(env, "a")).json()["reply_text"] == "重试后成功"
        assert (await get(env, "/api/assistant/status")).json()["requests_today"] == 2
        sent = len(env.gemini.requests)
        r = await chat(env, "b")
        assert r.status_code == 429 and r.json()["code"] == "assistant_quota", r.text
        assert len(env.gemini.requests) == sent


async def test_user_guard_is_held_through_tts(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        hold = Hold(wav_part(b"\x00\x00" * 10))
        env.gemini.add(txt("好的"), hold)
        first = asyncio.create_task(chat(env, "播报", speak=True))
        await asyncio.wait_for(hold.started.wait(), TIMEOUT)  # chat answered, TTS request in flight
        second = await chat(env, "另一句")
        assert second.status_code == 409 and second.json()["code"] == "assistant_busy", second.text
        hold.release.set()
        r = await asyncio.wait_for(first, TIMEOUT)
        assert r.status_code == 200 and "audio_url" in r.json(), r.text


# ============================================================================ 7. partial failure
async def test_gemini_failure_after_executed_action_keeps_result_and_conversation(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("control_device", alias=BED, action="turn_on"), 500, 500)
        r = await chat(env, "开床头灯")
        assert r.status_code == 200, r.text
        j = r.json()
        assert j["actions_done"][0]["ok"] is True and j["actions_done"][0]["alias"] == BED
        assert j["error"]["code"] == "assistant_upstream", j
        assert j["reply_text"].startswith("已执行 1 项操作"), j
        assert [(c["domain"], c["service"]) for c in service_calls(fake_ha)] == [("light", "turn_on")]
        assert len(env.gemini.requests) == 3  # first call, then the failing call and its one retry
        turns = (await get(env, f"/api/assistant/conversations/{j['conversation_id']}")).json()["turns"]
        assert [t["role"] for t in turns] == ["user", "model"] and turns[0]["text"] == "开床头灯"
        assert turns[1]["text"].startswith("已执行 1 项操作")


async def test_safety_stop_with_function_call_dispatches_nothing(fake_ha: FakeHA, tmp_path: Path):
    blocked = {"candidates": [{"content": {"role": "model", "parts": [
        {"functionCall": {"name": "control_device", "args": {"alias": BED, "action": "turn_on"}}}]},
        "finishReason": "SAFETY"}]}
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(blocked)
        r = await chat(env, "开灯")
        assert r.status_code == 422 and r.json()["code"] == "assistant_blocked", r.text
        assert service_calls(fake_ha) == []
        assert (await get(env, "/api/assistant/pending")).json() == []


# ============================================================================ 9. suggestions
SCENE = {"kind": "scene", "title": "全关", "reason": "常一起关", "payload": {
    "name": "全关", "actions": [{"device": BED, "action": "turn_off", "params": {}}]}}
SCHED = {"kind": "schedule", "title": "早灯", "reason": "每天开", "payload": {
    "name": "早灯", "days": [1], "at": "07:00", "then": {"device": BED, "action": "turn_on", "params": {}}}}


async def test_double_accept_creates_one_item(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE]})))
        sid = (await asyncio.wait_for(env.http.post("/api/assistant/suggestions/refresh"), TIMEOUT)).json()[0]["id"]
        rs = await asyncio.wait_for(asyncio.gather(
            *(env.http.post(f"/api/assistant/suggestions/{sid}/accept") for _ in range(2))), TIMEOUT)
        assert sorted(r.status_code for r in rs) == [200, 404], [r.text for r in rs]
        scenes = (await get(env, "/api/scenes")).json()
        assert [s["name"] for s in scenes] == ["全关"]


async def test_refresh_does_not_touch_accepting_rows(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        await seed_user_actions(env.app)
        env.gemini.add(txt(json.dumps({"suggestions": [SCENE]})))
        sid = (await asyncio.wait_for(env.http.post("/api/assistant/suggestions/refresh"), TIMEOUT)).json()[0]["id"]
        assert await env.svc.store.transition_suggestion(sid, "new", "accepting")  # an accept is in progress
        env.gemini.add(txt(json.dumps({"suggestions": [SCHED]})))
        r = await asyncio.wait_for(env.http.post("/api/assistant/suggestions/refresh"), TIMEOUT)
        assert r.status_code == 200, r.text
        accepting = [row["id"] for row in await env.svc.store.list_suggestions("accepting")]
        assert accepting == [sid]
        assert [s["title"] for s in r.json()] == ["早灯"]
        assert (await post(env, f"/api/assistant/suggestions/{sid}/accept")).status_code == 404


# ============================================================================ 10. signed audio url garbage
@pytest.mark.parametrize("which", ["exp_fullwidth", "exp_arabic", "sig_unicode", "sig_non_hex", "sig_huge", "exp_huge",
                                   "exp_negative", "exp_space"])
async def test_garbage_signature_or_expiry_is_401_not_500(fake_ha: FakeHA, tmp_path: Path, which: str):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(wav_part(b"\x00\x00" * 10))
        url = (await post(env, "/api/assistant/speak", json={"text": "你好"})).json()["audio_url"]
        path, query = url.split("?")
        exp = query.split("&")[0][len("exp="):]
        sig = query.split("sig=")[1]
        bad = {
            "exp_fullwidth": f"exp={'１' * 10}&sig={sig}",
            "exp_arabic": f"exp={'٩' * 10}&sig={sig}",
            "sig_unicode": f"exp={exp}&sig={'é' * 64}",
            "sig_non_hex": f"exp={exp}&sig={'g' * 64}",
            "sig_huge": f"exp={exp}&sig={'a' * 20000}",
            "exp_huge": f"exp={'9' * 40}&sig={sig}",
            "exp_negative": f"exp=-{exp}&sig={sig}",
            "exp_space": f"exp=%20{exp}&sig={sig}",
        }[which]
        async with anon_client(env) as anon:
            r = await asyncio.wait_for(anon.get(f"{path}?{bad}"), TIMEOUT)
        assert r.status_code == 401, (which, r.status_code, r.text[:200])


# ============================================================================ 11. voice upload slots and deadline
async def test_third_concurrent_voice_upload_is_429(fake_ha: FakeHA, tmp_path: Path):
    gates = [asyncio.Event(), asyncio.Event()]

    def stalled(gate: asyncio.Event):
        async def body():
            yield b"x" * 10
            await asyncio.wait_for(gate.wait(), TIMEOUT)
            yield b"y" * 10
        return body()

    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("好"), txt("好"))
        wav = {"Content-Type": "audio/wav"}
        tasks = [  # two different users, so the per-user guard does not answer 409 first
            asyncio.create_task(env.http.post(VOICE, content=stalled(gates[0]), headers=wav)),
            asyncio.create_task(env.http.post(VOICE, content=stalled(gates[1]), headers={**wav, **OTHER_AUTH})),
        ]
        try:
            await wait_until(lambda: env.svc.voice_slots.locked(), timeout=TIMEOUT, message="two voice slots taken")
            third = await asyncio.wait_for(env.http.post(VOICE, content=b"abc", headers={"Content-Type": "audio/wav"}), TIMEOUT)
            assert third.status_code == 429 and third.json()["code"] == "assistant_busy", third.text
        finally:
            for g in gates:
                g.set()
        rs = await asyncio.wait_for(asyncio.gather(*tasks), TIMEOUT)
        assert [r.status_code for r in rs] == [200, 200], [r.text[:200] for r in rs]
        assert not env.svc.voice_slots.locked()


async def test_stalled_voice_upload_is_408_and_frees_its_slot(fake_ha: FakeHA, tmp_path: Path, monkeypatch):
    monkeypatch.setattr(assistant_routes, "VOICE_READ_DEADLINE_S", 0.2)
    gate = asyncio.Event()

    async def stalled():
        yield b"x" * 10
        await asyncio.wait_for(gate.wait(), TIMEOUT)

    async with boot(fake_ha, tmp_path) as env:
        try:
            r = await asyncio.wait_for(env.http.post(VOICE, content=stalled(), headers={"Content-Type": "audio/wav"}), TIMEOUT)
        finally:
            gate.set()
        assert r.status_code == 408 and r.json()["code"] == "assistant_upload_timeout", r.text
        assert not env.svc.voice_slots.locked()
        assert env.gemini.requests == []


# ============================================================================ 12. start failure isolation
async def test_assistant_start_failure_keeps_hub_up_and_disables_assistant(fake_ha: FakeHA, tmp_path: Path, monkeypatch):
    async def boom(self) -> None:
        raise RuntimeError("disk full")

    monkeypatch.setattr(AssistantStore, "init", boom)
    async with boot(fake_ha, tmp_path) as env:
        h = await asyncio.wait_for(env.http.get("/health"), TIMEOUT)
        assert h.status_code == 200, h.text
        st = (await get(env, "/api/assistant/status")).json()
        assert st["enabled"] is False and st["speaker_playback"] is False
        assert (await chat(env, "a")).status_code == 503
        r = await get(env, "/api/assistant/pending")
        assert r.status_code == 503 and r.json()["code"] == "assistant_disabled", r.text
        r = await post(env, "/api/assistant/speak", json={"text": "a"})
        assert r.status_code == 503 and r.json()["code"] == "assistant_disabled", r.text
        r = await post(env, "/api/assistant/suggestions/refresh")
        assert r.status_code == 503 and r.json()["code"] == "assistant_disabled", r.text
        assert env.gemini.requests == []


# ============================================================================ 13. public url validity
@pytest.mark.parametrize("url, ok", [
    ("http://hub.lan:8007", True),
    ("https://hub.example/prefix", True),
    ("ftp://hub.lan", False),
    ("http://user:pw@hub.lan", False),
    ("http://hub.lan/?x=1", False),
    ("http://hub.lan:99999", False),
    ("not a url", False),
    ("http://", False),
])
async def test_speaker_playback_flag_follows_public_url_validity(fake_ha: FakeHA, tmp_path: Path, url: str, ok: bool):
    async with boot(fake_ha, tmp_path, hub_public_url=url) as env:
        st = (await get(env, "/api/assistant/status")).json()
        assert st["speaker_playback"] is ok, st
        if not ok:
            env.gemini.add(wav_part(b"\x00\x00" * 10))
            r = await post(env, "/api/assistant/speak", json={"text": "x", "target": TV})
            assert r.status_code == 400 and r.json()["code"] == "assistant_no_public_url", r.text
            assert service_calls(fake_ha) == []
