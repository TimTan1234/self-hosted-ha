"""Shared helpers for the assistant tests: a scripted Gemini (httpx.MockTransport), a devices.yaml with one device per
policy class, and ``boot()`` which starts the app against FakeHA. Helpers never touch the network except FakeHA and
the in-process ASGI app. Every await is wrapped in ``asyncio.wait_for``."""

from __future__ import annotations

import asyncio
import base64
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from fake_ha import FakeHA
from support import make_settings
from test_scenes_crud import running
from app.main import create_app

TIMEOUT = 5.0
GEMINI_KEY = "AIzaSy-test-key-must-never-leak"
PHONE_TOKEN = "phone-test-token"  # user "phone"
OTHER_TOKEN = "other-test-token"  # user "other"
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}
OTHER_AUTH = {"Authorization": f"Bearer {OTHER_TOKEN}"}
TOKENS = f"phone:{PHONE_TOKEN},other:{OTHER_TOKEN}"
HUB_PUBLIC = "http://hub.lan:8007"

BED, FAN, DECOR, PURIFIER = "bedroom.bed_light", "living_room.fan", "hall.decor", "hall.purifier"
AC, WINDOW, TV, CHARGER = "living_room.ac", "kitchen.window", "living_room.tv", "garage.charger"
FAN_PLUG, FAN_WINDOW, FAN_AC = "hall.fan_plug", "kitchen.fan_window", "bedroom.fan_ac"

DEVICES_YAML = """\
rooms:
  - {id: living_room, name: Living room, order: 1}
  - {id: bedroom, name: Bedroom, order: 2}
  - {id: hall, name: Hall, order: 3}
  - {id: kitchen, name: Kitchen, order: 4}
  - {id: garage, name: Garage, order: 5}
devices:
  bedroom.bed_light: {entity: light.bed_light, name: Bed light, room: bedroom, type: light}
  living_room.fan: {entity: fan.living_room_fan, name: Living room fan, room: living_room, type: fan}
  hall.decor: {entity: switch.decorative_lights, name: Decorative lights, room: hall, type: switch}
  hall.purifier: {entity: switch.purifier, name: Purifier, room: hall, type: switch, display_as: purifier}
  living_room.ac: {entity: climate.hvac, name: AC, room: living_room, type: climate, options: {temp_range: [16, 30]}}
  kitchen.window: {entity: cover.kitchen_window, name: Window, room: kitchen, type: cover}
  living_room.tv: {entity: media_player.tv, name: TV, room: living_room, type: media_player}
  garage.charger: {entity: ev_charger.feyree, name: Charger, room: garage, type: ev_charger, source: feyree}
  outside.temperature: {entity: sensor.outside_temperature, name: Outside temperature, type: sensor}
  hall.fan_plug: {entity: switch.fan_plug, name: Fan plug, room: hall, type: switch, display_as: fan}
  kitchen.fan_window: {entity: cover.fan_window, name: Fan window, room: kitchen, type: cover, display_as: fan}
  bedroom.fan_ac: {entity: climate.bedroom_ac, name: Fan AC, room: bedroom, type: climate, display_as: fan, options: {temp_range: [16, 30]}}
"""


class Clock:
    """Stand-in for the ``time`` module: real time shifted by ``offset`` seconds."""

    def __init__(self, offset: float) -> None:
        self.offset = offset

    def time(self) -> float:
        import time as real

        return real.time() + self.offset


def shift_clock(monkeypatch, seconds: float) -> None:
    """Move the assistant's wall clock (pending TTL checks in SQL and in Python, conversation TTL) by ``seconds``."""
    from app.assistant import pending as pending_mod
    from app.assistant import store as store_mod

    for mod in (pending_mod, store_mod):
        monkeypatch.setattr(mod, "time", Clock(seconds))


# ============================================================================ scripted Gemini
@dataclass
class Hold:
    """Next Gemini request waits until ``release`` is set (``started`` is set when the request arrives), then answers
    with ``then`` (not taken from the queue, so other requests cannot steal the answer)."""

    then: Any
    started: asyncio.Event = field(default_factory=asyncio.Event)
    release: asyncio.Event = field(default_factory=asyncio.Event)


def fc_id(name: str, call_id: str, **args: Any) -> dict[str, Any]:
    """A function call with a Gemini call id (echoed back in functionResponse)."""
    return {"candidates": [{"content": {"role": "model", "parts": [{"functionCall": {"name": name, "args": args, "id": call_id}}]}}]}


def fc(_name: str, /, **args: Any) -> dict[str, Any]:
    """A model turn that calls one function."""
    return {"candidates": [{"content": {"role": "model", "parts": [{"functionCall": {"name": _name, "args": args}}]}}]}


def txt(text: str) -> dict[str, Any]:
    return {"candidates": [{"content": {"role": "model", "parts": [{"text": text}]}}]}


class Gemini:
    """Scripted responses, in order. Items: dict (HTTP 200 body), int (HTTP status with an error body), an exception
    instance (raised by the transport), an ``httpx.Response`` (returned as is), or a ``Hold``. Every request is recorded in ``requests``."""

    def __init__(self) -> None:
        self.queue: list[Any] = []
        self.requests: list[dict[str, Any]] = []

    def add(self, *items: Any) -> None:
        self.queue.extend(items)

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handle)

    async def handle(self, req: httpx.Request) -> httpx.Response:
        body = json.loads(req.content) if req.content else {}
        self.requests.append({"path": req.url.path, "url": str(req.url), "headers": dict(req.headers), "body": body,
                              "method": req.method})
        assert req.headers.get("x-goog-api-key") == GEMINI_KEY, "API key must travel in x-goog-api-key"
        if not self.queue:
            raise AssertionError(f"Gemini script exhausted at request {len(self.requests)}")
        item = self.queue.pop(0)
        if isinstance(item, Hold):
            item.started.set()
            await asyncio.wait_for(item.release.wait(), TIMEOUT)
            item = item.then
        if isinstance(item, BaseException):
            raise item
        if isinstance(item, httpx.Response):
            return item
        if isinstance(item, int):
            return httpx.Response(item, json={"error": {"code": item, "message": "scripted failure"}})
        return httpx.Response(200, json=item)

    def bodies(self) -> list[dict[str, Any]]:
        return [r["body"] for r in self.requests]

    def tool_results(self, index: int = -1) -> dict[str, dict[str, Any]]:
        """``{function name: response}`` the hub sent back with request ``index``."""
        parts = self.requests[index]["body"]["contents"][-1]["parts"]
        return {p["functionResponse"]["name"]: p["functionResponse"]["response"] for p in parts if "functionResponse" in p}

    def last_tool(self, index: int = -1) -> dict[str, Any]:
        out = self.tool_results(index)
        assert len(out) == 1, out
        return next(iter(out.values()))


# ============================================================================ app boot
@dataclass
class Env:
    app: Any
    http: httpx.AsyncClient
    gemini: Gemini
    fake: FakeHA
    root: Path

    @property
    def svc(self) -> Any:
        return self.app.state.services.assistant

    @property
    def db_path(self) -> Path:
        return self.root / "hub.db"


async def seed(fake: FakeHA) -> None:
    await fake.set_state("switch.purifier", "off", {"friendly_name": "Purifier"})
    await fake.set_state("media_player.tv", "idle", {"friendly_name": "TV"})


def write_devices(root: Path) -> Path:
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "devices.yaml").write_text(DEVICES_YAML, encoding="utf-8")
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    return cfg


def make_app(fake: FakeHA, root: Path, gemini: Gemini, *, key: str = GEMINI_KEY, **overrides: Any) -> Any:
    settings = make_settings(
        write_devices(root), fake.http_url, db_path=str(root / "hub.db"), gemini_api_key=key,
        api_tokens=TOKENS, hub_public_url=overrides.pop("hub_public_url", HUB_PUBLIC), **overrides,
    )
    app = create_app(settings, gemini_transport=gemini.transport)
    client = app.state.services.assistant.client
    if client is not None:
        client.retry_delay = 0.0  # the production delay (1 s) only slows tests
    return app


@asynccontextmanager
async def boot(fake: FakeHA, root: Path, gemini: Gemini | None = None, **overrides: Any) -> AsyncIterator[Env]:
    """App running with lifespan, HA synced, REST client as user ``phone``. Reuse ``root`` to restart on the same DB."""
    gemini = gemini or Gemini()
    await asyncio.wait_for(seed(fake), TIMEOUT)
    app = make_app(fake, root, gemini, **overrides)
    async with running(app) as http:
        yield Env(app=app, http=http, gemini=gemini, fake=fake, root=root)


@asynccontextmanager
async def anon_client(env: Env) -> AsyncIterator[httpx.AsyncClient]:
    """No Authorization header: for signed audio urls."""
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=env.app), base_url="http://test", timeout=TIMEOUT) as c:
        yield c


async def chat(env: Env, text: str, **body: Any) -> httpx.Response:
    return await asyncio.wait_for(env.http.post("/api/assistant/chat", json={"text": text, **body}), TIMEOUT)


async def get(env: Env, path: str, headers: dict[str, str] | None = None) -> httpx.Response:
    return await asyncio.wait_for(env.http.get(path, headers=headers), TIMEOUT)


async def post(env: Env, path: str, headers: dict[str, str] | None = None, **kw: Any) -> httpx.Response:
    return await asyncio.wait_for(env.http.post(path, headers=headers, **kw), TIMEOUT)


async def delete(env: Env, path: str, headers: dict[str, str] | None = None) -> httpx.Response:
    return await asyncio.wait_for(env.http.delete(path, headers=headers), TIMEOUT)


async def seed_user_actions(app: Any, n: int = 3) -> None:
    """Manual user actions in the activity log, which the suggestion statistics count (without them the refresh
    skips Gemini). Written straight to the DB: no HA call and no bus event."""
    for i in range(n):
        action = "turn_on" if i % 2 == 0 else "turn_off"
        await asyncio.wait_for(app.state.services.db.log_activity(
            source="user:phone", alias=BED, action=action, ok=True), TIMEOUT)


def service_calls(fake: FakeHA) -> list[dict[str, Any]]:
    return fake.received_messages("call_service")


def wav_part(pcm: bytes, mime: str = "audio/L16;codec=pcm;rate=24000") -> dict[str, Any]:
    return {"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": mime, "data": base64.b64encode(pcm).decode()}}]}}]}


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()
