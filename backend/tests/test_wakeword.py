"""Wake word forwarding: WS ``/ws/assistant/wake`` (app/api/ws.py), app/assistant/wakeword.py (Wyoming client and stream logic)
and the wake budget shared with ``POST /api/assistant/live/wake`` (LiveManager.count_wake in app/assistant/live.py).
The openWakeWord server is ``fake_wyoming.FakeWyoming`` on 127.0.0.1; HA is FakeHA; the hub runs under real uvicorn
(``test_scenes_crud.serve``). Constants are patched small where the test needs them. Every await has a timeout."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import gc
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

from app.assistant import wakeword as wk
from app.assistant.errors import AssistantError
from app.main import create_app
from fake_ha import FakeHA
from fake_wyoming import FakeWyoming
from support import make_settings, wait_until, write_config
from test_scenes_crud import serve

TIMEOUT = 5.0
WAKE = "/ws/assistant/wake"
PHONE_TOKEN = "phone-test-token"
OTHER_TOKEN = "other-test-token"  # a second static token: its own credential for the wake budgets
PCM_FRAME = b"\x01\x00" * 2000  # 4000 bytes = 0.125 s of 16 kHz PCM16 mono
SMALL_FRAME = b"\x01\x00" * 160  # 320 bytes = 10 ms, the smallest frame that counts as audio


@dataclass
class Env:
    app: Any
    port: int


@pytest_asyncio.fixture(loop_scope="function")
async def wy():
    fake = FakeWyoming()
    await fake.start()
    yield fake
    await fake.stop()
    assert not fake.errors, f"fake wyoming raised internally: {fake.errors!r}"


def make_app(fake_ha: FakeHA, root: Path, **overrides: Any) -> Any:
    values: dict[str, Any] = dict(api_tokens=f"phone:{PHONE_TOKEN}")
    values.update(overrides)
    return create_app(make_settings(write_config(root), fake_ha.http_url, **values))


@asynccontextmanager
async def wake_env(fake_ha: FakeHA, root: Path, wy: FakeWyoming, **overrides: Any) -> AsyncIterator[Env]:
    overrides.setdefault("wakeword_uri", wy.uri)
    app = make_app(fake_ha, root, **overrides)
    async with serve(app) as port:
        yield Env(app=app, port=port)


def svc_of(env: Env) -> Any:
    return env.app.state.services.assistant


async def open_wake(port: int, token: str | None = PHONE_TOKEN, origin: str | None = None) -> ClientConnection:
    headers: dict[str, str] = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if origin:
        headers["Origin"] = origin
    return await connect(f"ws://127.0.0.1:{port}{WAKE}", additional_headers=headers or None,
                         open_timeout=TIMEOUT, close_timeout=TIMEOUT)


async def send_json(ws: ClientConnection, msg: dict[str, Any]) -> None:
    await asyncio.wait_for(ws.send(json.dumps(msg)), TIMEOUT)


async def send_audio(ws: ClientConnection, data: bytes) -> None:
    await asyncio.wait_for(ws.send(data), TIMEOUT)


async def recv_until(ws: ClientConnection, pred: Any, timeout: float = TIMEOUT) -> dict[str, Any]:
    """Next JSON frame matching ``pred``; other frames (statuses, errors) are skipped."""

    async def read() -> dict[str, Any]:
        while True:
            m = json.loads(await asyncio.wait_for(ws.recv(), timeout))
            if pred(m):
                return m

    return await asyncio.wait_for(read(), timeout)


def is_status(value: str) -> Any:
    return lambda m: m.get("type") == "status" and m.get("wakeword") == value


def is_wake(m: dict[str, Any]) -> bool:
    return m.get("type") == "wake"


async def open_stream(port: int, token: str | None = PHONE_TOKEN, **hello: str) -> ClientConnection:
    """Connect, send hello, wait for ``status ok`` (the hub has an open Wyoming connection by then)."""
    ws = await open_wake(port, token)
    await send_json(ws, {"type": "hello", **hello})
    await recv_until(ws, is_status("ok"))
    return ws


async def assert_no_message(ws: ClientConnection, seconds: float = 0.4) -> None:
    with contextlib.suppress(TimeoutError):
        m = await asyncio.wait_for(ws.recv(), seconds)
        raise AssertionError(f"unexpected frame {m!r}")


async def closed(ws: ClientConnection, timeout: float = TIMEOUT) -> tuple[list[dict[str, Any]], ConnectionClosed]:
    """Frames up to the close, and the close itself (``exc.rcvd.code`` / ``.reason``)."""
    msgs: list[dict[str, Any]] = []

    async def read() -> ConnectionClosed:
        while True:
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout)
            except ConnectionClosed as exc:
                return exc
            msgs.append(json.loads(raw))

    return msgs, await asyncio.wait_for(read(), timeout + 1)


async def until(pred: Any, message: str) -> None:
    await wait_until(pred, timeout=TIMEOUT, message=message)


# ============================================================================ disabled, auth, hello
async def test_empty_uri_disables_the_endpoint_with_status_and_close(fake_ha, tmp_path):
    app = make_app(fake_ha, tmp_path, wakeword_uri="")
    async with serve(app) as port:
        ws = await open_wake(port)
        msgs, exc = await closed(ws)
        assert msgs == [{"type": "status", "wakeword": "disabled"}]
        assert exc.rcvd is not None and exc.rcvd.code == 1000 and exc.rcvd.reason == "disabled"


async def test_missing_or_wrong_token_and_foreign_origin_are_403_before_the_handshake(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy) as env:
        for kwargs in ({"token": None}, {"token": "wrong-token"}, {"origin": "http://evil.example"}):
            with pytest.raises(InvalidStatus) as info:
                await open_wake(env.port, **kwargs)
            assert info.value.response.status_code == 403, kwargs
        # positive control: the hub's own origin is accepted
        ws = await open_wake(env.port, origin=f"http://127.0.0.1:{env.port}")
        await send_json(ws, {"type": "hello"})
        await recv_until(ws, is_status("ok"))
        await ws.close()


async def test_hello_gives_status_ok_and_detect_carries_the_configured_names(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy, wakeword_names=" hey_jarvis, alexa ,") as env:
        ws = await open_stream(env.port, room="living_room", terminal="kitchen-tablet")
        await wy.wait_conns(1)
        conn = wy.conns[0]
        await until(lambda: conn.of("audio-start"), "audio-start on the Wyoming connection")
        assert conn.detect_names() == [["hey_jarvis", "alexa"]]
        assert conn.of("audio-start")[0].data == {"rate": 16000, "width": 2, "channels": 1}
        await ws.close()


async def test_audio_is_forwarded_as_audio_chunks_16k_mono_pcm16(fake_ha, tmp_path, wy):
    pcm = bytes(range(256)) * 16  # 4096 bytes
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        conn = wy.conns[0]
        await send_audio(ws, pcm[:1000])
        await send_audio(ws, pcm[1000:])
        await until(lambda: len(conn.audio_bytes()) == len(pcm), "all audio forwarded")
        assert conn.audio_bytes() == pcm
        for chunk in conn.audio_chunks():
            assert chunk.data["rate"] == 16000 and chunk.data["width"] == 2 and chunk.data["channels"] == 1
        await ws.close()


# ============================================================================ detection and cooldown
async def test_detection_goes_to_the_stream_it_came_from_only(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy) as env:
        a = await open_stream(env.port, terminal="a")
        await wy.wait_conns(1)
        b = await open_stream(env.port, terminal="b")
        await wy.wait_conns(2)
        await wy.send_detection("hey_jarvis", index=0)
        assert await recv_until(a, is_wake) == {"type": "wake", "name": "hey_jarvis"}
        await assert_no_message(b)
        await a.close()
        await b.close()


async def test_second_detection_inside_cooldown_is_dropped_then_the_next_one_passes(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy, wakeword_cooldown_s=0.6) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        await wy.send_detection("hey_jarvis")
        assert await recv_until(ws, is_wake) == {"type": "wake", "name": "hey_jarvis"}
        await wy.send_detection("hey_jarvis")  # inside the cooldown
        await assert_no_message(ws, 0.3)
        await asyncio.sleep(0.5)  # now past the 0.6 s cooldown
        await wy.send_detection("hey_jarvis")
        assert await recv_until(ws, is_wake) == {"type": "wake", "name": "hey_jarvis"}
        await ws.close()


async def test_detection_name_not_in_wakeword_names_is_ignored(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy, wakeword_names="hey_jarvis") as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        await wy.send_detection("alexa")
        await assert_no_message(ws, 0.3)
        await wy.send_detection("hey_jarvis")  # the ignored name did not start a cooldown
        assert await recv_until(ws, is_wake) == {"type": "wake", "name": "hey_jarvis"}
        await ws.close()


# ============================================================================ pause / resume, audio limits
async def test_pause_closes_the_wyoming_connection_and_resume_opens_a_fresh_one(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        first = wy.conns[0]
        await send_audio(ws, PCM_FRAME)
        await until(lambda: len(first.audio_bytes()) == len(PCM_FRAME), "first frame forwarded")
        await send_json(ws, {"type": "pause"})
        await until(lambda: first.closed.is_set(), "pause closes the first Wyoming connection")
        await send_audio(ws, PCM_FRAME)  # dropped while paused
        await asyncio.sleep(0.2)
        assert len(wy.conns) == 1 and len(first.audio_bytes()) == len(PCM_FRAME), "paused audio was forwarded"
        await send_json(ws, {"type": "resume"})
        await wy.wait_conns(2)
        second = wy.conns[1]
        await until(lambda: len(second.of("audio-start")) == 1, "audio-start on the fresh connection")
        assert [e.type for e in second.events][:2] == ["detect", "audio-start"]
        assert second.detect_names() == [["hey_jarvis"]]
        await send_audio(ws, PCM_FRAME)
        await until(lambda: len(second.audio_bytes()) == len(PCM_FRAME), "audio after resume forwarded")
        assert len(first.audio_bytes()) == len(PCM_FRAME)
        await ws.close()


async def test_a_detection_from_the_connection_before_a_pause_is_discarded(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        stream = next(iter(svc_of(env).wakeword.streams))
        old_gen = stream.gen
        await send_json(ws, {"type": "pause"})
        await until(lambda: wy.conns[0].closed.is_set(), "pause closes the first Wyoming connection")
        await send_json(ws, {"type": "resume"})
        await wy.wait_conns(2)
        await until(lambda: stream.connected, "fresh connection up")
        # a detection that belonged to the first connection, delivered after the resume: must not reach the client
        await stream._on_detection("hey_jarvis", old_gen)
        await assert_no_message(ws, 0.3)
        await wy.send_detection("hey_jarvis", index=1)  # the current connection still delivers
        assert await recv_until(ws, is_wake) == {"type": "wake", "name": "hey_jarvis"}
        await ws.close()


async def test_audio_beyond_1_5x_real_time_is_dropped(fake_ha, tmp_path, wy):
    frame = b"\x01\x00" * 8000  # 16000 bytes = 0.5 s of audio
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        conn = wy.conns[0]
        started = asyncio.get_running_loop().time()
        for _ in range(20):  # 320000 bytes at once: far above 48000 bytes per second
            await send_audio(ws, frame)
        await asyncio.sleep(0.5)
        elapsed = asyncio.get_running_loop().time() - started
        forwarded = len(conn.audio_bytes())
        budget = wk.AUDIO_BURST_BYTES + wk.AUDIO_BYTES_PER_S * elapsed + len(frame)
        assert 5 * len(frame) <= forwarded <= budget, (forwarded, budget)
        await ws.close()


async def test_frame_over_64_kb_is_dropped_and_the_stream_goes_on(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        conn = wy.conns[0]
        await send_audio(ws, b"\x01\x00" * 35000)  # 70000 bytes
        await send_audio(ws, PCM_FRAME)
        await until(lambda: len(conn.audio_bytes()) == len(PCM_FRAME), "only the small frame forwarded")
        await ws.close()


async def test_text_frame_over_4_kb_gets_invalid_message_and_the_stream_goes_on(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        await asyncio.wait_for(ws.send("x" * 5000), TIMEOUT)
        assert (await recv_until(ws, lambda m: m.get("type") == "error"))["code"] == "invalid_message"
        await wy.send_detection("hey_jarvis")
        assert await recv_until(ws, is_wake) == {"type": "wake", "name": "hey_jarvis"}
        await ws.close()


# ============================================================================ timeouts
async def test_no_hello_within_the_hello_timeout_ends_the_stream(fake_ha, tmp_path, wy, monkeypatch):
    monkeypatch.setattr(wk, "HELLO_TIMEOUT_S", 0.3)
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_wake(env.port)
        msgs, exc = await closed(ws)
        assert msgs == []
        assert exc.rcvd is not None and exc.rcvd.reason == "idle"
        assert wy.conns == [], "no Wyoming connection before hello"


async def test_idle_unpaused_stream_gets_error_idle_and_is_closed(fake_ha, tmp_path, wy, monkeypatch):
    monkeypatch.setattr(wk, "IDLE_TIMEOUT_S", 0.5)  # watchdog every min(1, 0.5 / 4) = 0.125 s
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        msgs, exc = await closed(ws, timeout=3)
        assert msgs and msgs[-1]["type"] == "error" and msgs[-1]["code"] == "idle", msgs
        assert exc.rcvd is not None and exc.rcvd.reason == "idle"


async def test_paused_stream_is_not_idle_closed(fake_ha, tmp_path, wy, monkeypatch):
    monkeypatch.setattr(wk, "IDLE_TIMEOUT_S", 0.5)
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await send_json(ws, {"type": "pause"})
        await asyncio.sleep(1.5)  # several watchdog rounds with IDLE_TIMEOUT_S 0.5
        await assert_no_message(ws, 0.2)
        await ws.close()


# ============================================================================ Wyoming server down / broken
async def test_wyoming_dropped_mid_stream_reports_unavailable_then_ok_after_reconnect(fake_ha, tmp_path, wy, monkeypatch):
    monkeypatch.setattr(wk, "BACKOFF_START_S", 0.05)
    monkeypatch.setattr(wk, "BACKOFF_MAX_S", 0.2)
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.down()
        assert await recv_until(ws, is_status("unavailable")) == {"type": "status", "wakeword": "unavailable"}
        await wy.start()
        assert await recv_until(ws, is_status("ok")) == {"type": "status", "wakeword": "ok"}
        await wy.wait_conns(2)
        await wy.send_detection("hey_jarvis", index=-1)
        assert await recv_until(ws, is_wake) == {"type": "wake", "name": "hey_jarvis"}
        await ws.close()


async def test_wyoming_down_at_start_reports_unavailable_then_ok_when_it_comes_up(fake_ha, tmp_path, wy, monkeypatch):
    monkeypatch.setattr(wk, "BACKOFF_START_S", 0.05)
    monkeypatch.setattr(wk, "BACKOFF_MAX_S", 0.2)
    await wy.down()
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_wake(env.port)
        await send_json(ws, {"type": "hello"})
        assert await recv_until(ws, is_status("unavailable")) == {"type": "status", "wakeword": "unavailable"}
        await wy.start()
        await recv_until(ws, is_status("ok"))
        await ws.close()


@pytest.mark.parametrize("raw", [
    b"not json\n",
    b"[1, 2]\n",
    b'{"type": "detection", "data_length": 2000000}\n',
    b"x" * 70000 + b"\n",
], ids=["garbage", "non-object", "oversized-data", "oversized-line"])
async def test_garbage_or_oversized_header_reconnects_and_keeps_the_client(fake_ha, tmp_path, wy, monkeypatch, raw):
    monkeypatch.setattr(wk, "BACKOFF_START_S", 0.05)
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        await wy.send_raw(raw, index=0)
        assert await recv_until(ws, is_status("unavailable")) == {"type": "status", "wakeword": "unavailable"}
        assert await recv_until(ws, is_status("ok")) == {"type": "status", "wakeword": "ok"}
        await wy.wait_conns(2)
        assert ws.state.name == "OPEN"
        await ws.close()


# ============================================================================ limits and slots
async def test_more_than_max_streams_is_refused_with_too_many_streams_and_1013(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy, wakeword_max_streams=2) as env:
        a = await open_stream(env.port)
        b = await open_stream(env.port)
        c = await open_wake(env.port)
        msgs, exc = await closed(c)
        assert msgs[0]["type"] == "error" and msgs[0]["code"] == "too_many_streams", msgs
        assert exc.rcvd is not None and exc.rcvd.code == 1013 and exc.rcvd.reason == "too_many_streams"
        assert len(wy.conns) == 2, "the refused stream never reached the Wyoming server"
        await a.close()
        await b.close()


async def test_slots_are_released_after_the_client_disconnects(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy, wakeword_max_streams=1) as env:
        a = await open_stream(env.port)
        await wy.wait_conns(1)
        await a.close()
        await until(lambda: not svc_of(env).wakeword.streams, "stream slot released")
        await until(lambda: wy.conns[0].closed.is_set(), "Wyoming connection of the first stream closed")
        b = await open_stream(env.port)  # would be too_many_streams if the slot leaked
        await b.close()


async def test_wakes_count_against_the_hub_wide_wake_limit_and_are_suppressed_when_exceeded(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy, wakeword_cooldown_s=0) as env:
        live = svc_of(env).live
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        await wy.send_detection("hey_jarvis")
        assert await recv_until(ws, is_wake) == {"type": "wake", "name": "hey_jarvis"}
        # 59 more wakes from three other credentials fill the hub-wide window (60 per 60 s); 20 per credential at most
        for cred, n in (("f1", 20), ("f2", 20), ("f3", 19)):
            for _ in range(n):
                live.count_wake(cred)
        await wy.send_detection("hey_jarvis")  # the 61st in the window: suppressed
        await assert_no_message(ws, 0.4)
        await ws.close()


async def test_a_credential_over_its_own_limit_does_not_use_up_the_hub_wide_budget(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy, wakeword_cooldown_s=0,
                        api_tokens=f"phone:{PHONE_TOKEN},other:{OTHER_TOKEN}") as env:
        live = svc_of(env).live
        noisy = await open_stream(env.port)  # credential static:phone
        await wy.wait_conns(1)
        for _ in range(20):  # its own limit: 20 per 60 s
            await wy.send_detection("hey_jarvis", index=0)
            assert await recv_until(noisy, is_wake) == {"type": "wake", "name": "hey_jarvis"}
        await wy.send_detection("hey_jarvis", index=0)  # the 21st: refused by its credential, charges nothing
        await assert_no_message(noisy, 0.3)
        # the hub-wide window holds exactly the 20 wakes above, so 40 more from two other credentials fit
        for cred in ("f1", "f2"):
            for _ in range(20):
                live.count_wake(cred)
        with pytest.raises(AssistantError):
            live.count_wake("f3")  # the 61st in the window
        quiet = await open_stream(env.port, token=OTHER_TOKEN)  # another credential is refused by the full window
        await wy.wait_conns(2)
        await wy.send_detection("hey_jarvis", index=1)
        await assert_no_message(quiet, 0.3)
        await noisy.close()
        await quiet.close()


async def test_audio_bytes_never_appear_in_the_logs(fake_ha, tmp_path, wy, caplog):
    caplog.set_level(logging.DEBUG)
    marker = b"\xde\xad\xbe\xef" + b"AUDIO-MARKER-7f3a" * 200
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        await send_audio(ws, marker)
        await until(lambda: len(wy.conns[0].audio_bytes()) == len(marker), "marker audio forwarded")
        await wy.send_detection("hey_jarvis")
        await recv_until(ws, is_wake)
        await ws.close()
    text = caplog.text
    assert "AUDIO-MARKER" not in text
    assert base64.b64encode(marker[:64]).decode() not in text
    assert marker[:32].hex() not in text


# ============================================================================ slot before accept, framing, backoff, timers
async def test_the_slot_is_reserved_before_the_upgrade_so_the_extra_socket_is_refused_at_once(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy, wakeword_max_streams=1) as env:
        waiting = await open_wake(env.port)  # accepted, no hello yet: holds the only slot
        extra = await open_wake(env.port)
        msgs, exc = await closed(extra)
        assert msgs and msgs[0]["type"] == "error" and msgs[0]["code"] == "too_many_streams", msgs
        assert exc.rcvd is not None and exc.rcvd.code == 1013
        assert wy.conns == [], "no Wyoming connection before hello"
        await waiting.close()


async def test_non_object_header_reconnects_and_leaves_no_unretrieved_task_warning(fake_ha, tmp_path, wy, monkeypatch, caplog):
    monkeypatch.setattr(wk, "BACKOFF_START_S", 0.05)
    caplog.set_level(logging.DEBUG)
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        await wy.send_raw(b"[1, 2]\n", index=0)
        assert await recv_until(ws, is_status("unavailable")) == {"type": "status", "wakeword": "unavailable"}
        assert await recv_until(ws, is_status("ok")) == {"type": "status", "wakeword": "ok"}
        await wy.wait_conns(2)
        gc.collect()
        await asyncio.sleep(0.05)
        assert "never retrieved" not in caplog.text
        assert "AttributeError" not in caplog.text
        await ws.close()


async def test_a_partial_frame_stalled_past_frame_timeout_reconnects(fake_ha, tmp_path, wy, monkeypatch):
    monkeypatch.setattr(wk, "FRAME_TIMEOUT_S", 0.3)
    monkeypatch.setattr(wk, "BACKOFF_START_S", 0.05)
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        await wy.send_raw(b'{"type": "detection", "data_length": 100}\n' + b"x" * 10, index=0)  # the body never completes
        assert await recv_until(ws, is_status("unavailable")) == {"type": "status", "wakeword": "unavailable"}
        assert await recv_until(ws, is_status("ok")) == {"type": "status", "wakeword": "ok"}
        await wy.wait_conns(2)
        await ws.close()


async def test_reconnect_gaps_grow_while_the_server_accepts_and_closes(fake_ha, tmp_path, wy, monkeypatch):
    monkeypatch.setattr(wk, "BACKOFF_START_S", 0.05)
    monkeypatch.setattr(wk, "BACKOFF_MAX_S", 0.4)
    wy.plan = ["close"] * 4  # accept, then drop at once, four times; then it stays up
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(5)
        at = [c.accepted_at for c in wy.conns[:5]]
        gaps = [b - a for a, b in zip(at, at[1:])]  # each gap is the backoff in force, about 0.05 / 0.1 / 0.2 / 0.4 s
        assert gaps[1] - gaps[0] > 0.025, gaps
        assert gaps[2] - gaps[1] > 0.05, gaps
        assert gaps[3] - gaps[2] > 0.1, gaps
        assert gaps[3] < 0.4 + 0.25, gaps  # capped at BACKOFF_MAX_S
        await ws.close()


async def test_backoff_resets_only_after_a_connection_lived_for_healthy_s(fake_ha, tmp_path, wy, monkeypatch):
    monkeypatch.setattr(wk, "BACKOFF_START_S", 0.05)
    monkeypatch.setattr(wk, "BACKOFF_MAX_S", 0.4)
    monkeypatch.setattr(wk, "HEALTHY_S", 0.2)
    # three quick drops (backoff grows to 0.4), one connection that lives 0.3 s (healthy: reset), one quick drop
    wy.plan = ["close", "close", "close", "hold:0.3", "close"]
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(6)
        at = [c.accepted_at for c in wy.conns[:6]]
        gap_after_drop = at[5] - at[4]  # backoff after the quick drop that follows the healthy connection: 0.1 s
        assert 0.05 < gap_after_drop < 0.25, gap_after_drop  # without the reset it would be 0.4 s
        await ws.close()


async def test_hello_deadline_is_absolute_even_when_messages_keep_arriving(fake_ha, tmp_path, wy, monkeypatch):
    monkeypatch.setattr(wk, "HELLO_TIMEOUT_S", 0.6)
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_wake(env.port)

        async def chatter() -> None:
            with contextlib.suppress(Exception):
                while True:
                    await ws.send(json.dumps({"type": "ping"}))  # not a hello: each one is answered with an error
                    await asyncio.sleep(0.1)

        pump = asyncio.create_task(chatter())
        try:
            t0 = asyncio.get_running_loop().time()
            msgs, exc = await closed(ws, timeout=5)
            elapsed = asyncio.get_running_loop().time() - t0
        finally:
            pump.cancel()
            await asyncio.gather(pump, return_exceptions=True)
        assert exc.rcvd is not None and exc.rcvd.reason == "idle"
        assert elapsed < 1.5, elapsed
        assert len(msgs) >= 3 and all(m.get("code") == "expected_hello" for m in msgs), msgs
        assert wy.conns == []


async def test_odd_length_or_tiny_frames_do_not_refresh_the_idle_timer(fake_ha, tmp_path, wy, monkeypatch):
    monkeypatch.setattr(wk, "IDLE_TIMEOUT_S", 0.6)
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)

        async def noise() -> None:
            with contextlib.suppress(Exception):
                while True:
                    await ws.send(b"\x01" * 1001)  # odd length
                    await ws.send(b"\x01" * 100)  # under 10 ms
                    await asyncio.sleep(0.1)

        pump = asyncio.create_task(noise())
        try:
            msgs, exc = await closed(ws, timeout=5)
        finally:
            pump.cancel()
            await asyncio.gather(pump, return_exceptions=True)
        assert msgs and msgs[-1]["code"] == "idle", msgs
        assert exc.rcvd is not None and exc.rcvd.reason == "idle"


async def test_valid_frames_keep_the_stream_alive_past_the_idle_time(fake_ha, tmp_path, wy, monkeypatch):
    monkeypatch.setattr(wk, "IDLE_TIMEOUT_S", 0.6)
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        for _ in range(15):  # 1.5 s of 10 ms frames every 100 ms: twice the idle time
            await send_audio(ws, SMALL_FRAME)
            await asyncio.sleep(0.1)
        await assert_no_message(ws, 0.1)  # no idle error, no close
        await ws.close()


async def test_small_frames_are_coalesced_into_chunks_of_at_least_20_ms(fake_ha, tmp_path, wy):
    async with wake_env(fake_ha, tmp_path, wy) as env:
        ws = await open_stream(env.port)
        await wy.wait_conns(1)
        conn = wy.conns[0]
        for _ in range(200):  # 200 frames of 10 ms: 2 s of audio, 64000 bytes, inside the burst budget
            await send_audio(ws, SMALL_FRAME)
        await until(lambda: len(conn.audio_bytes()) == 200 * len(SMALL_FRAME), "all audio forwarded")
        chunks = conn.audio_chunks()
        assert len(chunks) <= 100, len(chunks)  # at most 50 events per second of audio
        assert all(len(c.payload) >= 640 for c in chunks)
        stamps = [c.data["timestamp"] for c in chunks]
        assert stamps[0] == 0
        assert all(b - a >= 20 for a, b in zip(stamps, stamps[1:])), stamps[:10]
        await ws.close()
