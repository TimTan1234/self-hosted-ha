"""Scene auto-run (app/core/scene_auto.py; SceneService._sync_auto/_run_auto; engine replace_rule and hidden rules).
Validation 422s, state / above / below / for_minutes / cooldown / conditions / OR / loop safety, lifecycle, restart,
AUTOMATIONS_ENABLED=false, migration of an old ``scenes`` table, failing actions, WS ``scenes`` auto_status.
REST through httpx ASGITransport, WS through real uvicorn, time through ManualClock (moves only on ``advance``).
Every await has a timeout."""

from __future__ import annotations

import asyncio
import json
import socket
import sqlite3
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import uvicorn
from websockets.asyncio.client import connect

from app.automations.clock import ManualClock
from app.main import create_app
from fake_feyree import CHARGER_TOKEN, FakeCharger
from fake_ha import FakeHA
from support import PHONE_TOKEN, make_settings, wait_until

TIMEOUT = 5.0
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}
UTC = timezone.utc
START = datetime(2026, 12, 7, 10, 0, tzinfo=UTC)

KITCHEN, KITCHEN_ENT = "kitchen.lights", "light.kitchen_lights"  # seeded on
BED, BED_ENT = "bedroom.bed_light", "light.bed_light"  # seeded off
DECOR, DECOR_ENT = "hall.decor", "switch.decorative_lights"  # seeded on
MOTION, MOTION_ENT = "yard.motion", "binary_sensor.movement_backyard"  # seeded off
TEMP, TEMP_ENT = "outside.temperature", "sensor.outside_temperature"  # seeded 15.6
CHARGER = "garage.charger"

AUTO_YAML = """\
rooms:
  - id: kitchen
    name: Kitchen
    order: 1
devices:
  kitchen.lights:
    entity: light.kitchen_lights
    room: kitchen
    type: light
  bedroom.bed_light:
    entity: light.bed_light
    type: light
  hall.decor:
    entity: switch.decorative_lights
    type: switch
  yard.motion:
    entity: binary_sensor.movement_backyard
    type: binary_sensor
  outside.temperature:
    entity: sensor.outside_temperature
    type: sensor
  garage.charger:
    entity: ev_charger.feyree
    type: ev_charger
    source: feyree
"""

# scenes.yaml schema before the ``auto`` column existed (migration test)
OLD_SCHEMA = """\
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
INSERT INTO meta (key, value) VALUES ('scenes_seeded', '1');
CREATE TABLE scenes (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT, actions TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0
);
INSERT INTO scenes (id, name, icon, actions, position) VALUES (
    'old_scene', 'Old scene', NULL, '[{"device": "kitchen.lights", "action": "turn_off", "params": {}}]', 0
);
"""


def write_cfg(root: Path) -> Path:
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "devices.yaml").write_text(AUTO_YAML, encoding="utf-8")
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    return cfg


def act(device: str, action: str) -> dict[str, Any]:
    return {"device": device, "action": action, "params": {}}


def trig(device: str, to: Any = True, *, kind: str = "state", value: Any = None, attr: str | None = None,
         for_minutes: Any = 0) -> dict[str, Any]:
    t: dict[str, Any] = {"device": device, "kind": kind, "for_minutes": for_minutes}
    if kind == "state":
        t["to"] = to
    else:
        t["value"] = value
    if attr is not None:
        t["attr"] = attr
    return t


def auto(*triggers: dict[str, Any], conditions: dict[str, Any] | None = None, cooldown: Any = 0,
         enabled: bool = True) -> dict[str, Any]:
    body: dict[str, Any] = {"enabled": enabled, "triggers": list(triggers), "cooldown_minutes": cooldown}
    if conditions is not None:
        body["conditions"] = conditions
    return body


def scene(name: str = "Auto scene", *, auto_block: dict[str, Any] | None = None,
          actions: list[dict[str, Any]] | None = None, sid: str | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {"name": name, "icon": None, "actions": actions or [act(KITCHEN, "turn_off")]}
    if auto_block is not None:
        body["auto"] = auto_block
    if sid is not None:
        body["id"] = sid
    return body


@dataclass
class Env:
    http: httpx.AsyncClient
    fake: FakeHA
    clock: ManualClock
    store: Any
    engine: Any  # AutomationEngine | None


@asynccontextmanager
async def running(fake: FakeHA, cfg: Path, db: str, *, clock: ManualClock | None = None, automations: bool = True,
                  **settings: Any):
    """Lifespan entered by hand (ASGITransport skips it). The engine clock is the test's ManualClock."""
    app = create_app(make_settings(cfg, fake.http_url, db_path=db, automations_enabled=automations, **settings))
    clock = clock or ManualClock(START, tz="UTC")
    if app.state.services.automations is not None:
        app.state.services.automations.clock = clock  # test seam: set before the lifespan starts the engine
    async with app.router.lifespan_context(app):
        store = app.state.services.store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="HA sync")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT, headers=AUTH) as http:
            yield Env(http, fake, clock, store, app.state.services.automations)


@asynccontextmanager
async def serving(fake: FakeHA, cfg: Path, db: str, clock: ManualClock):
    """Real uvicorn on an ephemeral port (for WS). Yields the port once HA is synced."""
    app = create_app(make_settings(cfg, fake.http_url, db_path=db))
    app.state.services.automations.clock = clock
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    server = uvicorn.Server(uvicorn.Config(app, lifespan="on", log_level="warning", access_log=False))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        await wait_until(lambda: server.started, timeout=TIMEOUT, message="uvicorn start")
        store = app.state.services.store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="HA sync")
        yield sock.getsockname()[1]
    finally:
        server.should_exit = True
        await asyncio.wait_for(task, 10)
        sock.close()


async def recv_until(ws, predicate, timeout: float = TIMEOUT) -> list[dict]:
    seen: list[dict] = []

    async def loop() -> None:
        while True:
            msg = json.loads(await ws.recv())
            seen.append(msg)
            if predicate(msg):
                return

    await asyncio.wait_for(loop(), timeout)
    return seen


async def settle(env: Env) -> None:
    if env.engine is not None:
        await asyncio.wait_for(env.engine.wait_idle(), TIMEOUT)


async def set_raw(env: Env, entity: str, state: str, attrs: dict[str, Any] | None = None) -> None:
    """Physical change (origin None), then wait for the store and for every run it started."""
    await env.fake.set_state(entity, state, attrs)
    await wait_until(lambda: (st := env.store.get_raw(entity)) is not None and st.state == state,
                     timeout=TIMEOUT, message=f"{entity}={state}")
    await settle(env)


async def set_bright(env: Env, raw: int) -> None:
    await env.fake.set_state(BED_ENT, "on", {"brightness": raw})
    expected = round(raw * 100 / 255)
    await wait_until(lambda: env.store.device_state(BED)["brightness"] == expected, timeout=TIMEOUT,
                     message=f"brightness {expected}")
    await settle(env)


async def wait_runs(env: Env, sid: str, n: int) -> None:
    async def poll() -> None:
        while await run_count(env, sid) < n:
            await asyncio.sleep(0.01)

    await asyncio.wait_for(poll(), TIMEOUT)


async def advance(env: Env, seconds: float) -> None:
    env.clock.advance(seconds)
    await settle(env)


async def make(env: Env, body: dict[str, Any]) -> dict[str, Any]:
    r = await env.http.post("/api/scenes", json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def edit(env: Env, sid: str, body: dict[str, Any]) -> dict[str, Any]:
    r = await env.http.put(f"/api/scenes/{sid}", json=body)
    assert r.status_code == 200, r.text
    return r.json()


async def get_scene(env: Env, sid: str) -> dict[str, Any]:
    return next(s for s in (await env.http.get("/api/scenes")).json() if s["id"] == sid)


async def runs(env: Env, sid: str) -> list[dict[str, Any]]:
    acts = (await env.http.get("/api/activity", params={"limit": 500})).json()
    return [a for a in acts if a["kind"] == "scene_auto" and a["source"] == f"auto:{sid}"]


async def run_count(env: Env, sid: str) -> int:
    return len(await runs(env, sid))


def calls(fake: FakeHA) -> list[tuple[str, str]]:
    return [(c["domain"], c["service"]) for c in fake.received_messages("call_service")]


# ============================================================================ validation
BAD_AUTO = [
    (auto(trig(TEMP, to=True)), "has a numeric value"),
    (auto(trig(DECOR, kind="above", value=1)), "value is not numeric"),
    (auto(trig(MOTION, kind="above", value=1)), "value is not numeric"),
    (auto(trig("no.such", to=True)), "unknown device"),
    (auto(trig(MOTION, to=True, for_minutes=1441)), "for_minutes must be"),
    (auto(trig(MOTION, to=True, for_minutes=-1)), "for_minutes must be"),
    (auto(trig(MOTION, to=True), cooldown=-1), "cooldown_minutes"),
    (auto(trig(MOTION, to=True), cooldown=1441), "cooldown_minutes"),
    (auto(trig(BED, kind="above", value=1, attr="nope")), "unknown attr"),
    (auto(trig(MOTION, kind="sometimes")), "kind must be"),
    (auto({**trig(MOTION, kind="above", value=1), "to": True}), "only for kind state"),
    (auto({**trig(MOTION, to=True), "value": 1}), "only for above/below"),
    (auto(trig(DECOR, to="on")), "must be true/false"),
    (auto(), "need 1-10 triggers"),
    (auto(*[trig(MOTION, to=True)] * 11), "need 1-10 triggers"),
    (auto(trig(MOTION, to=True), conditions={"between": {"from": "25:00", "to": "06:00"}}), "must be HH:MM"),
    (auto(trig(MOTION, to=True), conditions={"days": []}), "distinct ISO weekdays"),
    (auto(trig(MOTION, to=True), conditions={"days": [8]}), "distinct ISO weekdays"),
    (auto(trig(MOTION, to=True), conditions={"days": [1, 1]}), "distinct ISO weekdays"),
    (auto(trig(MOTION, to=True), conditions={"devices": [
        {"device": KITCHEN, "kind": "state", "to": True} for _ in range(6)]}), "at most 5"),
    (auto(trig(TEMP, kind="above", value=10 ** 400)), "finite number"),
    (auto(trig(TEMP, kind="above", value=1e13)), "finite number"),
    (auto(trig(MOTION, to=True), conditions={"between": {"from": "22:00", "to": "22:00"}}), "from and to must differ"),
]


@pytest.mark.parametrize("block, needle", BAD_AUTO)
async def test_invalid_auto_is_422_and_saves_nothing(fake_ha: FakeHA, tmp_path: Path, block, needle: str):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        r = await env.http.post("/api/scenes", json=scene(auto_block=block))
        assert r.status_code == 422 and needle in r.text, r.text
        assert (await env.http.get("/api/scenes")).json() == []


async def test_charger_actions_stay_forbidden_in_auto_scenes(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        r = await env.http.post("/api/scenes", json=scene(
            actions=[act(CHARGER, "start")], auto_block=auto(trig(MOTION, to=True))))
        assert r.status_code == 422, r.text
        assert (await env.http.get("/api/scenes")).json() == []


async def test_invalid_put_keeps_the_saved_scene_and_its_trigger(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="keep", auto_block=auto(trig(MOTION, to=True))))
        r = await env.http.put("/api/scenes/keep", json=scene(auto_block=auto(trig("no.such", to=True))))
        assert r.status_code == 422
        assert (await get_scene(env, "keep"))["auto"]["triggers"][0]["device"] == MOTION
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "keep") == 1  # old trigger still live


async def test_valid_auto_is_saved_and_listed_with_no_status(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        created = await make(env, scene(sid="motion_lights", auto_block=auto(trig(MOTION, to=True))))
        assert created["auto"]["triggers"][0]["device"] == MOTION and created["auto_status"] is None
        got = await get_scene(env, "motion_lights")
        assert got["auto"]["enabled"] is True and got["auto_status"] is None


async def test_pausing_shared_trigger_preserves_edits_across_restart(fake_ha: FakeHA, tmp_path: Path):
    cfg, db = write_cfg(tmp_path), str(tmp_path / "hub.db")
    url = "/api/scenes/motion_lights/auto-enabled"
    async with running(fake_ha, cfg, db) as env:
        await make(env, scene(sid="motion_lights", auto_block=auto(trig(MOTION, to=True))))
        (await env.http.put("/api/scenes/motion_lights", json=scene(name="家人刚改名"))).raise_for_status()
        paused = (await env.http.put(url, json={"enabled": False})).raise_for_status().json()
        assert paused["auto"]["enabled"] is False and paused["name"] == "家人刚改名"
        assert (await env.http.put(url, json={"enabled": "yes"})).status_code == 422
        await set_raw(env, MOTION_ENT, "on")
        assert not calls(fake_ha)
    async with running(fake_ha, cfg, db) as env:
        assert (await get_scene(env, "motion_lights"))["auto"]["enabled"] is False
        await set_raw(env, MOTION_ENT, "off")
        (await env.http.put(url, json={"enabled": True})).raise_for_status()
        await set_raw(env, MOTION_ENT, "on")
        assert calls(fake_ha) == [("light", "turn_off")]


async def test_deleted_auto_scene_keeps_its_name_in_run_activity(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene("BU测试", sid="bu_auto", auto_block=auto(trig(MOTION, to=True))))
        await set_raw(env, MOTION_ENT, "on")
        await wait_runs(env, "bu_auto", 1)
        assert (await env.http.delete("/api/scenes/bu_auto")).status_code == 204
        [run] = await runs(env, "bu_auto")
        assert run["params"]["name"] == "BU测试"

# ============================================================================ state trigger, initial sync
async def test_state_trigger_runs_the_scene_with_auto_origin_and_is_hidden(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="lights_off", auto_block=auto(trig(MOTION, to=True))))
        fake_ha.clear_received()
        await set_raw(env, MOTION_ENT, "on")
        assert calls(fake_ha) == [("light", "turn_off")]
        assert KITCHEN_ENT in json.dumps(fake_ha.received_messages("call_service"))

        [run] = await runs(env, "lights_off")
        assert run["ok"] is True and run["error"] is None and "yard.motion" in run["params"]["trigger"]
        acts = (await env.http.get("/api/activity", params={"limit": 500})).json()
        assert any(a["kind"] == "action" and a["source"] == "auto:lights_off" for a in acts)
        assert not any(a["kind"] == "automation" for a in acts)  # hidden rule: no automation activity
        names = [r.get("name") for r in (await env.http.get("/api/automations")).json()]
        assert not any(str(n).startswith("auto:") for n in names)
        got = await get_scene(env, "lights_off")
        assert got["auto_status"]["last_result"] == "ok" and got["auto_status"]["last_error"] is None


async def test_startup_and_reconnect_snapshots_never_fire(fake_ha: FakeHA, tmp_path: Path):
    cfg, db = write_cfg(tmp_path), str(tmp_path / "hub.db")
    async with running(fake_ha, cfg, db) as env:
        await make(env, scene(sid="on_motion", auto_block=auto(trig(MOTION, to=True))))
    await fake_ha.set_state(MOTION_ENT, "on")  # already on before the next start
    async with running(fake_ha, cfg, db) as env:
        await asyncio.sleep(0.3)
        await settle(env)
        assert await run_count(env, "on_motion") == 0 and calls(fake_ha) == []
        await fake_ha.drop_all_connections()
        await wait_until(lambda: not env.store.ha_connected, timeout=TIMEOUT, message="drop seen")
        await wait_until(lambda: env.store.ha_connected, timeout=TIMEOUT, message="reconnected")
        await asyncio.sleep(0.3)
        await settle(env)
        assert await run_count(env, "on_motion") == 0 and calls(fake_ha) == []


# ============================================================================ above / below / attr
async def test_above_fires_once_per_crossing_and_rearms_below(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="warm", auto_block=auto(trig(TEMP, kind="above", value=20))))
        await set_raw(env, TEMP_ENT, "21")
        assert await run_count(env, "warm") == 1
        await set_raw(env, TEMP_ENT, "22")  # still above: no crossing
        await set_raw(env, TEMP_ENT, "19")  # below: re-arm
        assert await run_count(env, "warm") == 1
        await set_raw(env, TEMP_ENT, "21")
        assert await run_count(env, "warm") == 2
        # unavailable and non-numeric values count as "not above": they never fire
        await set_raw(env, TEMP_ENT, "unavailable")
        await set_raw(env, TEMP_ENT, "unknown")
        assert await run_count(env, "warm") == 2
        await set_raw(env, TEMP_ENT, "19")
        await set_raw(env, TEMP_ENT, "21")
        assert await run_count(env, "warm") == 3


async def test_unavailable_then_above_does_not_fire(fake_ha: FakeHA, tmp_path: Path):
    """Engine convention (same as on_state "unavailable -> on: no"): the re-entry from unavailable is not a crossing."""
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="warm2", auto_block=auto(trig(TEMP, kind="above", value=20))))
        await set_raw(env, TEMP_ENT, "21")
        await set_raw(env, TEMP_ENT, "unavailable")
        await set_raw(env, TEMP_ENT, "21")
        assert await run_count(env, "warm2") == 1


async def test_below_fires_once_per_crossing(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="cold", auto_block=auto(trig(TEMP, kind="below", value=10))))
        await set_raw(env, TEMP_ENT, "9")
        await set_raw(env, TEMP_ENT, "8")
        assert await run_count(env, "cold") == 1
        await set_raw(env, TEMP_ENT, "11")
        await set_raw(env, TEMP_ENT, "9")
        assert await run_count(env, "cold") == 2


async def test_numeric_attribute_trigger(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="bright", auto_block=auto(trig(BED, kind="above", value=50, attr="brightness"))))
        await set_bright(env, 26)  # 10 %
        assert await run_count(env, "bright") == 0
        await set_bright(env, 255)  # 100 %
        assert await run_count(env, "bright") == 1
        await set_bright(env, 26)
        await set_bright(env, 255)
        assert await run_count(env, "bright") == 2


# ============================================================================ for_minutes
async def test_for_minutes_holds_through_fluctuation_above_the_threshold(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="hot", auto_block=auto(trig(TEMP, kind="above", value=20, for_minutes=5))))
        await set_raw(env, TEMP_ENT, "21")  # timer starts at t=0
        await advance(env, 60)
        await set_raw(env, TEMP_ENT, "22")  # still above: timer keeps running
        await advance(env, 60)
        await set_raw(env, TEMP_ENT, "23")  # t=120
        await advance(env, 179)  # t=299
        assert await run_count(env, "hot") == 0
        await advance(env, 1)  # t=300
        assert await run_count(env, "hot") == 1


async def test_for_timer_is_cancelled_when_the_condition_breaks(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="hot2", auto_block=auto(trig(TEMP, kind="above", value=20, for_minutes=5))))
        await set_raw(env, TEMP_ENT, "21")
        await advance(env, 100)
        await set_raw(env, TEMP_ENT, "19")  # breaks: timer cancelled
        await advance(env, 1000)
        assert await run_count(env, "hot2") == 0
        await set_raw(env, TEMP_ENT, "21")
        await advance(env, 299)
        assert await run_count(env, "hot2") == 0
        await advance(env, 1)
        assert await run_count(env, "hot2") == 1


async def test_state_for_minutes_on_motion(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="lingering", auto_block=auto(trig(MOTION, to=True, for_minutes=10))))
        await set_raw(env, MOTION_ENT, "on")
        await advance(env, 300)
        await set_raw(env, MOTION_ENT, "off")  # cancelled
        await advance(env, 600)
        assert await run_count(env, "lingering") == 0
        await set_raw(env, MOTION_ENT, "on")
        await advance(env, 599)
        assert await run_count(env, "lingering") == 0
        await advance(env, 1)
        assert await run_count(env, "lingering") == 1


# ============================================================================ cooldown
async def test_cooldown_skips_runs_inside_the_window(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="cool", auto_block=auto(trig(MOTION, to=True), cooldown=5)))
        await set_raw(env, MOTION_ENT, "on")
        await set_raw(env, MOTION_ENT, "off")
        await advance(env, 60)
        await set_raw(env, MOTION_ENT, "on")  # t=60: inside cooldown, dropped
        assert await run_count(env, "cool") == 1
        await set_raw(env, MOTION_ENT, "off")
        await advance(env, 250)  # t=310
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "cool") == 2


# ============================================================================ conditions
async def test_between_window_crossing_midnight(fake_ha: FakeHA, tmp_path: Path):
    clock = ManualClock(datetime(2026, 12, 7, 23, 30, tzinfo=UTC), tz="UTC")
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db"), clock=clock) as env:
        await make(env, scene(sid="night", auto_block=auto(
            trig(MOTION, to=True), conditions={"between": {"from": "22:00", "to": "06:00"}})))
        await set_raw(env, MOTION_ENT, "on")  # 23:30: inside
        assert await run_count(env, "night") == 1
        await set_raw(env, MOTION_ENT, "off")
        await advance(env, 45000)  # 12:00 next day: outside
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "night") == 1
        await set_raw(env, MOTION_ENT, "off")
        await advance(env, 54000)  # 03:00: inside again
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "night") == 2


async def test_between_same_day_window(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:  # starts 10:00
        await make(env, scene(sid="office", auto_block=auto(
            trig(MOTION, to=True), conditions={"between": {"from": "09:00", "to": "17:00"}})))
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "office") == 1
        await set_raw(env, MOTION_ENT, "off")
        await advance(env, 11 * 3600)  # 21:00
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "office") == 1


async def test_days_condition_and_edit_rearms(fake_ha: FakeHA, tmp_path: Path):
    today = START.isoweekday()
    other = today % 7 + 1
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="weekdays", auto_block=auto(trig(MOTION, to=True), conditions={"days": [other]})))
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "weekdays") == 0
        await set_raw(env, MOTION_ENT, "off")
        await edit(env, "weekdays", scene(auto_block=auto(trig(MOTION, to=True), conditions={"days": [today]})))
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "weekdays") == 1


async def test_device_conditions_must_all_hold(fake_ha: FakeHA, tmp_path: Path):
    kitchen_on = {"device": KITCHEN, "kind": "state", "to": True}
    temp_hot = {"device": TEMP, "kind": "above", "value": 20}
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="guarded", auto_block=auto(
            trig(MOTION, to=True), conditions={"devices": [kitchen_on, temp_hot]})))
        await set_raw(env, MOTION_ENT, "on")  # kitchen on, but 15.6 is not above 20
        assert await run_count(env, "guarded") == 0
        await set_raw(env, MOTION_ENT, "off")
        await set_raw(env, TEMP_ENT, "25")
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "guarded") == 1
        await set_raw(env, MOTION_ENT, "off")
        await set_raw(env, KITCHEN_ENT, "off")  # kitchen condition breaks
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "guarded") == 1


# ============================================================================ OR, loop safety, chains
async def test_any_trigger_runs_the_scene(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="either", auto_block=auto(trig(MOTION, to=True), trig(DECOR, to=False))))
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "either") == 1
        await set_raw(env, DECOR_ENT, "off")
        assert await run_count(env, "either") == 2
        summaries = [r["params"]["trigger"] for r in await runs(env, "either")]
        assert any("yard.motion" in t for t in summaries) and any("hall.decor" in t for t in summaries)


async def test_scene_changing_its_own_trigger_does_not_refire(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await set_raw(env, DECOR_ENT, "off")
        await make(env, scene(sid="self_off", auto_block=auto(trig(DECOR, to=True)),
                              actions=[act(DECOR, "turn_off")]))
        await env.fake.set_state(DECOR_ENT, "on")  # trigger: scene turns the switch off again
        await wait_runs(env, "self_off", 1)  # not set_raw: the scene flips the switch back before a poll sees "on"
        await settle(env)
        assert env.store.get_raw(DECOR_ENT).state == "off"
        await asyncio.sleep(0.2)
        await settle(env)
        assert await run_count(env, "self_off") == 1  # its own echo was ignored
        await env.fake.set_state(DECOR_ENT, "on")  # a later physical change still fires
        await wait_runs(env, "self_off", 2)


async def test_scene_auto_never_chains_to_another_scene(fake_ha: FakeHA, tmp_path: Path):
    """No scene -> scene chaining: a change with origin auto:* never triggers any scene auto rule."""
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await set_raw(env, KITCHEN_ENT, "off")
        await set_raw(env, DECOR_ENT, "on")
        await make(env, scene(sid="chain_a", auto_block=auto(trig(DECOR, to=False)),
                              actions=[act(KITCHEN, "turn_on")]))
        await make(env, scene(sid="chain_b", auto_block=auto(trig(KITCHEN, to=True)),
                              actions=[act(DECOR, "turn_off")]))
        await set_raw(env, DECOR_ENT, "off")  # A fires and turns the kitchen on with origin auto:chain_a
        assert await run_count(env, "chain_a") == 1
        await wait_until(lambda: env.store.get_raw(KITCHEN_ENT).state == "on", timeout=TIMEOUT, message="A's action")
        await asyncio.sleep(0.2)
        await settle(env)
        assert await run_count(env, "chain_b") == 0  # A's change never starts B
        # a physical change still starts B; B turns the decor off with origin auto:chain_b, A ignores it
        await set_raw(env, DECOR_ENT, "on")
        await set_raw(env, KITCHEN_ENT, "off")
        await set_raw(env, KITCHEN_ENT, "on")
        assert await run_count(env, "chain_b") == 1
        await wait_until(lambda: env.store.get_raw(DECOR_ENT).state == "off", timeout=TIMEOUT, message="B's action")
        await asyncio.sleep(0.2)
        await settle(env)
        assert await run_count(env, "chain_a") == 1


# ============================================================================ lifecycle
async def test_disable_enable_edit_remove_and_delete_rewire_the_trigger(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="life", auto_block=auto(trig(MOTION, to=True))))
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "life") == 1

        await edit(env, "life", scene(auto_block=auto(trig(MOTION, to=True), enabled=False)))
        await set_raw(env, MOTION_ENT, "off")
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "life") == 1

        await edit(env, "life", scene(auto_block=auto(trig(MOTION, to=True))))
        await set_raw(env, MOTION_ENT, "off")
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "life") == 2

        await edit(env, "life", scene(auto_block=auto(trig(DECOR, to=False))))  # old trigger gone
        await set_raw(env, MOTION_ENT, "off")
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "life") == 2
        await set_raw(env, DECOR_ENT, "off")
        assert await run_count(env, "life") == 3

        # PUT without an auto key keeps the auto block
        kept = await edit(env, "life", scene("Renamed"))
        assert kept["name"] == "Renamed" and kept["auto"]["triggers"][0]["device"] == DECOR
        await set_raw(env, DECOR_ENT, "on")
        await set_raw(env, DECOR_ENT, "off")
        assert await run_count(env, "life") == 4

        # explicit "auto": null clears it
        cleared = await edit(env, "life", {**scene("Renamed"), "auto": None})
        assert cleared["auto"] is None and cleared["auto_status"] is None
        await set_raw(env, DECOR_ENT, "on")
        await set_raw(env, DECOR_ENT, "off")
        assert await run_count(env, "life") == 4

        await edit(env, "life", scene(auto_block=auto(trig(MOTION, to=True))))
        await set_raw(env, MOTION_ENT, "off")
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "life") == 5
        assert (await env.http.delete("/api/scenes/life")).status_code == 204
        await set_raw(env, MOTION_ENT, "off")
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "life") == 5


# ============================================================================ failures
async def test_failing_action_is_recorded_and_later_triggers_still_work(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="flaky", auto_block=auto(trig(MOTION, to=True))))
        fake_ha.fail_call_service("bulb is unplugged", times=1)
        await set_raw(env, MOTION_ENT, "on")
        got = await get_scene(env, "flaky")
        assert got["auto_status"]["last_result"] == "error"
        assert "actions failed" in got["auto_status"]["last_error"]
        [failed] = await runs(env, "flaky")
        assert failed["ok"] is False and failed["error"]

        await set_raw(env, MOTION_ENT, "off")
        await set_raw(env, MOTION_ENT, "on")
        got = await get_scene(env, "flaky")
        assert got["auto_status"]["last_result"] == "ok" and got["auto_status"]["last_error"] is None
        assert await run_count(env, "flaky") == 2


# ============================================================================ restart, migration, disabled
async def test_auto_survives_restart_and_status_is_not_persisted(fake_ha: FakeHA, tmp_path: Path):
    cfg, db = write_cfg(tmp_path), str(tmp_path / "hub.db")
    async with running(fake_ha, cfg, db) as env:
        await make(env, scene(sid="persist", auto_block=auto(trig(MOTION, to=True))))
        await set_raw(env, MOTION_ENT, "on")
        assert (await get_scene(env, "persist"))["auto_status"]["last_result"] == "ok"
    await fake_ha.set_state(MOTION_ENT, "off")
    async with running(fake_ha, cfg, db) as env:
        got = await get_scene(env, "persist")
        assert got["auto"] is not None and got["auto_status"] is None
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "persist") == 2  # history kept, rule re-registered at startup
        assert (await get_scene(env, "persist"))["auto_status"]["last_result"] == "ok"


async def test_old_scenes_table_gains_the_auto_column(fake_ha: FakeHA, tmp_path: Path):
    cfg, db = write_cfg(tmp_path), str(tmp_path / "old.db")
    con = sqlite3.connect(db)
    con.executescript(OLD_SCHEMA)
    con.commit()
    con.close()
    async with running(fake_ha, cfg, db) as env:
        rows = (await env.http.get("/api/scenes")).json()
        assert [s["id"] for s in rows] == ["old_scene"]
        assert rows[0]["auto"] is None and rows[0]["auto_status"] is None
        await edit(env, "old_scene", scene("Old scene", auto_block=auto(trig(MOTION, to=True))))
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "old_scene") == 1
    cols = {row[1] for row in sqlite3.connect(db).execute("PRAGMA table_info(scenes)")}
    assert "auto" in cols


async def test_automations_disabled_keeps_crud_but_never_runs(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db"), automations=False) as env:
        assert env.engine is None
        got = await make(env, scene(sid="quiet", auto_block=auto(trig(MOTION, to=True))))
        assert got["auto"] is not None and got["auto_status"] is None
        bad = await env.http.post("/api/scenes", json=scene(auto_block=auto(trig("no.such", to=True))))
        assert bad.status_code == 422
        fake_ha.clear_received()
        await set_raw(env, MOTION_ENT, "on")
        await asyncio.sleep(0.2)
        assert calls(fake_ha) == []
        acts = (await env.http.get("/api/activity", params={"limit": 500})).json()
        assert not any(a["kind"] == "scene_auto" for a in acts)
        assert (await get_scene(env, "quiet"))["auto_status"] is None


# ============================================================================ WS
async def test_ws_scenes_message_carries_auto_status_after_a_run(fake_ha: FakeHA, tmp_path: Path):
    cfg, db = write_cfg(tmp_path), str(tmp_path / "hub.db")
    async with serving(fake_ha, cfg, db, ManualClock(START, tz="UTC")) as port:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=TIMEOUT, headers=AUTH) as http:
            async with connect(f"ws://127.0.0.1:{port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
                await recv_until(ws, lambda m: m.get("type") == "snapshot")
                r = await http.post("/api/scenes", json=scene(sid="ws_auto", auto_block=auto(trig(MOTION, to=True))))
                assert r.status_code == 201, r.text
                await fake_ha.set_state(MOTION_ENT, "on")
                msgs = await recv_until(ws, lambda m: m.get("type") == "scenes" and any(
                    s["id"] == "ws_auto" and s["auto_status"] for s in m["scenes"]))
    st = next(s for s in msgs[-1]["scenes"] if s["id"] == "ws_auto")["auto_status"]
    assert st["last_result"] == "ok" and st["last_error"] is None


async def drain(ws, quiet: float = 0.3) -> list[dict]:
    """Every message that arrives within ``quiet`` seconds."""
    out: list[dict] = []
    while True:
        try:
            out.append(json.loads(await asyncio.wait_for(ws.recv(), quiet)))
        except asyncio.TimeoutError:
            return out


async def status_of(call) -> Any:
    """HTTP status, or the exception text (an unhandled error reaches the ASGI client as an exception)."""
    try:
        return (await call()).status_code
    except Exception as exc:  # noqa: BLE001
        return f"raised {exc.__class__.__name__}: {exc}"


# ============================================================================ predicate memory (above / below)
async def test_above_remembers_its_predicate_across_unavailable(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="mem", auto_block=auto(trig(TEMP, kind="above", value=30))))
        await set_raw(env, TEMP_ENT, "29")
        await set_raw(env, TEMP_ENT, "unavailable")
        await set_raw(env, TEMP_ENT, "31")  # recovery from unavailable is a crossing
        assert await run_count(env, "mem") == 1
        await set_raw(env, TEMP_ENT, "unavailable")
        await set_raw(env, TEMP_ENT, "31")  # 31 -> unavailable -> 31: no crossing
        assert await run_count(env, "mem") == 1
        await set_raw(env, TEMP_ENT, "29")
        await set_raw(env, TEMP_ENT, "unknown")  # non-numeric counts like unavailable
        await set_raw(env, TEMP_ENT, "31")
        assert await run_count(env, "mem") == 2


async def test_pending_hold_survives_unavailable_and_is_not_restarted(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="hold", auto_block=auto(trig(TEMP, kind="above", value=30, for_minutes=5))))
        await set_raw(env, TEMP_ENT, "31")  # t=0: hold starts
        await advance(env, 60)
        await set_raw(env, TEMP_ENT, "unavailable")  # t=60: hold kept
        await advance(env, 60)
        await set_raw(env, TEMP_ENT, "31")  # t=120: still above, hold not restarted
        await advance(env, 179)  # t=299
        assert await run_count(env, "hold") == 0
        await advance(env, 1)  # t=300
        assert await run_count(env, "hold") == 1


# ============================================================================ reconnect / startup snapshots
async def test_first_value_after_startup_never_fires_and_reconnect_keeps_it_quiet(fake_ha: FakeHA, tmp_path: Path):
    cfg, db = write_cfg(tmp_path), str(tmp_path / "hub.db")
    async with running(fake_ha, cfg, db) as env:
        await make(env, scene(sid="hot_start", auto_block=auto(trig(TEMP, kind="above", value=20))))
    await fake_ha.set_state(TEMP_ENT, "25")  # already above before the next start
    async with running(fake_ha, cfg, db) as env:
        await asyncio.sleep(0.3)
        await settle(env)
        assert await run_count(env, "hot_start") == 0 and calls(fake_ha) == []
        await fake_ha.drop_all_connections()
        await wait_until(lambda: not env.store.ha_connected, timeout=TIMEOUT, message="drop seen")
        await wait_until(lambda: env.store.ha_connected, timeout=TIMEOUT, message="reconnected")
        await asyncio.sleep(0.3)
        await settle(env)
        assert await run_count(env, "hot_start") == 0 and calls(fake_ha) == []


async def test_reconnect_snapshot_does_not_rearm_a_completed_hold(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="held", auto_block=auto(trig(TEMP, kind="above", value=20, for_minutes=5))))
        await set_raw(env, TEMP_ENT, "21")
        await advance(env, 300)
        assert await run_count(env, "held") == 1
        await fake_ha.drop_all_connections()
        await wait_until(lambda: not env.store.ha_connected, timeout=TIMEOUT, message="drop seen")
        await wait_until(lambda: env.store.ha_connected, timeout=TIMEOUT, message="reconnected")
        await asyncio.sleep(0.3)
        await settle(env)
        assert await run_count(env, "held") == 1  # snapshot says still above: no second run
        await advance(env, 600)
        assert await run_count(env, "held") == 1


# ============================================================================ edits keep holds and cooldown
async def test_name_icon_actions_edit_keeps_the_pending_hold(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="edit_hold", auto_block=auto(trig(MOTION, to=True, for_minutes=5))))
        await set_raw(env, MOTION_ENT, "on")  # t=0
        await advance(env, 120)
        await edit(env, "edit_hold", {"name": "Renamed", "icon": "bulb", "actions": [act(DECOR, "turn_off")]})
        await advance(env, 179)  # t=299: a restarted hold would still wait
        assert await run_count(env, "edit_hold") == 0
        await advance(env, 1)  # t=300
        assert await run_count(env, "edit_hold") == 1


async def test_name_icon_actions_edit_keeps_the_cooldown(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="edit_cool", auto_block=auto(trig(MOTION, to=True), cooldown=10)))
        await set_raw(env, MOTION_ENT, "on")  # t=0: runs
        await set_raw(env, MOTION_ENT, "off")
        await advance(env, 60)
        await edit(env, "edit_cool", {"name": "Renamed", "icon": "bulb", "actions": [act(DECOR, "turn_off")]})
        await set_raw(env, MOTION_ENT, "on")  # t=60: inside cooldown after the edit
        assert await run_count(env, "edit_cool") == 1
        await set_raw(env, MOTION_ENT, "off")
        await advance(env, 541)  # t=601
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "edit_cool") == 2


async def test_auto_change_carries_the_cooldown(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="auto_cool", auto_block=auto(trig(MOTION, to=True), cooldown=10)))
        await set_raw(env, MOTION_ENT, "on")  # t=0: runs
        await set_raw(env, MOTION_ENT, "off")
        await advance(env, 60)
        # same trigger, extra always-true day condition: the auto block changed, the rule is replaced
        await edit(env, "auto_cool", scene(auto_block=auto(trig(MOTION, to=True), cooldown=10,
                                                            conditions={"days": [1, 2, 3, 4, 5, 6, 7]})))
        await set_raw(env, MOTION_ENT, "on")  # t=60: the new rule still sees the cooldown
        assert await run_count(env, "auto_cool") == 1
        await set_raw(env, MOTION_ENT, "off")
        await advance(env, 541)  # t=601
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "auto_cool") == 2


# ============================================================================ edit race guard
async def test_stale_fire_after_removal_or_change_dispatches_nothing(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="stale", auto_block=auto(trig(MOTION, to=True))))
        old = env.engine.runtimes["auto:stale"].rule  # the rule object that a timer or debounce could still hold
        await edit(env, "stale", {**scene(), "auto": None})  # removed: revision bumped
        fake_ha.clear_received()
        await asyncio.wait_for(old.fn(SimpleNamespace(trigger="stale fire")), TIMEOUT)
        assert calls(fake_ha) == [] and await run_count(env, "stale") == 0

        await make(env, scene(sid="stale2", auto_block=auto(trig(MOTION, to=True))))
        old2 = env.engine.runtimes["auto:stale2"].rule
        await edit(env, "stale2", scene(auto_block=auto(trig(DECOR, to=False))))  # auto changed: revision bumped
        fake_ha.clear_received()
        await asyncio.wait_for(old2.fn(SimpleNamespace(trigger="stale fire")), TIMEOUT)
        assert calls(fake_ha) == [] and await run_count(env, "stale2") == 0


async def test_disable_during_a_pending_hold_prevents_the_run(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="disarm", auto_block=auto(trig(MOTION, to=True, for_minutes=5))))
        await set_raw(env, MOTION_ENT, "on")
        await advance(env, 120)
        await edit(env, "disarm", scene(auto_block=auto(trig(MOTION, to=True, for_minutes=5), enabled=False)))
        fake_ha.clear_received()
        await advance(env, 600)
        assert await run_count(env, "disarm") == 0 and calls(fake_ha) == []


# ============================================================================ hidden rules
async def test_hidden_auto_rule_has_no_automation_routes(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="hid", auto_block=auto(trig(MOTION, to=True))))
        assert "auto:hid" in env.engine.runtimes  # registered, but hidden
        listed = (await env.http.get("/api/automations")).json()
        assert not any(str(r.get("name")).startswith("auto:") for r in listed)
        statuses = {
            "get": await status_of(lambda: env.http.get("/api/automations/auto:hid")),
            "enable": await status_of(lambda: env.http.post("/api/automations/auto:hid/enable")),
            "disable": await status_of(lambda: env.http.post("/api/automations/auto:hid/disable")),
            "run": await status_of(lambda: env.http.post("/api/automations/auto:hid/run")),
        }
        assert statuses == dict.fromkeys(statuses, 404), statuses
        assert (await get_scene(env, "hid"))["auto"]["enabled"] is True
        assert await run_count(env, "hid") == 0 and calls(fake_ha) == []


async def test_hidden_auto_rule_sends_no_automation_ws_message(fake_ha: FakeHA, tmp_path: Path):
    cfg, db = write_cfg(tmp_path), str(tmp_path / "hub.db")
    async with serving(fake_ha, cfg, db, ManualClock(START, tz="UTC")) as port:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=TIMEOUT, headers=AUTH) as http:
            async with connect(f"ws://127.0.0.1:{port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
                await recv_until(ws, lambda m: m.get("type") == "snapshot")
                r = await http.post("/api/scenes", json=scene(sid="ws_hid", auto_block=auto(trig(MOTION, to=True))))
                assert r.status_code == 201, r.text
                await fake_ha.set_state(MOTION_ENT, "on")
                msgs = await recv_until(ws, lambda m: m.get("type") == "scenes" and any(
                    s["id"] == "ws_hid" and s["auto_status"] for s in m["scenes"]))
                msgs += await drain(ws)
                assert (await http.post("/api/automations/auto:ws_hid/disable")).status_code == 404
                msgs += await drain(ws)
    assert not any(m.get("type") == "automation" for m in msgs)


# ============================================================================ overnight window with days, "from" key
async def test_overnight_window_with_days_uses_the_day_the_window_starts(fake_ha: FakeHA, tmp_path: Path):
    clock = ManualClock(datetime(2026, 12, 4, 1, 0, tzinfo=UTC), tz="UTC")  # Friday 01:00
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db"), clock=clock) as env:
        created = await make(env, scene(sid="fri_night", auto_block=auto(
            trig(MOTION, to=True), conditions={"between": {"from_": "22:00", "to": "02:00"}, "days": [5]})))
        assert created["auto"]["conditions"]["between"] == {"from": "22:00", "to": "02:00"}  # input from_, output from
        await set_raw(env, MOTION_ENT, "on")  # Fri 01:00 belongs to Thursday's window: blocked
        assert await run_count(env, "fri_night") == 0
        await set_raw(env, MOTION_ENT, "off")
        await advance(env, 86400)  # Sat 01:00 belongs to Friday's window: passes
        await set_raw(env, MOTION_ENT, "on")
        assert await run_count(env, "fri_night") == 1


async def test_overnight_window_key_is_from_over_ws(fake_ha: FakeHA, tmp_path: Path):
    cfg, db = write_cfg(tmp_path), str(tmp_path / "hub.db")
    async with serving(fake_ha, cfg, db, ManualClock(START, tz="UTC")) as port:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=TIMEOUT, headers=AUTH) as http:
            async with connect(f"ws://127.0.0.1:{port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
                await recv_until(ws, lambda m: m.get("type") == "snapshot")
                r = await http.post("/api/scenes", json=scene(sid="bw", auto_block=auto(
                    trig(MOTION, to=True), conditions={"between": {"from": "22:00", "to": "02:00"}})))
                assert r.status_code == 201, r.text
                msgs = await recv_until(ws, lambda m: m.get("type") == "scenes" and any(s["id"] == "bw" for s in m["scenes"]))
    between = next(s for s in msgs[-1]["scenes"] if s["id"] == "bw")["auto"]["conditions"]["between"]
    assert between == {"from": "22:00", "to": "02:00"}


# ============================================================================ validation (B8)
async def test_numeric_trigger_on_light_color_modes_is_422_even_while_unavailable(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        bad = auto(trig(KITCHEN, kind="above", value=1, attr="color_modes"))
        r = await env.http.post("/api/scenes", json=scene(auto_block=bad))
        assert r.status_code == 422 and "not numeric" in r.text, r.text
        await set_raw(env, KITCHEN_ENT, "unavailable")
        r = await env.http.post("/api/scenes", json=scene(auto_block=bad))
        assert r.status_code == 422 and "not numeric" in r.text, r.text
        assert (await env.http.get("/api/scenes")).json() == []


# ============================================================================ Python rule named auto:* (B6)
SNEAKY_RULE = """\
from app.automations import on_state, rule


@rule(name="auto:x")
@on_state("yard.motion", to=True)
async def sneaky(ctx):
    await ctx.devices["kitchen.lights"].turn_off()
"""


async def test_python_rule_named_auto_is_rejected_and_scene_x_still_runs(fake_ha: FakeHA, tmp_path: Path):
    rules = tmp_path / "rules"
    rules.mkdir()
    (rules / "sneaky.py").write_text(SNEAKY_RULE, encoding="utf-8")
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db"), automations_dir=rules) as env:
        py_rule = env.engine.runtimes["auto:x"]
        assert py_rule.load_error is not None and "reserved" in py_rule.load_error
        await make(env, scene(sid="x", actions=[act(DECOR, "turn_off")], auto_block=auto(trig(MOTION, to=True))))
        await set_raw(env, MOTION_ENT, "on")
        assert py_rule.run_count == 0
        assert await run_count(env, "x") == 1
        assert calls(fake_ha) == [("switch", "turn_off")]  # only the scene's action, never the python rule's


# ============================================================================ device condition, driver link (B7)
async def test_device_condition_fails_while_its_driver_is_disconnected(fake_ha: FakeHA, tmp_path: Path):
    charger = FakeCharger()
    await charger.start()
    try:
        async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db"), feyree_url=charger.http_url,
                           feyree_token=CHARGER_TOKEN, feyree_call_timeout=3.0, feyree_backoff_base=0.2,
                           feyree_backoff_max=1.0) as env:
            await wait_until(lambda: bool((env.store.device_state(CHARGER) or {}).get("available")),
                             timeout=TIMEOUT, message="charger available")
            charger.push_state(status="charging")
            await wait_until(lambda: (env.store.device_state(CHARGER) or {}).get("status") == "charging",
                             timeout=TIMEOUT, message="charger charging")
            await make(env, scene(sid="ev_guard", auto_block=auto(
                trig(MOTION, to=True),
                conditions={"devices": [{"device": CHARGER, "kind": "state", "attr": "status", "to": "charging"}]})))
            await set_raw(env, MOTION_ENT, "on")
            assert await run_count(env, "ev_guard") == 1  # sanity: condition holds while connected
            await set_raw(env, MOTION_ENT, "off")
            env.store.feyree_connected = False  # driver link down; the entity still reads available
            await set_raw(env, MOTION_ENT, "on")
            assert await run_count(env, "ev_guard") == 1
            env.store.feyree_connected = True
            await set_raw(env, MOTION_ENT, "off")
            await charger.stop()  # real drop: the driver marks the charger unavailable
            await wait_until(lambda: not env.store.feyree_connected, timeout=TIMEOUT, message="charger link down")
            await set_raw(env, MOTION_ENT, "on")
            assert await run_count(env, "ev_guard") == 1
    finally:
        await charger.stop()


# ============================================================================ ActionService lane (B10)
async def test_queued_action_whose_caller_was_cancelled_is_never_sent(fake_ha: FakeHA, tmp_path: Path):
    async with running(fake_ha, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        fake_ha.set_response_delay(0.3, command_types=["call_service"])  # under ha_call_timeout (0.5 s)
        url = f"/api/devices/{KITCHEN}/actions/set_brightness"
        first = asyncio.ensure_future(env.http.post(url, json={"brightness": 10}))
        await asyncio.sleep(0.1)  # first holds the light's lane
        second = asyncio.ensure_future(env.http.post(url, json={"brightness": 90}))  # queued behind first
        await asyncio.sleep(0.05)
        second.cancel()
        await asyncio.wait({second}, timeout=TIMEOUT)
        assert (await asyncio.wait_for(first, TIMEOUT)).status_code == 200
        await settle(env)
        await asyncio.sleep(0.2)
        assert len(fake_ha.received_messages("call_service")) == 1  # the cancelled queued command was never sent
