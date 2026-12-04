"""Thin async client for Google's Gemini REST API (httpx only).

The API key travels in the ``x-goog-api-key`` header, never in the URL, and is never logged.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import re
import wave
from collections.abc import Awaitable, Callable
from typing import Any

import httpx

from app.assistant.errors import AssistantError

MAX_TOOL_ROUNDS = 6
Executor = Callable[[str, dict[str, Any]], Awaitable[dict[str, Any]]]


class GeminiError(AssistantError):
    pass


def pcm_to_wav(pcm: bytes, rate: int = 24000) -> bytes:
    """Wrap raw L16 mono PCM (little endian) in a WAV container."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return buf.getvalue()


def _http_error(status: int, message: str) -> GeminiError:
    if status == 429:
        return GeminiError("assistant_rate_limited", f"Gemini rate limit: {message}", 429)
    if status in (401, 403):
        return GeminiError("assistant_auth", f"Gemini rejected the API key or access: {message}", 502)
    if status == 404:
        return GeminiError("assistant_model", f"Gemini model not found: {message}", 502)
    if status == 400:
        return GeminiError("assistant_bad_request", f"Gemini rejected the request: {message}", 502)
    return GeminiError("assistant_upstream", f"Gemini error {status}: {message}", 502)


class GeminiClient:
    def __init__(
        self,
        api_key: str,
        base_url: str,
        model: str,
        tts_model: str,
        voice: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = 60.0,
        retry_delay: float = 1.0,
        reserve: Callable[[], Awaitable[None]] | None = None,
    ) -> None:
        self.model, self.tts_model, self.voice = model, tts_model, voice
        self.retry_delay = retry_delay
        self.reserve = reserve  # awaited before EVERY outbound HTTP attempt (raises when the quota is spent)
        self._http = httpx.AsyncClient(
            base_url=base_url.rstrip("/"), headers={"x-goog-api-key": api_key},
            timeout=timeout, transport=transport,
        )

    async def aclose(self) -> None:
        await self._http.aclose()

    async def _post(self, model: str, body: dict[str, Any]) -> dict[str, Any]:
        url = f"/v1beta/models/{model}:generateContent"
        for attempt in (1, 2):
            if self.reserve is not None:
                await self.reserve()
            try:
                resp = await self._http.post(url, json=body)
            except httpx.TimeoutException as exc:
                raise GeminiError("assistant_timeout", "Gemini did not answer in time", 504) from exc
            except httpx.HTTPError as exc:
                raise GeminiError("assistant_unreachable", f"cannot reach Gemini ({exc.__class__.__name__})", 502) from exc
            if (resp.status_code == 429 or resp.status_code >= 500) and attempt == 1:
                await asyncio.sleep(self.retry_delay)
                continue
            break
        if resp.status_code != 200:
            try:
                message = str(resp.json()["error"]["message"])[:300]
            except (ValueError, KeyError, TypeError):
                message = "no details"
            raise _http_error(resp.status_code, message)
        try:
            return resp.json()
        except ValueError as exc:
            raise GeminiError("assistant_bad_response", "Gemini returned invalid JSON", 502) from exc

    @staticmethod
    def _parts(data: dict[str, Any]) -> list[dict[str, Any]]:
        block = (data.get("promptFeedback") or {}).get("blockReason")
        if block:
            raise GeminiError("assistant_blocked", f"request blocked by Gemini ({block})", 422)
        cands = data.get("candidates") or []
        if not cands:
            raise GeminiError("assistant_empty", "Gemini returned no answer", 502)
        return list((cands[0].get("content") or {}).get("parts") or [])

    @staticmethod
    def _finish_reason(data: dict[str, Any]) -> str | None:
        cands = data.get("candidates") or []
        return cands[0].get("finishReason") if cands else None

    @staticmethod
    def _text(parts: list[dict[str, Any]]) -> str:
        return "".join(p["text"] for p in parts if isinstance(p.get("text"), str) and not p.get("thought")).strip()

    async def chat(
        self,
        *,
        system: str,
        contents: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        executor: Executor | None = None,
        max_rounds: int = MAX_TOOL_ROUNDS,
        checkpoint: Callable[[], Awaitable[None]] | None = None,
    ) -> str:
        """Run the function-call loop (at most ``max_rounds`` tool rounds) and return the final text.
        ``contents`` is extended in place with the model and function turns. ``checkpoint`` is awaited after every
        executed tool round, before the next provider call (so executed actions are recorded even if that call fails).
        Function calls are dispatched only when the candidate finished normally."""
        for round_no in range(max_rounds + 1):
            body: dict[str, Any] = {"systemInstruction": {"parts": [{"text": system}]}, "contents": contents}
            if tools:
                body["tools"] = [{"functionDeclarations": tools}]
                if round_no == max_rounds:  # budget spent: force a plain answer
                    body["toolConfig"] = {"functionCallingConfig": {"mode": "NONE"}}
            data = await self._post(self.model, body)
            parts = self._parts(data)
            calls = [p["functionCall"] for p in parts if isinstance(p.get("functionCall"), dict)]
            if calls and self._finish_reason(data) not in (None, "STOP"):
                raise GeminiError("assistant_blocked", f"Gemini stopped abnormally ({self._finish_reason(data)}); nothing was run", 422)
            if not calls or executor is None or round_no == max_rounds:
                return self._text(parts)
            contents.append({"role": "model", "parts": parts})  # verbatim: keeps thought signatures
            replies = []
            for call in calls:  # parallel calls: one response per call, same order
                name = str(call.get("name", ""))
                args = call.get("args") if isinstance(call.get("args"), dict) else {}
                fr: dict[str, Any] = {"name": name, "response": await executor(name, args)}
                if call.get("id") is not None:
                    fr["id"] = call["id"]
                replies.append({"functionResponse": fr})
            contents.append({"role": "user", "parts": replies})
            if checkpoint is not None:
                await checkpoint()
        return ""  # pragma: no cover

    async def generate_json(self, *, system: str, text: str, schema: dict[str, Any]) -> Any:
        body = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": text}]}],
            "generationConfig": {"responseMimeType": "application/json", "responseSchema": schema},
        }
        raw = self._text(self._parts(await self._post(self.model, body)))
        try:
            return json.loads(raw)
        except ValueError as exc:
            raise GeminiError("assistant_bad_response", "Gemini returned invalid JSON", 502) from exc

    async def tts(self, text: str) -> bytes:
        """Synthesize ``text``; returns a WAV file (Gemini returns raw L16 24 kHz mono PCM)."""
        body = {
            "contents": [{"parts": [{"text": text}]}],
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": self.voice}}},
            },
        }
        for part in self._parts(await self._post(self.tts_model, body)):
            inline = part.get("inlineData")
            if isinstance(inline, dict) and inline.get("data"):
                try:
                    pcm = base64.b64decode(inline["data"], validate=True)
                except ValueError as exc:
                    raise GeminiError("assistant_bad_response", "Gemini returned invalid audio", 502) from exc
                if pcm[:4] == b"RIFF":
                    return pcm
                m = re.search(r"rate=(\d+)", str(inline.get("mimeType", "")))
                return pcm_to_wav(pcm, int(m.group(1)) if m else 24000)
        raise GeminiError("assistant_empty", "Gemini returned no audio", 502)
