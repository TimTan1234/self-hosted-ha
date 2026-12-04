"""Assistant voice input (POST /api/assistant/voice) and speech output (POST /speak, signed GET /audio/{id}, speakers,
audio file cleanup). Gemini is scripted (``assistant_support.Gemini``), HA is FakeHA. Every await has a timeout."""

from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import time
import wave
from pathlib import Path

import pytest

from app.assistant import service as service_mod
from assistant_support import (
    AUTH, HUB_PUBLIC, PHONE_TOKEN, TIMEOUT, TV, DECOR, anon_client, boot, chat, fc, get, post, service_calls, txt,
    wav_part,
)
from fake_ha import FakeHA

MAX_AUDIO = 5 * 1024 * 1024
VOICE = "/api/assistant/voice"


async def voice(env, body: bytes | object, ctype: str | None, query: str = "") -> object:
    headers = {"Content-Type": ctype} if ctype is not None else {}
    return await asyncio.wait_for(env.http.post(f"{VOICE}{query}", content=body, headers=headers), TIMEOUT)


def inline_audio(env, index: int = -1) -> dict:
    return env.gemini.requests[index]["body"]["contents"][-1]["parts"][0]["inlineData"]


def wav_info(data: bytes) -> tuple[int, int, int, int]:
    """(channels, sample width, frame rate, frames) of a WAV file; asserts the RIFF/WAVE framing."""
    assert data[:4] == b"RIFF" and data[8:12] == b"WAVE", data[:12]
    assert int.from_bytes(data[4:8], "little") == len(data) - 8, "RIFF size must match the file"
    with wave.open(io.BytesIO(data)) as w:
        return w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()


# ============================================================================ voice input
@pytest.mark.parametrize("ctype, mime", [
    ("audio/webm", "audio/webm"),
    ("audio/webm;codecs=opus", "audio/webm"),
    ("audio/ogg", "audio/ogg"),
    ("audio/wav", "audio/wav"),
    ("audio/x-wav", "audio/wav"),
    ("audio/wave", "audio/wav"),
    ("audio/mp4", "audio/mp4"),
])
async def test_supported_audio_types_are_sent_inline(fake_ha: FakeHA, tmp_path: Path, ctype: str, mime: str):
    audio = b"\x1aE\xdf\xa3" + bytes(range(64))
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("report_transcript", text="你好"), txt("好的"))
        r = await voice(env, audio, ctype)
        assert r.status_code == 200, r.text
        part = inline_audio(env, 0)
        assert part["mimeType"] == mime
        assert base64.b64decode(part["data"]) == audio


@pytest.mark.parametrize("ctype", ["text/plain", "image/png", "audio/mpeg", "application/octet-stream", None])
async def test_unsupported_or_missing_content_type_is_415(fake_ha: FakeHA, tmp_path: Path, ctype):
    async with boot(fake_ha, tmp_path) as env:
        r = await voice(env, b"abc", ctype)
        assert r.status_code == 415 and r.json()["code"] == "assistant_bad_audio", r.text
        assert env.gemini.requests == []


async def test_declared_oversize_audio_is_413_before_reading(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        r = await voice(env, b"x" * (MAX_AUDIO + 1), "audio/webm")
        assert r.status_code == 413 and r.json()["code"] == "assistant_audio_too_large", r.text
        assert env.gemini.requests == []


async def test_streamed_oversize_audio_without_length_is_413(fake_ha: FakeHA, tmp_path: Path):
    async def chunks():
        for _ in range(MAX_AUDIO // (256 * 1024) + 1):
            yield b"x" * (256 * 1024)  # 5 MB + 256 KB, no Content-Length

    async with boot(fake_ha, tmp_path) as env:
        r = await asyncio.wait_for(env.http.post(VOICE, content=chunks(), headers={"Content-Type": "audio/wav"}), TIMEOUT)
        assert r.status_code == 413 and r.json()["code"] == "assistant_audio_too_large", r.text
        assert env.gemini.requests == []


async def test_exactly_five_megabytes_is_accepted(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("收到"))
        r = await voice(env, b"\x00" * MAX_AUDIO, "audio/wav")
        assert r.status_code == 200, r.text[:200]


async def test_empty_audio_is_422(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        r = await voice(env, b"", "audio/wav")
        assert r.status_code == 422 and r.json()["code"] == "assistant_bad_audio", r.text
        assert env.gemini.requests == []


async def test_transcript_from_report_transcript_is_returned_and_stored(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("report_transcript", text="开床头灯"), txt("好的"))
        j = (await voice(env, b"abc", "audio/webm")).json()
        assert j["transcript"] == "开床头灯" and j["reply_text"] == "好的"
        req = env.gemini.requests[0]["body"]
        assert {d["name"] for d in req["tools"][0]["functionDeclarations"]} >= {"report_transcript", "control_device"}
        assert "report_transcript" in req["systemInstruction"]["parts"][0]["text"]
        turns = (await get(env, f"/api/assistant/conversations/{j['conversation_id']}")).json()["turns"]
        assert turns[0]["text"] == "开床头灯"
        assert "YWJj" not in json.dumps(turns), "audio must not be stored in the conversation"


async def test_null_transcript_when_model_skips_report_transcript(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("没听清"))
        j = (await voice(env, b"abc", "audio/webm")).json()
        assert j["transcript"] is None and j["reply_text"] == "没听清"
        turns = (await get(env, f"/api/assistant/conversations/{j['conversation_id']}")).json()["turns"]
        assert turns[0]["text"] == "(语音)"


async def test_voice_query_speak_and_target_work(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(fc("report_transcript", text="放点音乐"), txt("好"), wav_part(b"\x00\x00" * 100))
        j = (await voice(env, b"abc", "audio/webm", f"?speak=true&target={TV}")).json()
        assert j["played_on"] == TV and j["audio_url"].startswith("/api/assistant/audio/")
        assert [c["service"] for c in service_calls(fake_ha)] == ["play_media"]


# ============================================================================ speech output
async def test_speak_returns_wav_that_is_fetchable_with_signature_only(fake_ha: FakeHA, tmp_path: Path):
    pcm = b"\x01\x00" * 2400
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(wav_part(pcm))
        j = (await post(env, "/api/assistant/speak", json={"text": "你好"})).json()
        url = j["audio_url"]
        assert "exp=" in url and "sig=" in url and "played_on" not in j
        tts = env.gemini.requests[0]
        assert tts["path"] == f"/v1beta/models/{env.svc.settings.gemini_tts_model}:generateContent"
        gc = tts["body"]["generationConfig"]
        assert gc["responseModalities"] == ["AUDIO"]
        assert gc["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"] == "Kore"
        async with anon_client(env) as anon:
            r = await asyncio.wait_for(anon.get(url), TIMEOUT)
        assert r.status_code == 200 and r.headers["content-type"] == "audio/wav"
        assert wav_info(r.content) == (1, 2, 24000, 2400)
        assert r.headers["cache-control"] == "private, no-store"


async def test_raw_pcm_without_rate_gets_24khz_header_and_wav_passes_through(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(wav_part(b"\x00\x00" * 480, mime="audio/L16"))
        url = (await post(env, "/api/assistant/speak", json={"text": "a"})).json()["audio_url"]
        async with anon_client(env) as anon:
            assert wav_info((await asyncio.wait_for(anon.get(url), TIMEOUT)).content) == (1, 2, 24000, 480)
        wav = io.BytesIO()
        with wave.open(wav, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(16000)
            w.writeframes(b"\x00\x00" * 160)
        env.gemini.add(wav_part(wav.getvalue(), mime="audio/wav"))
        url = (await post(env, "/api/assistant/speak", json={"text": "b"})).json()["audio_url"]
        async with anon_client(env) as anon:
            assert wav_info((await asyncio.wait_for(anon.get(url), TIMEOUT)).content) == (1, 2, 16000, 160)


async def test_tampered_or_foreign_signature_is_401(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(wav_part(b"\x00\x00" * 10))
        url = (await post(env, "/api/assistant/speak", json={"text": "a"})).json()["audio_url"]
        path, query = url.split("?")
        sig = query.split("sig=")[1]
        bad_sig = ("0" if sig[0] != "0" else "1") + sig[1:]
        async with anon_client(env) as anon:
            assert (await asyncio.wait_for(anon.get(f"{path}?exp={query.split('&')[0][4:]}&sig={bad_sig}"), TIMEOUT)).status_code == 401
            assert (await asyncio.wait_for(anon.get(f"{path}?{query.split('&')[0]}"), TIMEOUT)).status_code == 401
            other = path[:-32] + "f" * 32
            assert (await asyncio.wait_for(anon.get(f"{other}?{query}"), TIMEOUT)).status_code == 401
            assert (await asyncio.wait_for(anon.get(f"{path}?exp=abc&sig={sig}"), TIMEOUT)).status_code == 401


async def test_expired_signed_url_is_401(fake_ha: FakeHA, tmp_path: Path, monkeypatch):
    async with boot(fake_ha, tmp_path) as env:
        monkeypatch.setattr(service_mod, "AUDIO_TTL_S", -60)
        env.gemini.add(wav_part(b"\x00\x00" * 10))
        url = (await post(env, "/api/assistant/speak", json={"text": "a"})).json()["audio_url"]
        async with anon_client(env) as anon:
            r = await asyncio.wait_for(anon.get(url), TIMEOUT)
        assert r.status_code == 401, r.text


async def test_token_query_parameter_is_not_accepted_for_audio(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(wav_part(b"\x00\x00" * 10))
        aid = (await post(env, "/api/assistant/speak", json={"text": "a"})).json()["audio_url"].split("/audio/")[1][:32]
        async with anon_client(env) as anon:
            r = await asyncio.wait_for(anon.get(f"/api/assistant/audio/{aid}?token={PHONE_TOKEN}"), TIMEOUT)
            assert r.status_code == 401, r.text
            r = await asyncio.wait_for(anon.get(f"/api/assistant/audio/{aid}", headers=AUTH), TIMEOUT)
            assert r.status_code == 200, "normal bearer auth still works for audio"


async def test_bad_audio_id_is_404_even_with_auth(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        assert (await get(env, "/api/assistant/audio/..%2Fhub.db")).status_code in (401, 404)
        assert (await get(env, "/api/assistant/audio/" + "z" * 32)).status_code == 404
        assert (await get(env, "/api/assistant/audio/" + "a" * 32)).status_code == 404


async def test_speak_on_speaker_plays_signed_url_under_public_url(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(wav_part(b"\x00\x00" * 10))
        j = (await post(env, "/api/assistant/speak", json={"text": "开饭了", "target": TV})).json()
        assert j["played_on"] == TV
        calls = service_calls(fake_ha)
        assert [(c["domain"], c["service"]) for c in calls] == [("media_player", "play_media")]
        data = calls[0]["service_data"]
        assert data["media_content_id"].startswith(HUB_PUBLIC + "/api/assistant/audio/")
        assert "sig=" in data["media_content_id"]
        assert "media_player.tv" in json.dumps(calls[0]["target"])
        acts = (await get(env, "/api/activity?limit=500")).json()
        assert any(a.get("alias") == TV and a.get("source") == "ai:phone" for a in acts)
        assert not any("sig=" in json.dumps(a) for a in acts), "signed url must not reach the activity log"


async def test_speak_with_target_needs_public_url_but_plain_speak_does_not(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path, hub_public_url="") as env:
        env.gemini.add(wav_part(b"\x00\x00" * 10))
        r = await post(env, "/api/assistant/speak", json={"text": "x", "target": TV})
        assert r.status_code == 400 and r.json()["code"] == "assistant_no_public_url", r.text
        assert service_calls(fake_ha) == []
        r = await post(env, "/api/assistant/speak", json={"text": "x"})
        assert r.status_code == 200 and "played_on" not in r.json()
        assert (await get(env, "/api/assistant/status")).json()["speaker_playback"] is False


@pytest.mark.parametrize("target", [DECOR, "bedroom.bed_light", "ghost.speaker"])
async def test_speak_target_must_be_a_media_player(fake_ha: FakeHA, tmp_path: Path, target: str):
    async with boot(fake_ha, tmp_path) as env:
        r = await post(env, "/api/assistant/speak", json={"text": "x", "target": target})
        assert r.status_code == 422 and r.json()["code"] == "assistant_bad_target", r.text
        assert env.gemini.requests == []


@pytest.mark.parametrize("text", ["", "   ", "字" * 1501])
async def test_speak_text_must_be_1_to_1500_chars(fake_ha: FakeHA, tmp_path: Path, text: str):
    async with boot(fake_ha, tmp_path) as env:
        r = await post(env, "/api/assistant/speak", json={"text": text})
        assert r.status_code == 422 and r.json()["code"] == "assistant_bad_text", r.text
        assert env.gemini.requests == []


async def test_chat_speak_failure_keeps_the_reply(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("回答保留"), 500, 500)  # chat answer, then TTS fails twice
        r = await chat(env, "讲个笑话", speak=True)
        j = r.json()
        assert r.status_code == 200 and j["reply_text"] == "回答保留", r.text
        assert j["audio_error"]["code"] == "assistant_upstream" and "audio_url" not in j
        turns = (await get(env, f"/api/assistant/conversations/{j['conversation_id']}")).json()["turns"]
        assert [t["text"] for t in turns] == ["讲个笑话", "回答保留"]


async def test_chat_speaker_failure_keeps_reply_and_audio(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        fake_ha.fail_call_service("speaker offline", code="unknown_error", times=1)
        env.gemini.add(txt("回答保留"), wav_part(b"\x00\x00" * 10))
        j = (await chat(env, "播报", target=TV)).json()
        assert j["reply_text"] == "回答保留" and "audio_url" in j
        assert j["audio_error"]["code"] == "assistant_speaker_failed", j
        assert "played_on" not in j


async def test_chat_with_speaker_reports_played_on(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        env.gemini.add(txt("好的"), wav_part(b"\x00\x00" * 10))
        j = (await chat(env, "播报", target=TV)).json()
        assert j["played_on"] == TV and j["audio_url"] and "audio_error" not in j
        assert [c["service"] for c in service_calls(fake_ha)] == ["play_media"]


# ============================================================================ audio file cleanup
async def test_cleanup_drops_files_older_than_one_hour_and_keeps_newest_200(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        d = env.svc.audio_dir
        now = time.time()
        for i in range(3):  # stale
            p = d / f"{i:032x}.wav"
            p.write_bytes(b"RIFF")
            os.utime(p, (now - 7200 - i, now - 7200 - i))
        for i in range(205):  # fresh; index 0 is the newest
            p = d / f"{100 + i:032x}.wav"
            p.write_bytes(b"RIFF")
            os.utime(p, (now - i, now - i))
        env.svc._cleanup_audio()
        left = sorted(p.name for p in d.glob("*.wav"))
        assert len(left) == 200
        assert all(f"{100 + i:032x}.wav" in left for i in range(200))
        assert not any(f"{100 + i:032x}.wav" in left for i in range(200, 205))


async def test_audio_path_only_accepts_32_lowercase_hex(fake_ha: FakeHA, tmp_path: Path):
    async with boot(fake_ha, tmp_path) as env:
        d = env.svc.audio_dir
        (d / f"{'a' * 32}.wav").write_bytes(b"RIFF")
        assert env.svc.audio_path("a" * 32) is not None
        assert env.svc.audio_path("A" * 32) is None
        assert env.svc.audio_path("a" * 31) is None
        assert env.svc.audio_path("../" + "a" * 29) is None
