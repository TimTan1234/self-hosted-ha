"""Gemini Live voice proxy: WS ``/ws/assistant/live`` (app/api/ws.py), app/assistant/live.py, ``POST /api/assistant/live/wake``
and the live-seconds quota (app/assistant/store.py). Gemini Live is ``fake_gemini_live.FakeGeminiLive`` on 127.0.0.1; HA is
FakeHA. The hub runs under real uvicorn (``test_scenes_crud.serve``) so the WebSocket and the wake broadcast use the real
stack. Every await has a timeout. Open backend bugs, if any, are ``xfail(strict=True)`` with file:line in the reason."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import socket
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import InvalidStatus

from app.api.auth import CredentialLogFilter
from app.assistant import live as live_mod
from app.assistant.tools import AssistantTools
from app.main import create_app
from app.settings import Settings
from assistant_support import (
    AUTH, BED, CHARGER, FAN, GEMINI_KEY, HUB_PUBLIC, OTHER_AUTH, OTHER_TOKEN, PHONE_TOKEN, TIMEOUT, TOKENS, Gemini,
    Hold, b64, chat, fc, seed, service_calls, txt, write_devices,
)
from fake_gemini_live import FakeGeminiLive, Upstream
from fake_ha import FakeHA
from support import make_settings, wait_until
from test_scenes_crud import serve

PRIMARY, FALLBACK = "gemini-4-live", "gemini-3.8-live"
MIC = "audio/pcm;rate=16000"
LIVE = "/ws/assistant/live"


# ============================================================================ fixtures and helpers
@pytest_asyncio.fixture(loop_scope="function")
async def live_fake():
    fake = FakeGeminiLive()
    await fake.start()
    yield fake
    await fake.stop()
    assert not fake.errors, f"fake Gemini Live raised internally: {fake.errors!r}"


@dataclass
class Live:
    app: Any
    port: int
    http: httpx.AsyncClient
    fake: FakeGeminiLive
    gemini: Gemini

    @property
    def svc(self) -> Any:
        return self.app.state.services.assistant


def make_live_app(fake_ha: FakeHA, root: Path, fake: FakeGeminiLive, gemini: Gemini, **overrides: Any) -> Any:
    """Like ``assistant_support.make_app`` but any setting can be overridden (``key`` maps to GEMINI_API_KEY)."""
    key = overrides.pop("key", GEMINI_KEY)
    values: dict[str, Any] = dict(
        db_path=str(root / "hub.db"), gemini_api_key=key, api_tokens=TOKENS, hub_public_url=HUB_PUBLIC,
        gemini_live_url=fake.url,
    )
    values.update(overrides)
    app = create_app(make_settings(write_devices(root), fake_ha.http_url, **values), gemini_transport=gemini.transport)
    client_ = app.state.services.assistant.client
    if client_ is not None:
        client_.retry_delay = 0.0
    return app


@asynccontextmanager
async def live_env(fake_ha: FakeHA, root: Path, fake: FakeGeminiLive, **overrides: Any) -> AsyncIterator[Live]:
    """Hub under uvicorn with GEMINI_LIVE_URL pointed at the fake; ``http`` is authenticated as user ``phone``."""
    await asyncio.wait_for(seed(fake_ha), TIMEOUT)
    gemini = Gemini()
    app = make_live_app(fake_ha, root, fake, gemini, **overrides)
    async with serve(app) as port:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", headers=AUTH, timeout=TIMEOUT) as http:
            yield Live(app=app, port=port, http=http, fake=fake, gemini=gemini)


async def open_ws(port: int, token: str | None = PHONE_TOKEN, query: str = "", *, origin: str | None = None,
                  headers: dict[str, str] | None = None, path: str = LIVE) -> ClientConnection:
    h: dict[str, str] = {"Authorization": f"Bearer {token}"} if token else {}
    if origin is not None:
        h["Origin"] = origin
    h.update(headers or {})
    return await connect(f"ws://127.0.0.1:{port}{path}{query}", additional_headers=h or None,
                         open_timeout=TIMEOUT, close_timeout=TIMEOUT)


@asynccontextmanager
async def client(port: int, token: str | None = PHONE_TOKEN, query: str = "", *, origin: str | None = None,
                 headers: dict[str, str] | None = None) -> AsyncIterator[ClientConnection]:
    ws = await open_ws(port, token, query, origin=origin, headers=headers)
    try:
        yield ws
    finally:
        with contextlib.suppress(Exception):
            await asyncio.wait_for(ws.close(), TIMEOUT)


async def send(ws: ClientConnection, payload: bytes | str | dict[str, Any]) -> None:
    data = payload if isinstance(payload, (bytes, str)) else json.dumps(payload, ensure_ascii=False)
    await asyncio.wait_for(ws.send(data), TIMEOUT)


def _decode(raw: str | bytes) -> Any:
    return raw if isinstance(raw, bytes) else json.loads(raw)


async def recv(ws: ClientConnection) -> Any:
    """Next frame: bytes for audio, dict for JSON."""
    return _decode(await asyncio.wait_for(ws.recv(), TIMEOUT))


async def recv_type(ws: ClientConnection, kind: str) -> dict[str, Any]:
    """Next JSON frame of type ``kind``; other frames are read and skipped."""
    async def read() -> dict[str, Any]:
        while True:
            m = _decode(await ws.recv())
            if isinstance(m, dict) and m.get("type") == kind:
                return m

    return await asyncio.wait_for(read(), TIMEOUT)


async def until_ended(ws: ClientConnection, timeout: float = TIMEOUT) -> list[Any]:
    """Every frame up to and including ``ended``; ``timeout`` bounds the whole wait."""
    out: list[Any] = []

    async def read() -> None:
        while True:
            out.append(_decode(await ws.recv()))
            if isinstance(out[-1], dict) and out[-1].get("type") == "ended":
                return

    await asyncio.wait_for(read(), timeout)
    return out


def ended_reason(frames: list[Any]) -> str:
    return next(f["reason"] for f in reversed(frames) if isinstance(f, dict) and f.get("type") == "ended")


async def start_live(env: Live, ws: ClientConnection, **body: Any) -> tuple[Upstream, dict[str, Any]]:
    """Send ``start``, take the upstream connection the hub opened, read ``ready``."""
    await send(ws, {"type": "start", **body})
    up = await env.fake.accept()
    ready = await recv(ws)
    assert ready["type"] == "ready", ready
    return up, ready


def tool_call(*calls: tuple[str, str, dict[str, Any]]) -> dict[str, Any]:
    return {"toolCall": {"functionCalls": [{"id": i, "name": n, "args": a} for i, n, a in calls]}}


async def reply_for(up: Upstream, call_id: str) -> dict[str, Any]:
    """The ``functionResponse`` the hub sent for ``call_id``."""
    await up.wait_for_frame(lambda f: any(r.get("id") == call_id for r in (f.get("toolResponse") or {}).get("functionResponses", [])))
    return next(r for r in up.tool_responses() if r.get("id") == call_id)


async def eventually(fn: Callable[[], Awaitable[Any]], check: Callable[[Any], bool], timeout: float = TIMEOUT) -> Any:
    deadline = time.monotonic() + timeout
    value = await asyncio.wait_for(fn(), TIMEOUT)
    while not check(value):
        if time.monotonic() >= deadline:
            raise AssertionError(f"timed out after {timeout}s; last value {value!r}")
        await asyncio.sleep(0.02)
        value = await asyncio.wait_for(fn(), TIMEOUT)
    return value


async def assert_released(env: Live) -> None:
    await wait_until(lambda: env.svc.live.active == 0 and not env.svc.live.sessions, TIMEOUT, "live slot released")


async def live_seconds(env: Live) -> int:
    return await asyncio.wait_for(env.svc.store.get_live_seconds(env.svc._today()), TIMEOUT)


async def stored_turns(env: Live, cid: str) -> list[dict[str, Any]]:
    r = await asyncio.wait_for(env.http.get(f"/api/assistant/conversations/{cid}"), TIMEOUT)
    assert r.status_code == 200, r.text
    return r.json()["turns"]


async def activity(env: Live, source: str) -> list[dict[str, Any]]:
    r = await asyncio.wait_for(env.http.get("/api/activity", params={"source": source, "limit": 200}), TIMEOUT)
    assert r.status_code == 200, r.text
    return r.json()


async def wake(env: Live, body: dict[str, Any], http: httpx.AsyncClient | None = None) -> httpx.Response:
    c = http or env.http
    return await asyncio.wait_for(c.post("/api/assistant/live/wake", json=body), TIMEOUT)


def live_session(env: Live) -> Any:
    """The one running LiveSession (white-box: some tests wait on its internal state)."""
    assert len(env.svc.live.sessions) == 1, env.svc.live.sessions
    return next(iter(env.svc.live.sessions))


@asynccontextmanager
async def auth_client(env: Live, token: str) -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{env.port}", headers={"Authorization": f"Bearer {token}"},
                                 timeout=TIMEOUT) as c:
        yield c


async def key_scenario(env: Live) -> list[Any]:
    """Refused primary (fallback), mic, a transcript, a tool call, client end: every log path of a normal session."""
    async with client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await send(ws, b"\x00" * 640)
        await up.wait_for_frame(lambda f: "realtimeInput" in f)
        await up.send(tool_call(("k1", "control_device", {"alias": BED, "action": "turn_on"})))
        await recv_type(ws, "action")
        await reply_for(up, "k1")
        await up.send({"serverContent": {"inputTranscription": {"text": "开灯"}}})
        await send(ws, {"type": "end"})
        return await until_ended(ws)


# ============================================================================ 1. happy path
async def test_start_answers_ready_and_configures_the_upstream_session(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, ready = await start_live(env, ws, room="living_room")
        assert ready["model"] == PRIMARY and isinstance(ready["conversation_id"], str) and ready["conversation_id"]
        setup = up.setup
        assert setup is not None and setup["model"] == f"models/{PRIMARY}"
        assert setup["generationConfig"]["responseModalities"] == ["AUDIO"]
        assert setup["inputAudioTranscription"] == {} and setup["outputAudioTranscription"] == {}
        assert setup["realtimeInputConfig"]["activityHandling"] == "START_OF_ACTIVITY_INTERRUPTS"
        assert "contextWindowCompression" in setup
        decls = setup["tools"][0]["functionDeclarations"]
        assert "control_device" in {d["name"] for d in decls}
        assert all(d["behavior"] == "BLOCKING" for d in decls)
        assert "Living room" in setup["systemInstruction"]["parts"][0]["text"]


async def test_mic_binary_is_forwarded_upstream_as_realtime_audio(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        pcm = bytes(range(256)) * 4
        await send(ws, pcm)
        await up.wait_for_frame(lambda f: "realtimeInput" in f)
        assert up.audio_in() == [pcm]
        assert {f["realtimeInput"]["audio"]["mimeType"] for f in up.json_frames() if "realtimeInput" in f} == {MIC}


async def test_upstream_audio_reaches_the_client_as_binary(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        pcm_out = b"\x10\x00" * 480
        await up.send({"serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": b64(pcm_out)}}]}}})
        assert await asyncio.wait_for(ws.recv(), TIMEOUT) == pcm_out


async def test_transcripts_are_partial_then_final_and_the_final_turn_is_stored_redacted(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, ready = await start_live(env, ws)
        await up.send({"serverContent": {"inputTranscription": {"text": "帮我开灯 "}}})
        await up.send({"serverContent": {"inputTranscription": {"text": "192.168.3.34"}}})
        await up.send({"serverContent": {"outputTranscription": {"text": "好的，"}}})
        await up.send({"serverContent": {"outputTranscription": {"text": "床头灯开了。"}}})
        await up.send({"serverContent": {"turnComplete": True}})
        got = [await recv(ws) for _ in range(7)]
        # the user utterance is final only at turn_complete, not when the model starts to answer
        assert got == [
            {"type": "transcript", "role": "user", "text": "帮我开灯 ", "final": False},
            {"type": "transcript", "role": "user", "text": "192.168.3.34", "final": False},
            {"type": "transcript", "role": "assistant", "text": "好的，", "final": False},
            {"type": "transcript", "role": "assistant", "text": "床头灯开了。", "final": False},
            {"type": "transcript", "role": "user", "text": "帮我开灯 192.168.3.34", "final": True},
            {"type": "transcript", "role": "assistant", "text": "好的，床头灯开了。", "final": True},
            {"type": "turn_complete"},
        ]
        # the save follows turn_complete, so poll
        turns = await eventually(lambda: stored_turns(env, ready["conversation_id"]), lambda t: len(t) == 2)
        assert turns == [{"role": "user", "text": "帮我开灯 [ip]"}, {"role": "model", "text": "好的，床头灯开了。"}]


async def test_typed_text_is_forwarded_and_echoed_as_a_final_user_transcript(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await send(ws, {"type": "text", "text": "  开灯  "})
        assert await recv(ws) == {"type": "transcript", "role": "user", "text": "开灯", "final": True}
        await up.wait_for_frame(lambda f: "realtimeInput" in f)
        assert up.text_in() == ["开灯"]


# ============================================================================ 2. setup failure and fallback
@pytest.mark.parametrize("mode", ["http400", "http404", "error", "close"])
async def test_model_specific_setup_failure_falls_back_to_the_fallback_model(fake_ha, live_fake, tmp_path, mode):
    live_fake.plan = [mode, "ok"]
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, ready = await start_live(env, ws)
        assert ready["model"] == FALLBACK
        assert up.setup["model"] == f"models/{FALLBACK}"
        assert [c.mode for c in live_fake.conns] == [mode, "ok"]


async def test_silent_primary_setup_times_out_then_falls_back(fake_ha, live_fake, tmp_path, monkeypatch):
    monkeypatch.setattr(live_mod, "SETUP_TIMEOUT_S", 0.5)
    live_fake.plan = ["silent", "ok"]
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        _, ready = await start_live(env, ws)
        assert ready["model"] == FALLBACK


async def test_both_setups_failing_ends_with_upstream_error(fake_ha, live_fake, tmp_path):
    live_fake.plan = ["error", "close"]
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        await send(ws, {"type": "start"})
        frames = await until_ended(ws)
        assert frames[-2] == {"type": "error", "code": "assistant_upstream", "message": "cannot start the live session"}
        assert frames[-1] == {"type": "ended", "reason": "upstream_error"}
        assert len(live_fake.conns) == 2
        await assert_released(env)


# ============================================================================ 3. auth
async def test_ws_without_token_is_refused_before_the_handshake(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        with pytest.raises(InvalidStatus) as refused:
            await open_ws(env.port, token=None)
        assert refused.value.response.status_code == 403
        assert live_fake.conns == []


async def test_ws_with_invalid_token_is_refused(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        with pytest.raises(InvalidStatus) as refused:
            await open_ws(env.port, token="not-a-token")
        assert refused.value.response.status_code == 403
        assert live_fake.conns == []


async def test_ws_accepts_the_token_in_the_query_string(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port, token=None, query=f"?token={PHONE_TOKEN}") as ws:
        _, ready = await start_live(env, ws)
        assert ready["model"] == PRIMARY


async def test_wake_without_or_with_invalid_token_is_401(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{env.port}", timeout=TIMEOUT) as anon:
            assert (await wake(env, {"room": "living_room"}, anon)).status_code == 401
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{env.port}", timeout=TIMEOUT,
                                     headers={"Authorization": "Bearer not-a-token"}) as bad:
            assert (await wake(env, {"room": "living_room"}, bad)).status_code == 401


# ============================================================================ 4. tool calls through policy
async def test_light_tool_runs_directly_and_is_answered_with_the_same_id(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send(tool_call(("call-1", "control_device", {"alias": BED, "action": "turn_on"})))
        action = await recv_type(ws, "action")
        assert action["action"]["alias"] == BED and action["action"]["action"] == "turn_on"
        assert action["action"]["ok"] is True
        assert [(c["domain"], c["service"]) for c in service_calls(fake_ha)] == [("light", "turn_on")]
        assert "light.bed_light" in json.dumps(service_calls(fake_ha))
        reply = await reply_for(up, "call-1")
        assert reply["name"] == "control_device" and reply["response"]["ok"] is True
        assert any(a["alias"] == BED and a["action"] == "turn_on" for a in await activity(env, "ai:phone"))


async def test_config_change_tool_yields_pending_and_executes_nothing(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send(tool_call(("call-2", "propose_scene", {"name": "Movie night", "actions": [{"device": BED, "action": "turn_on"}]})))
        pending = (await recv_type(ws, "pending"))["pending"]
        reply = await reply_for(up, "call-2")
        assert reply["response"]["status"] == "pending_confirmation"
        assert reply["response"]["pending_id"] == pending["id"]
        assert service_calls(fake_ha) == []
        scenes = await asyncio.wait_for(env.http.get("/api/scenes"), TIMEOUT)
        assert not any(s["name"] == "Movie night" for s in scenes.json())
        listed = (await asyncio.wait_for(env.http.get("/api/assistant/pending"), TIMEOUT)).json()
        assert [p["id"] for p in listed] == [pending["id"]]
        await send(ws, {"type": "text", "text": "ping"})  # no action or pending frame came before this
        assert (await recv(ws))["text"] == "ping"


async def test_forbidden_charger_start_is_refused_and_never_reaches_ha(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send(tool_call(("call-3", "control_device", {"alias": CHARGER, "action": "start"})))
        reply = await reply_for(up, "call-3")
        assert "refused" in reply["response"]["error"]
        assert service_calls(fake_ha) == []
        await send(ws, {"type": "text", "text": "ping"})  # no action or pending frame came before this
        assert (await recv(ws))["text"] == "ping"


async def test_one_tool_call_message_gets_one_reply_with_every_id(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send(tool_call(
            ("a", "control_device", {"alias": BED, "action": "turn_on"}),
            ("b", "control_device", {"alias": CHARGER, "action": "start"}),
            ("c", "no_such_tool", {}),
        ))
        await reply_for(up, "c")
        assert [r["id"] for r in up.tool_responses()] == ["a", "b", "c"]
        assert len([f for f in up.json_frames() if "toolResponse" in f]) == 1
        assert "error" in up.tool_responses()[2]["response"]


# ============================================================================ 5. interrupted
async def test_barge_in_flushes_the_assistant_text_and_relays_interrupted(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send({"serverContent": {"outputTranscription": {"text": "我先说"}}})
        await up.send({"serverContent": {"interrupted": True}})
        assert [await recv(ws) for _ in range(3)] == [
            {"type": "transcript", "role": "assistant", "text": "我先说", "final": False},
            {"type": "transcript", "role": "assistant", "text": "我先说", "final": True},
            {"type": "interrupted"},
        ]


# ============================================================================ 6. lifecycle
async def test_idle_timeout_ends_the_session_as_idle(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_idle_timeout_s=0.5) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        frames = await until_ended(ws)
        assert frames[-1] == {"type": "ended", "reason": "idle"}
        await up.wait_closed()
        await assert_released(env)


async def test_max_session_ends_as_max_duration(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_max_session_s=5, live_idle_timeout_s=30) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        frames = await until_ended(ws, timeout=TIMEOUT + 5)
        assert frames[-1] == {"type": "ended", "reason": "max_duration"}
        await up.wait_closed()
        await assert_released(env)


async def test_go_away_ends_the_session_as_max_duration(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send({"goAway": {"timeLeft": "5s"}})
        assert ended_reason(await until_ended(ws)) == "max_duration"
        await up.wait_closed()
        await assert_released(env)


async def test_client_end_closes_upstream(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await send(ws, {"type": "end"})
        frames = await until_ended(ws)
        assert frames == [{"type": "ended", "reason": "client"}]
        await up.wait_closed()
        await assert_released(env)


async def test_client_disconnect_closes_upstream(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        async with client(env.port) as ws:
            up, _ = await start_live(env, ws)
            await asyncio.wait_for(ws.close(), TIMEOUT)
        await up.wait_closed()
        await assert_released(env)


@pytest.mark.parametrize("how", ["abort", "close-1011"])
async def test_abrupt_upstream_close_ends_with_upstream_error(fake_ha, live_fake, tmp_path, how):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        if how == "abort":
            up.abort()
        else:
            await up.close(1011)
        frames = await until_ended(ws)
        assert frames[-1] == {"type": "ended", "reason": "upstream_error"}
        await assert_released(env)


async def test_ending_flushes_the_unfinished_transcript_into_the_conversation(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, ready = await start_live(env, ws)
        await up.send({"serverContent": {"inputTranscription": {"text": "没说完"}}})
        await up.send({"serverContent": {"outputTranscription": {"text": "半句"}}})
        assert [await recv(ws) for _ in range(2)] == [
            {"type": "transcript", "role": "user", "text": "没说完", "final": False},
            {"type": "transcript", "role": "assistant", "text": "半句", "final": False},
        ]
        await send(ws, {"type": "end"})
        frames = await until_ended(ws)
        assert frames[:2] == [
            {"type": "transcript", "role": "user", "text": "没说完", "final": True},
            {"type": "transcript", "role": "assistant", "text": "半句", "final": True},
        ]
        assert ended_reason(frames) == "client"
        turns = await stored_turns(env, ready["conversation_id"])
        assert turns == [{"role": "user", "text": "没说完"}, {"role": "model", "text": "半句"}]


async def test_unknown_conversation_is_an_error_then_ended_client(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        await send(ws, {"type": "start", "conversation_id": "does-not-exist"})
        frames = await until_ended(ws)
        assert frames[0]["type"] == "error" and frames[0]["code"] == "assistant_conversation_not_found"
        assert frames[-1] == {"type": "ended", "reason": "client"}
        assert live_fake.conns == []
        await assert_released(env)


# ============================================================================ 7. concurrency
async def test_session_over_the_limit_is_busy_and_a_freed_slot_works_again(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_max_concurrent=2) as env:
        async with client(env.port) as a, client(env.port) as b, client(env.port) as c, client(env.port) as d:
            await start_live(env, a)
            await start_live(env, b)
            await send(c, {"type": "start"})
            assert ended_reason(await until_ended(c)) == "busy"
            assert len(live_fake.conns) == 2
            await send(a, {"type": "end"})
            assert ended_reason(await until_ended(a)) == "client"
            await wait_until(lambda: env.svc.live.active == 1, TIMEOUT, "one slot freed")
            _, ready = await start_live(env, d)
            assert ready["model"] == PRIMARY


# ============================================================================ 8. quota
async def test_session_reserves_live_seconds_and_refunds_the_unused_part(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_max_session_s=600) as env, client(env.port) as ws:
        await start_live(env, ws)
        assert await live_seconds(env) == 600  # reserved: min(LIVE_MAX_SESSION_S, seconds left)
        await send(ws, {"type": "end"})
        assert ended_reason(await until_ended(ws)) == "client"
        assert 1 <= await live_seconds(env) <= 5  # ended sends only after the settle


async def test_fewer_than_five_seconds_left_is_quota_without_upstream(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_daily_seconds=4) as env, client(env.port) as ws:
        await send(ws, {"type": "start"})
        assert await until_ended(ws) == [{"type": "ended", "reason": "quota"}]
        assert live_fake.conns == []
        assert await live_seconds(env) == 0
        await assert_released(env)


async def test_session_is_cut_short_at_the_daily_cap_with_quota(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_daily_seconds=5) as env, client(env.port) as ws:
        await start_live(env, ws)
        frames = await until_ended(ws, timeout=TIMEOUT + 5)
        assert frames[-1] == {"type": "ended", "reason": "quota"}
        await assert_released(env)


async def test_concurrent_reservations_never_exceed_the_daily_cap(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_daily_seconds=12) as env:
        store, day = env.svc.store, env.svc._today()
        grants = await asyncio.wait_for(asyncio.gather(*(store.reserve_live_seconds(day, 12, 600, 5) for _ in range(25))), TIMEOUT)
        assert sorted(grants) == [0] * 24 + [12]
        assert await live_seconds(env) == 12


async def test_concurrent_starts_over_the_cap_only_one_gets_a_session(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_daily_seconds=5, live_max_concurrent=3) as env:
        async with client(env.port) as a, client(env.port) as b, client(env.port) as c:
            socks = [a, b, c]
            await asyncio.gather(*(send(ws, {"type": "start"}) for ws in socks))
            firsts = await asyncio.gather(*(recv(ws) for ws in socks))
            assert sorted(f["type"] for f in firsts) == ["ended", "ended", "ready"]
            assert sorted(f.get("reason", "") for f in firsts if f["type"] == "ended") == ["quota", "quota"]
            winner = socks[[f["type"] for f in firsts].index("ready")]
            await send(winner, {"type": "end"})
            assert ended_reason(await until_ended(winner)) == "client"
            assert len(live_fake.conns) == 1
            assert await live_seconds(env) <= 5


# ============================================================================ 9. abuse
async def test_no_start_within_the_timeout_ends_as_idle(fake_ha, live_fake, tmp_path, monkeypatch):
    monkeypatch.setattr(live_mod, "START_TIMEOUT_S", 0.5)
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        assert await until_ended(ws) == [{"type": "ended", "reason": "idle"}]
        assert live_fake.conns == []
        await assert_released(env)


async def test_binary_before_ready_is_dropped(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        await send(ws, b"\x01" * 320)  # before start
        up, _ = await start_live(env, ws)
        assert up.audio_in() == []
        await send(ws, b"\x02" * 320)
        await up.wait_for_frame(lambda f: "realtimeInput" in f)
        assert up.audio_in() == [b"\x02" * 320]


async def test_frames_over_64_kib_are_dropped_and_the_session_survives(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        at_limit, over = b"\x03" * 65536, b"\x04" * 65537
        await send(ws, over)
        await send(ws, at_limit)
        await send(ws, b"\x05" * 320)
        await up.wait_for_frame(lambda f: "realtimeInput" in f)
        await wait_until(lambda: len(up.audio_in()) == 2, TIMEOUT, "two audio frames upstream")
        assert up.audio_in() == [at_limit, b"\x05" * 320]
        assert env.svc.live.active == 1


async def test_invalid_json_and_unknown_type_get_errors_and_the_session_survives(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await send(ws, "{not json")
        assert await recv(ws) == {"type": "error", "code": "invalid_message", "message": 'expected {type: text|end}'}
        await send(ws, {"type": "bogus"})
        assert (await recv(ws))["code"] == "invalid_message"
        await send(ws, {"type": "text", "text": "还在吗"})
        await up.wait_for_frame(lambda f: "realtimeInput" in f)
        assert up.text_in() == ["还在吗"]
        r = await asyncio.wait_for(env.http.get("/health"), TIMEOUT)
        assert r.status_code == 200


async def test_oversized_typed_text_is_cut_to_4000_chars(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await send(ws, {"type": "text", "text": "字" * 5000})
        await up.wait_for_frame(lambda f: "realtimeInput" in f)
        assert up.text_in() == ["字" * 4000]


# ============================================================================ 10. wake
async def hub_ws(port: int, origin: str | None = None) -> ClientConnection:
    return await open_ws(port, path="/ws", origin=origin)


async def test_wake_200_is_broadcast_as_assistant_wake_on_ws(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        ws = await hub_ws(env.port)
        try:
            assert (await recv(ws))["type"] == "snapshot"
            r = await wake(env, {"room": "living_room", "terminal": "kitchen-tablet"})
            assert r.status_code == 200 and r.json() == {"ok": True, "clients": 1}
            assert await recv_type(ws, "assistant.wake") == {
                "type": "assistant.wake", "room": "living_room", "terminal": "kitchen-tablet"}
        finally:
            await asyncio.wait_for(ws.close(), TIMEOUT)


async def test_repeat_wake_for_the_same_target_is_429_other_targets_are_fine(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        body = {"room": "living_room", "terminal": "kitchen-tablet"}
        assert (await wake(env, body)).status_code == 200
        again = await wake(env, body)
        assert again.status_code == 429 and again.json()["code"] == "assistant_wake_rate_limited"
        assert (await wake(env, {"room": "living_room", "terminal": "hall-tablet"})).status_code == 200
        assert (await wake(env, {"room": "kitchen", "terminal": "kitchen-tablet"})).status_code == 200


async def test_same_target_wakes_again_after_the_window(fake_ha, live_fake, tmp_path, monkeypatch):
    monkeypatch.setattr(live_mod, "WAKE_MIN_INTERVAL_S", 0.2)
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        assert (await wake(env, {"room": "bedroom"})).status_code == 200
        await asyncio.sleep(0.3)
        assert (await wake(env, {"room": "bedroom"})).status_code == 200


async def test_wake_when_disabled_is_503(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, key="") as env:
        r = await wake(env, {"room": "living_room"})
        assert r.status_code == 503 and r.json()["code"] == "assistant_disabled"


# ============================================================================ 11. not configured
async def test_disabled_assistant_ends_the_live_ws_as_unavailable_and_the_app_still_works(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, key="") as env, client(env.port) as ws:
        assert await until_ended(ws) == [{"type": "ended", "reason": "unavailable"}]
        assert live_fake.conns == []
        assert (await asyncio.wait_for(env.http.get("/api/devices"), TIMEOUT)).status_code == 200
        assert (await asyncio.wait_for(env.http.get("/api/assistant/status"), TIMEOUT)).json()["enabled"] is False
        ws_hub = await hub_ws(env.port)
        try:
            assert (await recv(ws_hub))["type"] == "snapshot"
        finally:
            await asyncio.wait_for(ws_hub.close(), TIMEOUT)


# ============================================================================ 12. key safety
async def test_key_stays_in_the_header_and_out_of_urls_and_logs_at_info(fake_ha, live_fake, tmp_path, caplog):
    caplog.set_level(logging.INFO)  # the production default (LOG_LEVEL=INFO)
    live_fake.plan = ["http400", "ok"]
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        frames = await key_scenario(env)
    assert GEMINI_KEY not in json.dumps(frames, ensure_ascii=False)
    assert caplog.records, "nothing was logged"
    for rec in caplog.records:
        assert GEMINI_KEY not in rec.getMessage(), rec.name
        assert GEMINI_KEY not in (rec.exc_text or ""), rec.name
    assert len(live_fake.conns) == 2
    for up in live_fake.conns:
        assert GEMINI_KEY not in up.path and "?" not in up.path
        assert up.headers.get("x-goog-api-key") == GEMINI_KEY


async def test_key_absent_from_logs_at_debug_because_websockets_client_is_filtered(fake_ha, live_fake, tmp_path, caplog):
    # websockets logs every handshake header at DEBUG ("> x-goog-api-key: ..."); app/api/auth.py filters that logger.
    caplog.set_level(logging.DEBUG)
    live_fake.plan = ["http400", "ok"]
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        assert any(isinstance(f, CredentialLogFilter) for f in logging.getLogger("websockets.client").filters)
        frames = await key_scenario(env)
    assert GEMINI_KEY not in json.dumps(frames, ensure_ascii=False)
    for rec in caplog.records:
        assert GEMINI_KEY not in rec.getMessage(), rec.name


# ============================================================================ shutdown and setup timing
async def test_hub_shutdown_ends_a_session_waiting_for_start(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        stopping = asyncio.create_task(env.svc.live.stop())
        try:
            assert await until_ended(ws, timeout=2) == [{"type": "ended", "reason": "unavailable"}]
            await asyncio.wait_for(stopping, TIMEOUT)
        finally:
            stopping.cancel()


async def test_hub_shutdown_ends_an_active_session_as_unavailable(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        stopping = asyncio.create_task(env.svc.live.stop())
        try:
            assert await until_ended(ws) == [{"type": "ended", "reason": "unavailable"}]
            await up.wait_closed()
            await asyncio.wait_for(stopping, TIMEOUT)
        finally:
            stopping.cancel()


async def test_mic_frames_sent_during_setup_are_dropped(fake_ha, live_fake, tmp_path):
    live_fake.plan = ["hold"]
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        await send(ws, {"type": "start"})
        up = await live_fake.arrive()  # hub is inside setup now
        await send(ws, b"\x06" * 320)
        live_fake.release.set()
        assert (await recv(ws))["type"] == "ready"
        await send(ws, b"\x07" * 320)
        await up.wait_for_frame(lambda f: "realtimeInput" in f)
        await wait_until(lambda: len(up.audio_in()) >= 1, TIMEOUT, "mic audio upstream")
        assert up.audio_in() == [b"\x07" * 320]


async def test_session_cap_below_five_seconds_still_starts(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_max_session_s=2) as env, client(env.port) as ws:
        await send(ws, {"type": "start"})
        first = await recv(ws)
        assert first["type"] == "ready", first
        await send(ws, {"type": "end"})
        await until_ended(ws)


# ============================================================================ 2b. handshake failure classes
@pytest.mark.parametrize("mode", ["http503", "http401", "http403", "http429", "http500"])
async def test_endpoint_wide_handshake_refusal_ends_without_fallback(fake_ha, live_fake, tmp_path, mode):
    live_fake.plan = [mode, "ok"]
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        await send(ws, {"type": "start"})
        frames = await until_ended(ws)
        assert frames[-2] == {"type": "error", "code": "assistant_upstream", "message": "cannot start the live session"}
        assert frames[-1] == {"type": "ended", "reason": "upstream_error"}
        assert [c.mode for c in live_fake.conns] == [mode]  # no second model attempt
        await assert_released(env)


async def test_redirect_is_not_followed_and_the_key_never_reaches_the_target(fake_ha, live_fake, tmp_path):
    live_fake.plan = ["redirect", "ok"]
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        await send(ws, {"type": "start"})
        assert ended_reason(await until_ended(ws)) == "upstream_error"
        assert [c.mode for c in live_fake.conns] == ["redirect"]
        await asyncio.sleep(0.2)  # a followed redirect would have reached the sink by now
        assert live_fake.sink_hits == []
        await assert_released(env)


async def test_unreachable_endpoint_ends_with_upstream_error_without_fallback(fake_ha, live_fake, tmp_path):
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    dead = sock.getsockname()[1]
    sock.close()  # nothing listens on this port any more
    async with live_env(fake_ha, tmp_path, live_fake, gemini_live_url=f"ws://127.0.0.1:{dead}/x") as env, client(env.port) as ws:
        await send(ws, {"type": "start"})
        assert ended_reason(await until_ended(ws)) == "upstream_error"
        assert live_fake.conns == []
        await assert_released(env)


# ============================================================================ 3b. origin check
async def test_foreign_origin_is_refused_with_403_even_with_a_valid_token(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        for path in (LIVE, "/ws"):
            with pytest.raises(InvalidStatus) as refused:
                await open_ws(env.port, origin="http://evil.example", path=path)
            assert refused.value.response.status_code == 403, path
        assert live_fake.conns == []


async def test_origin_matching_the_request_host_is_accepted(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        async with client(env.port, origin=f"http://127.0.0.1:{env.port}") as ws:
            _, ready = await start_live(env, ws)
            assert ready["model"] == PRIMARY
        ws_hub = await hub_ws(env.port, origin=f"http://127.0.0.1:{env.port}")
        try:
            assert (await recv(ws_hub))["type"] == "snapshot"
        finally:
            await asyncio.wait_for(ws_hub.close(), TIMEOUT)


async def test_origin_matching_x_forwarded_host_is_accepted(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:  # nginx sets X-Forwarded-Host to the client-visible host
        async with client(env.port, origin="https://hub.example.test", headers={"X-Forwarded-Host": "hub.example.test"}) as ws:
            _, ready = await start_live(env, ws)
            assert ready["model"] == PRIMARY


async def test_allowed_origins_setting_lets_a_dev_server_through(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, allowed_origins="http://dev.example:5173") as env:
        async with client(env.port, origin="http://dev.example:5173") as ws:
            _, ready = await start_live(env, ws)
            assert ready["model"] == PRIMARY
        with pytest.raises(InvalidStatus) as refused:
            await open_ws(env.port, origin="http://dev.example:5174")
        assert refused.value.response.status_code == 403


async def test_tailscale_identity_alone_without_origin_or_token_is_refused(fake_ha, live_fake, tmp_path):
    ts = {"Tailscale-User-Login": "alice@example.test"}
    async with live_env(fake_ha, tmp_path, live_fake, tailscale_auth_enabled=True, tailscale_trusted_proxies="127.0.0.1") as env:
        # control: the same identity with a same-host Origin is accepted, so the identity itself does authenticate
        ctl = await open_ws(env.port, token=None, origin=f"http://127.0.0.1:{env.port}", headers=ts, path="/ws")
        try:
            assert (await recv(ctl))["type"] == "snapshot"
        finally:
            await asyncio.wait_for(ctl.close(), TIMEOUT)
        for path in (LIVE, "/ws"):
            with pytest.raises(InvalidStatus) as refused:
                await open_ws(env.port, token=None, headers=ts, path=path)
            assert refused.value.response.status_code == 403, path
        assert live_fake.conns == []


# ============================================================================ 9b. limits
async def test_at_most_eight_sockets_wait_for_start_and_the_ninth_is_busy(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, contextlib.AsyncExitStack() as stack:
        waiting = [await stack.enter_async_context(client(env.port)) for _ in range(8)]
        nine = await stack.enter_async_context(client(env.port))
        assert ended_reason(await until_ended(nine)) == "busy"
        await start_live(env, waiting[0])  # one start frees one waiting slot
        tenth = await stack.enter_async_context(client(env.port))
        _, ready = await start_live(env, tenth)
        assert ready["model"] == PRIMARY


async def test_text_frames_over_16_kib_are_rejected_before_and_during_the_session(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        await send(ws, {"type": "start", "room": "r" * 20000})  # a 20 KB control frame
        assert (await recv(ws))["code"] == "expected_start"
        up, _ = await start_live(env, ws)
        await send(ws, {"type": "text", "text": "字" * 6000})  # 18 000 bytes of JSON
        assert await recv(ws) == {"type": "error", "code": "invalid_message", "message": "expected {type: text|end}"}
        await send(ws, {"type": "text", "text": "好"})
        assert await recv(ws) == {"type": "transcript", "role": "user", "text": "好", "final": True}
        await up.wait_for_frame(lambda f: "realtimeInput" in f)
        assert up.text_in() == ["好"]


async def test_mic_audio_beyond_about_1_5x_real_time_is_dropped(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        frame = b"\x08" * 16000  # 0.5 s of 16 kHz PCM16
        for _ in range(10):
            await send(ws, frame)
        await wait_until(lambda: len(up.audio_in()) >= 5, TIMEOUT, "burst forwarded")
        await asyncio.sleep(0.2)
        n = len(up.audio_in())
        assert 5 <= n <= 7, n  # the burst allowance is 96 000 bytes, six frames
        await asyncio.sleep(0.6)  # refills about 28 800 bytes
        await send(ws, b"\x09" * 16000)
        await wait_until(lambda: len(up.audio_in()) == n + 1, TIMEOUT, "paced frame forwarded")
        assert up.audio_in()[-1] == b"\x09" * 16000


async def test_typed_text_faster_than_one_per_second_gets_rate_limited(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await send(ws, {"type": "text", "text": "一"})
        assert await recv(ws) == {"type": "transcript", "role": "user", "text": "一", "final": True}
        await send(ws, {"type": "text", "text": "二"})
        assert await recv(ws) == {"type": "error", "code": "rate_limited", "message": "at most 1 text message per second"}
        await asyncio.sleep(1.05)
        await send(ws, {"type": "text", "text": "三"})
        assert await recv(ws) == {"type": "transcript", "role": "user", "text": "三", "final": True}
        await wait_until(lambda: up.text_in() == ["一", "三"], TIMEOUT, "typed text upstream")


# ============================================================================ 4b. tool call ids and cancellation
def gate_light_call(monkeypatch: pytest.MonkeyPatch) -> tuple[asyncio.Event, asyncio.Event]:
    """Holds the first control_device call on BED inside the tool (so after dispatch) until ``gate`` is set."""
    started, gate = asyncio.Event(), asyncio.Event()
    original = AssistantTools.call

    async def gated(self: AssistantTools, name: str, args: dict[str, Any]) -> dict[str, Any]:
        if name == "control_device" and args.get("alias") == BED and not started.is_set():
            started.set()
            await asyncio.wait_for(gate.wait(), TIMEOUT)
        return await original(self, name, args)

    monkeypatch.setattr(AssistantTools, "call", gated)
    return started, gate


async def test_cancellation_stops_only_the_matching_queued_call(fake_ha, live_fake, tmp_path, monkeypatch):
    started, gate = gate_light_call(monkeypatch)
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send(tool_call(
            ("c1", "control_device", {"alias": BED, "action": "turn_on"}),
            ("c2", "control_device", {"alias": FAN, "action": "turn_on"}),
            ("c3", "control_device", {"alias": FAN, "action": "turn_off"}),
        ))
        await asyncio.wait_for(started.wait(), TIMEOUT)  # c1 dispatched, c2 and c3 queued behind it
        await up.send({"toolCallCancellation": {"ids": ["c2"]}})
        sess = live_session(env)
        await wait_until(lambda: "c2" in sess._cancelled, TIMEOUT, "cancellation processed")
        gate.set()
        await up.wait_for_frame(lambda f: "toolResponse" in f)
        assert [r["id"] for r in up.tool_responses()] == ["c1", "c3"]
        assert [(c["domain"], c["service"]) for c in service_calls(fake_ha)] == [("light", "turn_on"), ("fan", "turn_off")]


async def test_cancelling_a_dispatched_call_still_runs_it_and_suppresses_its_reply(fake_ha, live_fake, tmp_path, monkeypatch):
    started, gate = gate_light_call(monkeypatch)
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send(tool_call(("d1", "control_device", {"alias": BED, "action": "turn_on"})))
        await asyncio.wait_for(started.wait(), TIMEOUT)
        await up.send({"toolCallCancellation": {"ids": ["d1"]}})
        sess = live_session(env)
        await wait_until(lambda: "d1" in sess._cancelled, TIMEOUT, "cancellation processed")
        gate.set()
        await wait_until(lambda: not sess._calls, TIMEOUT, "batch finished")
        assert [(c["domain"], c["service"]) for c in service_calls(fake_ha)] == [("light", "turn_on")]
        assert any(a["alias"] == BED and a["action"] == "turn_on" for a in await activity(env, "ai:phone"))
        await send(ws, {"type": "text", "text": "ping"})  # frames are ordered: a late toolResponse would come first
        await up.wait_for_frame(lambda f: "realtimeInput" in f)
        assert up.tool_responses() == []


async def test_each_call_gets_exactly_one_reply_and_the_excess_over_eight_is_refused(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send(tool_call(*[(f"b{i}", "get_device_state", {"alias": BED}) for i in range(10)]))
        await up.wait_for_frame(lambda f: "toolResponse" in f)
        replies = up.tool_responses()
        assert sorted(r["id"] for r in replies) == sorted(f"b{i}" for i in range(10))
        assert sorted(r["id"] for r in replies if "too many" in json.dumps(r["response"])) == ["b8", "b9"]
        assert len([f for f in up.json_frames() if "toolResponse" in f]) == 1


async def test_duplicate_missing_and_oversized_ids_get_no_reply_and_the_rest_do(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        read = {"name": "get_device_state", "args": {"alias": BED}}
        await up.send({"toolCall": {"functionCalls": [
            {"id": "ok1", **read}, {"id": "ok1", **read},  # the second "ok1" is a duplicate
            {**read},  # no id
            {"id": "y" * 129, **read},  # over 128 chars
            {"id": "", **read},
            {"id": "ok2", "name": "list_scenes", "args": {}},
        ]}})
        await up.wait_for_frame(lambda f: "toolResponse" in f)
        assert sorted(r["id"] for r in up.tool_responses()) == ["ok1", "ok2"]
        assert len([f for f in up.json_frames() if "toolResponse" in f]) == 1


# ============================================================================ 8b. quota settlement
async def test_settling_a_session_id_twice_refunds_once(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        store, day = env.svc.store, env.svc._today()
        assert await asyncio.wait_for(store.reserve_live_seconds(day, 3600, 10, 5, "sid-1"), TIMEOUT) == 10
        assert await live_seconds(env) == 10
        await asyncio.wait_for(store.settle_live_seconds("sid-1", 3), TIMEOUT)  # refund 7
        await asyncio.wait_for(store.settle_live_seconds("sid-1", 3), TIMEOUT)  # same id again: nothing
        await asyncio.wait_for(store.settle_live_seconds("never-reserved", 0), TIMEOUT)
        assert await live_seconds(env) == 3


async def test_a_reservation_settled_with_no_use_is_not_charged(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        store, day = env.svc.store, env.svc._today()
        assert await asyncio.wait_for(store.reserve_live_seconds(day, 3600, 600, 5, "sid-2"), TIMEOUT) == 600
        await asyncio.wait_for(store.settle_live_seconds("sid-2", 0), TIMEOUT)
        assert await live_seconds(env) == 0


async def test_session_that_never_reaches_ready_is_charged_only_its_elapsed_time(fake_ha, live_fake, tmp_path):
    live_fake.plan = ["http503"]
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        await send(ws, {"type": "start"})
        assert ended_reason(await until_ended(ws)) == "upstream_error"
        await assert_released(env)
        assert await live_seconds(env) <= 2  # the 600 s reservation came back at teardown


# ============================================================================ 7b. live and REST chat on one conversation
async def test_live_and_rest_chat_on_one_conversation_keep_every_turn(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        env.gemini.add(txt("首答"))
        cid = (await chat(env, "首句")).json()["conversation_id"]
        hold = Hold(then=txt("次答"))  # the REST chat loaded its turns and is waiting on Gemini
        env.gemini.add(hold)
        rest = asyncio.create_task(chat(env, "休息句", conversation_id=cid))
        await asyncio.wait_for(hold.started.wait(), TIMEOUT)
        up, _ = await start_live(env, ws, conversation_id=cid)
        await send(ws, {"type": "text", "text": "直播句"})
        assert (await recv(ws))["text"] == "直播句"
        await up.send({"serverContent": {"outputTranscription": {"text": "直播答"}}})
        await up.send({"serverContent": {"turnComplete": True}})
        await eventually(lambda: stored_turns(env, cid), lambda t: len(t) == 4)  # the live turns are stored first
        hold.release.set()
        assert (await asyncio.wait_for(rest, TIMEOUT)).status_code == 200
        texts = sorted(t["text"] for t in await stored_turns(env, cid))
        assert texts == sorted(["首句", "首答", "休息句", "次答", "直播句", "直播答"])
        await send(ws, {"type": "end"})
        assert ended_reason(await until_ended(ws)) == "client"


# ============================================================================ 10b. wake limits
async def test_wake_per_credential_limit_is_20_a_minute_and_other_credentials_are_not_affected(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env:
        for i in range(20):
            assert (await wake(env, {"room": f"room{i}"})).status_code == 200
        again = await wake(env, {"room": "room20"})
        assert again.status_code == 429 and "from this credential" in again.json()["message"]
        async with auth_client(env, OTHER_AUTH["Authorization"].split()[1]) as other:
            assert (await wake(env, {"room": "room20"}, other)).status_code == 200


async def test_wake_hub_wide_limit_is_60_a_minute_across_credentials(fake_ha, live_fake, tmp_path):
    tokens = "a:tok-a-wake-0001,b:tok-b-wake-0001,c:tok-c-wake-0001,d:tok-d-wake-0001"
    async with live_env(fake_ha, tmp_path, live_fake, api_tokens=tokens) as env:
        for name in ("a", "b", "c"):
            async with auth_client(env, f"tok-{name}-wake-0001") as c:
                for i in range(20):
                    assert (await wake(env, {"room": f"{name}{i}"}, c)).status_code == 200
        async with auth_client(env, "tok-d-wake-0001") as d:
            r = await wake(env, {"room": "d0"}, d)
        assert r.status_code == 429 and "hub wide" in r.json()["message"]


# ============================================================================ 13. stop()
async def test_stop_ends_every_session_releases_slots_and_quota_within_the_bound(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_max_session_s=600) as env:
        async with client(env.port) as a, client(env.port) as b, client(env.port) as c:
            up_a, _ = await start_live(env, a)
            up_b, _ = await start_live(env, b)
            assert await live_seconds(env) == 1200  # two reservations of LIVE_MAX_SESSION_S
            t0 = time.monotonic()
            await asyncio.wait_for(env.svc.live.stop(), TIMEOUT)
            assert time.monotonic() - t0 < TIMEOUT
            for ws in (a, b):
                assert ended_reason(await until_ended(ws)) == "unavailable"
            assert ended_reason(await until_ended(c)) == "unavailable"  # still awaiting start: ended too
            await up_a.wait_closed()
            await up_b.wait_closed()
            assert env.svc.live.active == 0 and not env.svc.live.sessions
            assert await live_seconds(env) <= 10  # both reservations settled, only elapsed seconds kept
        async with client(env.port) as late:
            assert ended_reason(await until_ended(late)) == "unavailable"  # no new sessions once stopping


# ============================================================================ first speech, idle default, farewell, warning, replacement
async def frames_for(ws: ClientConnection, seconds: float) -> list[Any]:
    """Frames that arrive within ``seconds``. A quiet window is not an error."""
    out: list[Any] = []
    loop = asyncio.get_running_loop()
    end = loop.time() + seconds
    while (left := end - loop.time()) > 0:
        try:
            out.append(_decode(await asyncio.wait_for(ws.recv(), left)))
        except TimeoutError:
            break
    return out


def ended_frames(frames: list[Any]) -> list[dict[str, Any]]:
    return [f for f in frames if isinstance(f, dict) and f.get("type") == "ended"]


def declared_tools(body: dict[str, Any]) -> set[str]:
    return {d["name"] for t in body.get("tools", []) for d in t.get("functionDeclarations", [])}


class Collector:
    """Reads every frame of one client socket in a background task (for tests where several sockets race).
    Each receive has a timeout that only re-arms a quiet socket; ``cancel`` stops the task."""

    def __init__(self, ws: ClientConnection) -> None:
        self.ws = ws
        self.frames: list[Any] = []
        self.done = False
        self.task = asyncio.create_task(self._run())

    async def _run(self) -> None:
        try:
            while True:
                try:
                    raw = await asyncio.wait_for(self.ws.recv(), TIMEOUT)
                except TimeoutError:
                    continue  # quiet socket: keep reading
                self.frames.append(_decode(raw))
        except Exception:  # noqa: BLE001 - the socket closed
            self.done = True

    def ended(self, reason: str) -> bool:
        return any(isinstance(f, dict) and f.get("type") == "ended" and f.get("reason") == reason for f in self.frames)

    def has(self, kind: str) -> bool:
        return any(isinstance(f, dict) and f.get("type") == kind for f in self.frames)

    def cancel(self) -> None:
        self.task.cancel()


# ---- first speech -----------------------------------------------------------------------------
@pytest.mark.parametrize("kind", ["voiceActivity", "inputTranscription", "text"])
async def test_any_user_activity_inside_the_first_speech_window_keeps_the_session(fake_ha, live_fake, tmp_path, kind):
    async with live_env(fake_ha, tmp_path, live_fake, live_first_speech_s=0.6, live_idle_timeout_s=30) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await asyncio.sleep(0.3)
        if kind == "voiceActivity":
            await up.send({"voiceActivity": {"type": "ACTIVITY_START"}})
        elif kind == "inputTranscription":
            await up.send({"serverContent": {"inputTranscription": {"text": "你好"}}})
        else:
            await send(ws, {"type": "text", "text": "你好"})
        quiet = await frames_for(ws, 1.0)  # well past the 0.6 s window
        assert ended_frames(quiet) == [], quiet
        assert live_session(env).reason is None
        await send(ws, {"type": "end"})
        assert ended_reason(await until_ended(ws)) == "client"


async def test_no_user_activity_within_the_first_speech_window_ends_idle(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_first_speech_s=0.5, live_idle_timeout_s=30) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        t0 = time.monotonic()
        assert await until_ended(ws) == [{"type": "ended", "reason": "idle"}]
        assert 0.4 <= time.monotonic() - t0 <= 2.5  # the watchdog polls at most once a second
        await up.wait_closed()
        await assert_released(env)


async def test_first_speech_window_counts_from_ready_not_from_connect(fake_ha, live_fake, tmp_path):
    live_fake.plan = ["hold"]  # setupComplete is held back: the handshake is done, the session is not ready yet
    async with live_env(fake_ha, tmp_path, live_fake, live_first_speech_s=0.8, live_idle_timeout_s=30) as env, client(env.port) as ws:
        await send(ws, {"type": "start"})
        await live_fake.arrive()
        await asyncio.sleep(1.5)  # twice the window, measured from connect
        live_fake.release.set()
        assert (await recv(ws))["type"] == "ready"
        ready_t = time.monotonic()
        quiet = await frames_for(ws, 0.5)
        assert ended_frames(quiet) == [], "the window must not run during setup"
        assert await until_ended(ws) == [{"type": "ended", "reason": "idle"}]
        assert time.monotonic() - ready_t >= 0.7


async def test_idle_default_is_ten_seconds_and_model_speech_still_suppresses_it(fake_ha, live_fake, tmp_path):
    defaults = Settings(_env_file=None)
    assert (defaults.live_idle_timeout_s, defaults.live_first_speech_s, defaults.live_max_session_s) == (10.0, 8.0, 300.0)
    async with live_env(fake_ha, tmp_path, live_fake, live_idle_timeout_s=0.6, live_first_speech_s=5) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send({"serverContent": {"inputTranscription": {"text": "嗯"}}})
        for _ in range(8):  # about 1.6 s of model audio, longer than the idle timeout
            await up.send({"serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": b64(b"\x00\x01" * 240)}}]}}})
            await asyncio.sleep(0.2)
        assert live_session(env).reason is None, "idle must not end the session while the model speaks"
        await up.send({"serverContent": {"generationComplete": True}})
        frames = await until_ended(ws)
        assert frames[-1] == {"type": "ended", "reason": "idle"}
        assert len(ended_frames(frames)) == 1


# ---- farewell ----------------------------------------------------------------------------------
async def test_end_session_is_offered_to_live_only_and_rest_chat_cannot_call_it(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        assert "end_session" in {d["name"] for t in up.setup["tools"] for d in t["functionDeclarations"]}
        env.gemini.add(fc("end_session"), txt("好的"))
        assert (await chat(env, "再见")).status_code == 200
        assert "end_session" not in declared_tools(env.gemini.requests[0]["body"])
        assert env.gemini.last_tool(1)["error"] == "unknown tool 'end_session'"
        await send(ws, {"type": "end"})
        assert ended_reason(await until_ended(ws)) == "client"


async def test_live_system_prompt_forbids_ending_on_a_follow_up_request(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        text = up.setup["systemInstruction"]["parts"][0]["text"]
        assert "谢谢，再把灯调暗点" in text and "不是结束" in text and "end_session" in text
        await send(ws, {"type": "end"})
        assert ended_reason(await until_ended(ws)) == "client"


async def test_end_session_then_final_audio_and_transcript_then_farewell_at_turn_complete(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_first_speech_s=30) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send({"serverContent": {"inputTranscription": {"text": "谢谢，没事了"}}})
        await up.send(tool_call(("bye", "end_session", {})))
        assert (await reply_for(up, "bye"))["response"]["ok"] is True
        await wait_until(lambda: live_session(env).farewell, TIMEOUT, "farewell armed")
        await up.send({"serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": b64(b"\x21\x00" * 240)}}]}}})
        await up.send({"serverContent": {"outputTranscription": {"text": "再见。"}}})
        seen = await frames_for(ws, 0.5)
        assert ended_frames(seen) == [], "the farewell waits for turn_complete"
        await up.send({"serverContent": {"turnComplete": True}})
        seen += await until_ended(ws)
        assert seen[-1] == {"type": "ended", "reason": "farewell"}

        def idx(pred: Any) -> int:
            return next(i for i, f in enumerate(seen) if pred(f))

        i_audio = idx(lambda f: isinstance(f, bytes))
        i_final = idx(lambda f: isinstance(f, dict) and f.get("role") == "assistant" and f.get("final") is True)
        i_turn = idx(lambda f: isinstance(f, dict) and f.get("type") == "turn_complete")
        assert seen[i_final]["text"] == "再见。"
        assert i_audio < i_turn and i_final < i_turn < len(seen) - 1
        await up.wait_closed()
        await assert_released(env)


async def test_farewell_without_turn_complete_ends_within_the_limit(fake_ha, live_fake, tmp_path, monkeypatch):
    assert live_mod.FAREWELL_TURN_S == 8.0
    monkeypatch.setattr(live_mod, "FAREWELL_TURN_S", 0.6)
    async with live_env(fake_ha, tmp_path, live_fake, live_first_speech_s=30) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        await up.send(tool_call(("bye", "end_session", {})))
        await reply_for(up, "bye")
        t0 = time.monotonic()
        assert await until_ended(ws) == [{"type": "ended", "reason": "farewell"}]
        assert 0.5 <= time.monotonic() - t0 <= 2.5  # the watchdog polls at most once a second
        await up.wait_closed()
        await assert_released(env)


# ---- warning -----------------------------------------------------------------------------------
async def test_warning_defaults_are_thirty_seconds_left_and_sixty_second_sessions(fake_ha, live_fake, tmp_path):
    assert (live_mod.WARN_BEFORE_S, live_mod.WARN_MIN_SESSION_S) == (30, 60)


async def test_warning_is_sent_once_with_seconds_left_and_the_model_receives_nothing(fake_ha, live_fake, tmp_path, monkeypatch):
    monkeypatch.setattr(live_mod, "WARN_MIN_SESSION_S", 1)
    monkeypatch.setattr(live_mod, "WARN_BEFORE_S", 2)
    async with live_env(fake_ha, tmp_path, live_fake, live_max_session_s=4, live_first_speech_s=30, live_idle_timeout_s=30) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        frames = await until_ended(ws, timeout=TIMEOUT + 5)
        warnings = [f for f in frames if isinstance(f, dict) and f.get("type") == "warning"]
        assert len(warnings) == 1, warnings
        assert warnings[0]["code"] == "max_duration" and 1 <= warnings[0]["seconds_left"] <= 2
        assert frames[-1] == {"type": "ended", "reason": "max_duration"}
        assert [f for f in up.json_frames() if "setup" not in f] == []  # nothing but the setup reached the model
        await assert_released(env)


async def test_warning_code_is_quota_when_the_daily_quota_cuts_the_session(fake_ha, live_fake, tmp_path, monkeypatch):
    monkeypatch.setattr(live_mod, "WARN_MIN_SESSION_S", 1)
    monkeypatch.setattr(live_mod, "WARN_BEFORE_S", 2)
    async with live_env(fake_ha, tmp_path, live_fake, live_max_session_s=10, live_daily_seconds=6,
                        live_first_speech_s=30, live_idle_timeout_s=30) as env, client(env.port) as ws:
        await start_live(env, ws)
        frames = await until_ended(ws, timeout=TIMEOUT + 5)
        warnings = [f for f in frames if isinstance(f, dict) and f.get("type") == "warning"]
        assert len(warnings) == 1 and warnings[0]["code"] == "quota", warnings
        assert frames[-1] == {"type": "ended", "reason": "quota"}


async def test_no_warning_for_a_session_of_sixty_seconds_or_less(fake_ha, live_fake, tmp_path, monkeypatch):
    monkeypatch.setattr(live_mod, "WARN_MIN_SESSION_S", 3)  # the rule is strictly "longer than"
    monkeypatch.setattr(live_mod, "WARN_BEFORE_S", 10)  # would otherwise warn at once
    async with live_env(fake_ha, tmp_path, live_fake, live_max_session_s=3, live_first_speech_s=30, live_idle_timeout_s=30) as env, client(env.port) as ws:
        await start_live(env, ws)
        frames = await until_ended(ws, timeout=TIMEOUT + 5)
        assert not any(isinstance(f, dict) and f.get("type") == "warning" for f in frames), frames
        assert frames[-1] == {"type": "ended", "reason": "max_duration"}


# ---- replacement by client_id -------------------------------------------------------------------
CID = "kitchen-tablet-01"  # 16 characters: valid


async def test_same_user_and_client_id_replaces_the_old_session_even_at_one_slot(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_max_concurrent=1) as env, contextlib.AsyncExitStack() as stack:
        a = await stack.enter_async_context(client(env.port))
        b = await stack.enter_async_context(client(env.port))
        up_a, _ = await start_live(env, a, client_id=CID)
        up_b, ready_b = await start_live(env, b, client_id=CID)  # no busy: the old slot is freed first
        assert ready_b["model"] == PRIMARY
        assert ended_reason(await until_ended(a)) == "replaced"
        await up_a.wait_closed()
        assert env.svc.live.active == 1 and len(env.svc.live.sessions) == 1
        await send(b, {"type": "end"})
        assert ended_reason(await until_ended(b)) == "client"
        await assert_released(env)


@pytest.mark.parametrize("a_id, b_id", [
    (CID, None),  # a missing client_id never replaces
    (CID, "short"),  # too short: ignored, so nothing to match
    (CID, "bad id with spaces!"),  # invalid characters
    (CID, "x" * 65),  # too long
    ("short", "short"),  # the invalid id of the old session is not a match either
])
async def test_missing_or_invalid_client_id_never_replaces_anything(fake_ha, live_fake, tmp_path, a_id, b_id):
    async with live_env(fake_ha, tmp_path, live_fake, live_max_concurrent=1) as env, contextlib.AsyncExitStack() as stack:
        a = await stack.enter_async_context(client(env.port))
        b = await stack.enter_async_context(client(env.port))
        extra_a = {"client_id": a_id} if a_id is not None else {}
        extra_b = {"client_id": b_id} if b_id is not None else {}
        await start_live(env, a, **extra_a)
        await send(b, {"type": "start", **extra_b})
        assert ended_reason(await until_ended(b)) == "busy"
        assert ended_frames(await frames_for(a, 0.2)) == []
        assert live_session(env).reason is None
        await send(a, {"type": "end"})
        assert ended_reason(await until_ended(a)) == "client"


async def test_other_user_with_the_same_client_id_never_replaces(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_max_concurrent=1) as env, contextlib.AsyncExitStack() as stack:
        a = await stack.enter_async_context(client(env.port))
        b = await stack.enter_async_context(client(env.port, token=OTHER_TOKEN))
        await start_live(env, a, client_id=CID)
        await send(b, {"type": "start", "client_id": CID})
        assert ended_reason(await until_ended(b)) == "busy"
        assert ended_frames(await frames_for(a, 0.2)) == []
        assert live_session(env).reason is None
        await send(a, {"type": "end"})
        assert ended_reason(await until_ended(a)) == "client"


async def test_two_concurrent_replacing_starts_leave_one_session_and_no_slot_leak(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_max_concurrent=1) as env, contextlib.AsyncExitStack() as stack:
        a = await stack.enter_async_context(client(env.port))
        b = await stack.enter_async_context(client(env.port))
        c = await stack.enter_async_context(client(env.port))
        await start_live(env, a, client_id=CID)
        col_b, col_c = Collector(b), Collector(c)
        stack.callback(col_b.cancel)
        stack.callback(col_c.cancel)
        await asyncio.gather(send(b, {"type": "start", "client_id": CID}), send(c, {"type": "start", "client_id": CID}))
        assert ended_reason(await until_ended(a)) == "replaced"
        # the second starter replaces the first one, so exactly one of b and c survives
        await wait_until(lambda: (col_b.ended("replaced") and not col_c.done) or (col_c.ended("replaced") and not col_b.done),
                         TIMEOUT, "one replaced, one survivor")
        survivor, survivor_ws = (col_c, c) if col_b.ended("replaced") else (col_b, b)
        loser = col_b if survivor is col_c else col_c
        await wait_until(lambda: survivor.has("ready"), TIMEOUT, "survivor ready")
        assert loser.ended("replaced") and not survivor.ended("replaced")
        for col in (col_b, col_c):
            assert not col.has("busy") and not col.ended("busy")
        await asyncio.sleep(0.3)  # settle: a leaked slot would show as active 2 or a stuck session
        assert env.svc.live.active == 1 and len(env.svc.live.sessions) == 1
        await send(survivor_ws, {"type": "end"})
        await wait_until(lambda: survivor.done, TIMEOUT, "survivor closed")
        assert survivor.ended("client")
        await assert_released(env)


# ============================================================================ end_session response and output after it
GOODBYE_NOTE = "会话即将结束，不要再说话。"
FIRST_AUDIO = b"\x11\x00" * 240  # model audio before the end_session call
AFTER_AUDIO = b"\x22\x00" * 240  # model audio after the end_session response


def model_audio(pcm: bytes) -> dict[str, Any]:
    return {"serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": b64(pcm)}}]}}}


async def test_output_after_the_end_session_response_passes_and_the_session_ends_farewell_at_turn_complete(fake_ha, live_fake, tmp_path):
    async with live_env(fake_ha, tmp_path, live_fake, live_first_speech_s=30, live_idle_timeout_s=30) as env, client(env.port) as ws:
        up, ready = await start_live(env, ws)
        await up.send({"serverContent": {"inputTranscription": {"text": "谢谢，没事了"}}})
        await up.send(model_audio(FIRST_AUDIO))
        await up.send({"serverContent": {"outputTranscription": {"text": "好的，再见。"}}})
        await up.send(tool_call(("bye", "end_session", {})))
        reply = await reply_for(up, "bye")
        assert reply["response"]["ok"] is True and reply["response"]["note"] == GOODBYE_NOTE  # plus the _notice of every tool
        await wait_until(lambda: live_session(env).farewell, TIMEOUT, "farewell armed")
        await up.send(model_audio(AFTER_AUDIO))
        await up.send({"serverContent": {"outputTranscription": {"text": "慢走。"}}})
        await up.send({"serverContent": {"turnComplete": True}})
        frames = await until_ended(ws)
        assert frames == [
            {"type": "transcript", "role": "user", "text": "谢谢，没事了", "final": False},
            FIRST_AUDIO,
            {"type": "transcript", "role": "assistant", "text": "好的，再见。", "final": False},
            AFTER_AUDIO,  # passes through after the end_session response
            {"type": "transcript", "role": "assistant", "text": "慢走。", "final": False},
            {"type": "transcript", "role": "user", "text": "谢谢，没事了", "final": True},
            {"type": "transcript", "role": "assistant", "text": "好的，再见。慢走。", "final": True},
            {"type": "turn_complete"},
            {"type": "ended", "reason": "farewell"},
        ]
        assert await stored_turns(env, ready["conversation_id"]) == [
            {"role": "user", "text": "谢谢，没事了"},
            {"role": "model", "text": "好的，再见。慢走。"},
        ]
        await up.wait_closed()
        await assert_released(env)


async def test_prompts_say_a_device_is_changed_only_after_an_ok_tool_call(fake_ha, live_fake, tmp_path):
    rule = "除非本轮有工具调用返回 ok，否则绝不能说某个设备已经被改变"
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        live_text = up.setup["systemInstruction"]["parts"][0]["text"]
        chat_text = env.svc.system_prompt(voice=False)
        assert rule in live_text and rule in chat_text
        await send(ws, {"type": "end"})
        assert ended_reason(await until_ended(ws)) == "client"


async def test_live_and_chat_prompts_say_a_dim_request_turns_an_off_light_on_at_low_brightness(fake_ha, live_fake, tmp_path):
    rule = ("灯是关着的时候", "以较低的亮度把灯打开")
    async with live_env(fake_ha, tmp_path, live_fake) as env, client(env.port) as ws:
        up, _ = await start_live(env, ws)
        live_text = up.setup["systemInstruction"]["parts"][0]["text"]
        chat_text = env.svc.system_prompt(voice=False)
        for text in (live_text, chat_text):
            assert all(r in text for r in rule), text
        env.gemini.add(txt("好"))
        assert (await chat(env, "把灯调暗")).status_code == 200
        sent = env.gemini.requests[0]["body"]["systemInstruction"]["parts"][0]["text"]
        assert all(r in sent for r in rule)
        await send(ws, {"type": "end"})
        assert ended_reason(await until_ended(ws)) == "client"
