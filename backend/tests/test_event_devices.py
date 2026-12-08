"""Event devices (HA ``event`` entities, e.g. wireless buttons): device state (``last_event``, ``last_event_at``,
``event_types``, availability), no scene actions, kiosk readings refused, scene auto trigger ``kind: event`` (validation,
firing rules, restart / reconnect snapshots never fire), and discovery grouping (event members of one HA device).
Reuses the scene-auto harness (test_scene_auto.py) and the discovery harness (test_discovery.py). REST through httpx
ASGITransport, time through ManualClock. Every await has a timeout."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio

from fake_ha import FakeHA, _device
from test_discovery import DEVICE_LIST, ENTITY_LIST, TIMEOUT, Hub, add, candidates, hub, registry_entity, req
from test_scene_auto import act, auto, calls, get_scene, make, run_count, running, runs, scene, set_raw, settle, advance
from support import wait_until

BTN = "living_room.button"
BTN_ENT = "event.button"
BTN2 = "living_room.button2"  # reports no event_types
BTN2_ENT = "event.button2"
LAMP = "kitchen.lights"  # light.kitchen_lights, seeded on
MOTION = "yard.motion"
MOTION_ENT = "binary_sensor.movement_backyard"

EVENT_YAML = """\
rooms:
  - id: living_room
    name: Living room
    order: 1
  - id: kitchen
    name: Kitchen
    order: 2
devices:
  kitchen.lights:
    entity: light.kitchen_lights
    room: kitchen
    type: light
  living_room.button:
    entity: event.button
    room: living_room
    type: event
  living_room.button2:
    entity: event.button2
    room: living_room
    type: event
  yard.motion:
    entity: binary_sensor.movement_backyard
    type: binary_sensor
  outside.temperature:
    entity: sensor.outside_temperature
    type: sensor
"""
KIOSK_SCREENSAVER = {"mode": "wallpaper", "wallpapers": [], "interval_s": 30, "night_dim": False, "idle_s": 300}


def ts(n: int) -> str:
    return f"2026-12-08T10:00:{n:02d}+00:00"


def ev(device: str, event_type: Any = None) -> dict[str, Any]:
    return {"device": device, "kind": "event", "for_minutes": 0, "event_type": event_type}


def write_cfg(root: Path) -> Path:
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "devices.yaml").write_text(EVENT_YAML, encoding="utf-8")
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    return cfg


async def seed(fake: FakeHA) -> None:
    await asyncio.wait_for(fake.set_state(BTN_ENT, "unknown", {"event_types": ["single", "double"],
                                                              "device_class": "button"}), TIMEOUT)
    await asyncio.wait_for(fake.set_state(BTN2_ENT, "unknown", {"device_class": "button"}), TIMEOUT)


@pytest_asyncio.fixture(loop_scope="function")
async def fake_events(fake_ha: FakeHA) -> FakeHA:
    await seed(fake_ha)
    return fake_ha


async def press(env, stamp: int, event_type: str = "single", entity: str = BTN_ENT) -> None:
    await set_raw(env, entity, ts(stamp), {"event_type": event_type, "event_types": ["single", "double"]})


async def btn_state(env, alias: str = BTN) -> dict[str, Any]:
    r = await req(env.http, "GET", f"/api/devices/{alias}")
    assert r.status_code == 200, r.text
    return r.json()


# ============================================================================ scene validation (422)
BAD_EVENT_AUTO = [
    (auto(dict(ev(BTN), kind="state", to=True)), "kind event is only for event devices"),
    (auto(ev(MOTION)), "kind event is only for event devices"),
    (auto({**ev(BTN), "to": True}), "'to' is not allowed for kind event"),
    (auto({**ev(BTN), "value": 1}), "'value' is not allowed for kind event"),
    (auto({**ev(BTN), "attr": "x"}), "'attr' is not allowed for kind event"),
    (auto({**ev(BTN), "for_minutes": 5}), "'for_minutes' is not allowed for kind event"),
    (auto(ev(BTN, event_type=5)), "'event_type' must be a string"),
    (auto(ev(BTN, event_type="triple")), "unknown event_type 'triple'"),
    (auto(conditions={"devices": [ev(BTN)]}), "kind event is a trigger, not a condition"),
]


@pytest.mark.parametrize("block, needle", BAD_EVENT_AUTO)
async def test_invalid_event_trigger_is_422_and_saves_nothing(fake_events: FakeHA, tmp_path: Path, block, needle: str):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        r = await env.http.post("/api/scenes", json=scene(auto_block=block))
        assert r.status_code == 422 and needle in r.text, r.text
        assert (await env.http.get("/api/scenes")).json() == []


async def test_event_device_is_not_a_scene_action_target(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        r = await env.http.post("/api/scenes", json=scene(actions=[act(BTN, "press")]))
        assert r.status_code == 422 and "cannot be a scene action target" in r.text, r.text


async def test_event_type_allowed_when_known_or_device_reports_none(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        known = await env.http.post("/api/scenes", json=scene(sid="known", auto_block=auto(ev(BTN, "double"))))
        none = await env.http.post("/api/scenes", json=scene(sid="none", auto_block=auto(ev(BTN2, "anything"))))
        assert known.status_code == 201, known.text
        assert none.status_code == 201, none.text


# ============================================================================ firing
async def test_new_timestamp_fires_once_and_runs_the_scene(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="btn", auto_block=auto(ev(BTN))))
        fake_events.clear_received()
        await press(env, 1)  # unknown -> timestamp: fires
        assert calls(fake_events) == [("light", "turn_off")]
        [run] = await runs(env, "btn")
        assert run["ok"] is True and BTN in run["params"]["trigger"]


async def test_same_timestamp_resent_with_new_attributes_does_not_fire(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="btn", auto_block=auto(ev(BTN))))
        await press(env, 1)
        await set_raw(env, BTN_ENT, ts(1), {"event_type": "double", "event_types": ["single", "double"]})
        await press(env, 2)  # ordered after the re-send: count shows the re-send did not fire
        assert await run_count(env, "btn") == 2


async def test_event_type_filter_only_fires_on_match(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="dbl", auto_block=auto(ev(BTN, "double"))))
        await press(env, 1, "single")
        await press(env, 2, "double")
        await press(env, 3, "single")
        assert await run_count(env, "dbl") == 1


async def test_trigger_without_event_type_fires_for_any_type(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="any", auto_block=auto(ev(BTN))))
        await press(env, 1, "single")
        await press(env, 2, "double")
        assert await run_count(env, "any") == 2


async def test_unavailable_then_timestamp_does_not_fire(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="btn", auto_block=auto(ev(BTN))))
        await set_raw(env, BTN_ENT, "unavailable")
        await press(env, 1)  # back online with a timestamp (HA restart style): no fire
        assert await run_count(env, "btn") == 0
        await press(env, 2)  # previous state available now: fires
        assert await run_count(env, "btn") == 1


async def test_cooldown_applies_to_event_trigger(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="cool", auto_block=auto(ev(BTN), cooldown=5)))
        await press(env, 1)
        await advance(env, 60)
        await press(env, 2)  # inside cooldown: dropped
        assert await run_count(env, "cool") == 1
        await advance(env, 250)
        await press(env, 3)
        assert await run_count(env, "cool") == 2


async def test_scene_conditions_still_apply(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        # clock starts Monday 2026-12-07; the condition allows only Tuesday (ISO 2)
        await make(env, scene(sid="tue", auto_block=auto(ev(BTN), conditions={"days": [2]})))
        await press(env, 1)
        assert await run_count(env, "tue") == 0


async def test_disabled_rule_never_fires(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="off", auto_block=auto(ev(BTN), enabled=False)))
        await press(env, 1)
        assert await run_count(env, "off") == 0 and calls(fake_events) == []


async def test_startup_and_reconnect_snapshots_never_fire(fake_events: FakeHA, tmp_path: Path):
    cfg, db = write_cfg(tmp_path), str(tmp_path / "hub.db")
    async with running(fake_events, cfg, db) as env:
        await make(env, scene(sid="btn", auto_block=auto(ev(BTN))))
    await fake_events.set_state(BTN_ENT, ts(1), {"event_type": "single", "event_types": ["single", "double"]})
    async with running(fake_events, cfg, db) as env:  # restart: timestamp already present in the snapshot
        await asyncio.sleep(0.3)
        await settle(env)
        assert await run_count(env, "btn") == 0 and calls(fake_events) == []
        await fake_events.drop_all_connections()
        await wait_until(lambda: not env.store.ha_connected, timeout=TIMEOUT, message="drop seen")
        await fake_events.set_state(BTN_ENT, ts(2), {"event_type": "double", "event_types": ["single", "double"]})
        await wait_until(lambda: env.store.ha_connected, timeout=TIMEOUT, message="reconnected")
        await asyncio.sleep(0.3)
        await settle(env)
        assert await run_count(env, "btn") == 0 and calls(fake_events) == []  # resync sends a new stamp: still quiet


# ============================================================================ device state
async def test_device_state_fields_and_availability(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        st = await btn_state(env)
        assert st["available"] is True  # "unknown" = never pressed, still available
        assert st["last_event"] is None and st["last_event_at"] is None
        assert st["event_types"] == ["single", "double"] and st["device_class"] == "button"
        await press(env, 1, "double")
        st = await btn_state(env)
        assert st["last_event"] == "double" and st["last_event_at"] == ts(1)
        await set_raw(env, BTN_ENT, "unavailable")
        assert (await btn_state(env))["available"] is False


async def test_event_device_has_no_actions(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        r = await req(env.http, "POST", f"/api/devices/{BTN}/actions/press", json={})
        assert r.status_code == 400 and r.json()["error"] == "unknown_action", r.text  # same as any unknown action


async def test_kiosk_reading_refuses_event_device(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        body = {"tiles": [], "readings": [{"device": BTN}], "scenes": [], "screensaver": KIOSK_SCREENSAVER}
        r = await req(env.http, "PUT", "/api/kiosk/kitchen", json=body)
        assert r.status_code == 422, r.text


# ============================================================================ discovery grouping
@pytest_asyncio.fixture(loop_scope="function")
async def remotes(fake_ha: FakeHA, config_dir: Path):
    """Remote (3 event entities) and fanbox (fan + one event entity) HA devices."""
    fake = fake_ha
    fake.registry[DEVICE_LIST] += [_device("dev_remote", "living_room", "Remote"), _device("dev_fanbox", "living_room", "Fanbox")]
    rows = [("event.remote_b", "dev_remote"), ("event.remote_c", "dev_remote"), ("event.remote_a", "dev_remote"),
            ("fan.fanbox", "dev_fanbox"), ("event.fanbox_button", "dev_fanbox")]
    for eid, dev in rows:
        fake.registry[ENTITY_LIST].append(registry_entity(eid, device_id=dev))
        await asyncio.wait_for(fake.set_state(eid, "unknown" if eid.startswith("event.") else "on",
                                              {"event_types": ["press"]} if eid.startswith("event.") else {}), TIMEOUT)
    async with hub(fake, config_dir) as h:
        yield h


async def parents_of(h: Hub) -> dict[str, Any]:
    r = await req(h.http, "GET", "/api/devices")
    assert r.status_code == 200, r.text
    return {alias: d["parent"] for alias, d in r.json().items()}


async def test_event_entities_are_discovery_candidates(remotes: Hub):
    cands = await candidates(remotes)
    assert cands["event.remote_a"]["type"] == "event"
    r = await add(remotes, "event.remote_a")
    assert r.status_code == 201 and r.json()["type"] == "event", r.text


async def test_three_event_entities_group_into_one_card_lowest_is_main(remotes: Hub):
    aliases = {}
    for eid in ("event.remote_b", "event.remote_c", "event.remote_a"):
        r = await add(remotes, eid)
        assert r.status_code == 201, r.text
        aliases[eid] = r.json()["alias"]
    got = await parents_of(remotes)
    assert got[aliases["event.remote_a"]] is None  # lowest entity_id is the main
    assert got[aliases["event.remote_b"]] == aliases["event.remote_a"]
    assert got[aliases["event.remote_c"]] == aliases["event.remote_a"]


async def test_event_under_fan_main_is_child(remotes: Hub):
    fan = (await add(remotes, "fan.fanbox")).json()["alias"]
    button = (await add(remotes, "event.fanbox_button")).json()["alias"]
    got = await parents_of(remotes)
    assert got[fan] is None and got[button] == fan


# ============================================================================ review regressions
async def test_two_matching_event_triggers_run_the_scene_once(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="two", auto_block=auto(ev(BTN), ev(BTN, "single"))))  # any type + "single"
        await press(env, 1, "single")  # both triggers match this one press
        assert await run_count(env, "two") == 1


async def test_same_instant_with_z_and_offset_does_not_fire_twice(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="zone", auto_block=auto(ev(BTN))))
        await set_raw(env, BTN_ENT, "2026-12-08T10:00:01Z", {"event_type": "single", "event_types": ["single", "double"]})
        await set_raw(env, BTN_ENT, "2026-12-08T10:00:01+00:00", {"event_type": "single", "event_types": ["single", "double"]})
        await press(env, 2)  # ordered after the re-send: count 2 means the re-send did not fire
        assert await run_count(env, "zone") == 2


@pytest.mark.parametrize("block, needle", [
    (auto({"device": MOTION, "kind": "state", "to": True, "for_minutes": 0, "event_type": "single"}),
     "'event_type' is only for kind event"),
    (auto({"device": "outside.temperature", "kind": "above", "value": 1, "for_minutes": 0, "event_type": "single"}),
     "'event_type' is only for kind event"),
    (auto({**ev(BTN), "for_minutes": True}), "'for_minutes' is not allowed for kind event"),
])
async def test_event_type_on_state_or_above_and_bool_for_minutes_on_event_are_422(
        fake_events: FakeHA, tmp_path: Path, block, needle: str):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        r = await env.http.post("/api/scenes", json=scene(auto_block=block))
        assert r.status_code == 422 and needle in r.text, r.text
        assert (await env.http.get("/api/scenes")).json() == []


async def test_unavailable_event_device_keeps_types_and_still_validates_event_type(fake_events: FakeHA, tmp_path: Path):
    async with running(fake_events, write_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await press(env, 1, "double")
        await set_raw(env, BTN_ENT, "unavailable")
        st = await btn_state(env)
        assert st["available"] is False
        assert st["event_types"] == ["single", "double"] and st["device_class"] == "button"
        bad = await env.http.post("/api/scenes", json=scene(sid="bad", auto_block=auto(ev(BTN, "triple"))))
        assert bad.status_code == 422 and "unknown event_type 'triple'" in bad.text, bad.text
        good = await env.http.post("/api/scenes", json=scene(sid="good", auto_block=auto(ev(BTN, "double"))))
        assert good.status_code == 201, good.text
