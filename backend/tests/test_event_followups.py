"""Event device follow-ups: assistant proposals and read output for event triggers (validated like REST, summary says
Click / Double Click / any, event_types kept and capped), reconnect ordering (an event press right after the reconnect
snapshot fires a scene whose device condition holds), and origin hold (an event press that lands while an auto scene's
call is in flight is held, then released with the right origin: a scene's own template event never chains, a real
press fires after the call). Gemini is scripted, HA is FakeHA, time is ManualClock. Every await has a timeout."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio

from app.main import create_app
from assistant_support import GEMINI_KEY, HUB_PUBLIC, TOKENS, Env, Gemini, chat, fc, post, txt
from fake_ha import FakeHA
from support import make_settings, wait_until
from test_scene_auto import (
    AUTO_YAML, KITCHEN_ENT, MOTION, MOTION_ENT, TIMEOUT, act, auto, calls, make, run_count, running, scene, settle,
    wait_runs,
)
from test_scenes_crud import running as running_app

BTN = "living_room.button"
BTN_ENT = "event.button"
BTN2 = "living_room.button2"
BTN2_ENT = "event.button2"
DECOR_ENT = "switch.decorative_lights"
BED = "bedroom.bed_light"
KITCHEN = "kitchen.lights"

EVENT_DEVICES_YAML = """\
rooms:
  - id: living_room
    name: Living room
    order: 1
  - id: bedroom
    name: Bedroom
    order: 2
devices:
  living_room.button:
    entity: event.button
    room: living_room
    type: event
  bedroom.bed_light:
    entity: light.bed_light
    room: bedroom
    type: light
"""
CLICKS = ["Click", "Double Click"]
SCENE_YAML = AUTO_YAML.replace("rooms:\n", "rooms:\n  - id: living_room\n    name: Living room\n    order: 9\n", 1) + """\
  living_room.button:
    entity: event.button
    room: living_room
    type: event
  living_room.button2:
    entity: event.button2
    room: living_room
    type: event
"""


def write_scene_cfg(root: Path) -> Path:
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "devices.yaml").write_text(SCENE_YAML, encoding="utf-8")
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    return cfg


def ts(n: int) -> str:
    return f"2026-12-08T10:00:{n:02d}+00:00"


def ev_leg(event_type: Any = None) -> dict[str, Any]:
    leg: dict[str, Any] = {"device": BTN, "kind": "event"}
    if event_type is not None:
        leg["event_type"] = event_type
    return leg


# ============================================================================ assistant: proposals and read output
@pytest_asyncio.fixture(loop_scope="function")
async def ev_fake(fake_ha: FakeHA) -> FakeHA:
    await asyncio.wait_for(fake_ha.set_state(BTN_ENT, "unknown", {"event_types": CLICKS, "device_class": "button"}), TIMEOUT)
    return fake_ha


async def boot_events(fake: FakeHA, root: Path, gemini: Gemini):
    """Assistant app with the event device config (assistant_support's devices.yaml has no event device)."""
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "devices.yaml").write_text(EVENT_DEVICES_YAML, encoding="utf-8")
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    settings = make_settings(cfg, fake.http_url, db_path=str(root / "hub.db"), gemini_api_key=GEMINI_KEY,
                             api_tokens=TOKENS, hub_public_url=HUB_PUBLIC)
    app = create_app(settings, gemini_transport=gemini.transport)
    client = app.state.services.assistant.client
    if client is not None:
        client.retry_delay = 0.0
    return app


def event_scene_args(event_type: Any, *, with_type: bool = True) -> dict[str, Any]:
    leg = {"device": BTN, "kind": "event"}
    if with_type and event_type is not None:
        leg["event_type"] = event_type
    return {"name": "按键灯", "actions": [{"device": BED, "action": "turn_on"}], "auto": {"triggers": [leg]}}


@pytest.mark.parametrize("event_type, expected", [
    ("Click", "触发时（Click）"),
    ("Double Click", "触发时（Double Click）"),
    (None, "触发时（任意）"),
])
async def test_event_trigger_summary_names_the_event_type(ev_fake: FakeHA, tmp_path: Path, event_type, expected: str):
    gemini = Gemini()
    app = await boot_events(ev_fake, tmp_path, gemini)
    async with running_app(app) as http:
        env = Env(app=app, http=http, gemini=gemini, fake=ev_fake, root=tmp_path)
        gemini.add(fc("propose_scene", **event_scene_args(event_type)), txt("已提交，等你确认"))
        j = (await chat(env, "按按钮开灯")).json()
        assert len(j["pending"]) == 1, j
        assert expected in j["pending"][0]["summary"] and "自动触发" in j["pending"][0]["summary"], j["pending"][0]


async def test_invalid_event_type_in_proposal_goes_back_to_the_model_like_rest(ev_fake: FakeHA, tmp_path: Path):
    gemini = Gemini()
    app = await boot_events(ev_fake, tmp_path, gemini)
    async with running_app(app) as http:
        env = Env(app=app, http=http, gemini=gemini, fake=ev_fake, root=tmp_path)
        gemini.add(fc("propose_scene", **event_scene_args("Triple")), fc("propose_scene", **event_scene_args("Click")),
                   txt("已提交"))
        j = (await chat(env, "按按钮开灯")).json()
        assert "unknown event_type 'Triple'" in json.dumps(gemini.last_tool(1), ensure_ascii=False)
        assert len(j["pending"]) == 1 and "触发时（Click）" in j["pending"][0]["summary"], j
        # the same scene body through REST is rejected with the same rule
        r = await post(env, "/api/scenes", json=scene_body("Triple"))
        assert r.status_code == 422 and "unknown event_type 'Triple'" in r.text, r.text


def scene_body(event_type: str) -> dict[str, Any]:
    return {"name": "按键灯", "actions": [act(BED, "turn_on")], "auto": auto(
        {"device": BTN, "kind": "event", "for_minutes": 0, "event_type": event_type})}


async def test_single_device_read_keeps_all_event_types(ev_fake: FakeHA, tmp_path: Path):
    many = ["x" * 65, "Click"] + [f"T{i}" for i in range(25)]
    await asyncio.wait_for(ev_fake.set_state(BTN_ENT, "unknown", {"event_types": many, "device_class": "button"}), TIMEOUT)
    gemini = Gemini()
    app = await boot_events(ev_fake, tmp_path, gemini)
    async with running_app(app) as http:
        env = Env(app=app, http=http, gemini=gemini, fake=ev_fake, root=tmp_path)
        gemini.add(fc("get_device_state", alias=BTN), txt("好的"))
        await chat(env, "按钮状态")
        assert gemini.last_tool(1)["state"]["event_types"] == many  # single read: no cap


async def test_list_output_caps_event_types_at_20_and_64_chars(ev_fake: FakeHA, tmp_path: Path):
    many = ["x" * 65, "Click"] + [f"T{i}" for i in range(25)]
    await asyncio.wait_for(ev_fake.set_state(BTN_ENT, "unknown", {"event_types": many, "device_class": "button"}), TIMEOUT)
    gemini = Gemini()
    app = await boot_events(ev_fake, tmp_path, gemini)
    async with running_app(app) as http:
        env = Env(app=app, http=http, gemini=gemini, fake=ev_fake, root=tmp_path)
        gemini.add(fc("list_rooms_and_devices"), txt("好的"))
        await chat(env, "列出设备")
        listed = next(d for d in gemini.last_tool(1)["devices"] if d["alias"] == BTN)
        types = listed["state"]["event_types"]
        assert types == ["Click"] + [f"T{i}" for i in range(19)]  # 65-char name dropped, 20 kept
        assert all(isinstance(t, str) and len(t) <= 64 for t in types) and len(types) <= 20


# ============================================================================ reconnect ordering
async def test_press_right_after_reconnect_fires_with_device_condition_satisfied(fake_ha: FakeHA, tmp_path: Path):
    """Store is connected inside the snapshot handler: the condition on a connected light is not rejected."""
    await seed_button(fake_ha)
    async with running(fake_ha, write_scene_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        cond = {"devices": [{"device": "kitchen.lights", "kind": "state", "to": True}]}
        await make(env, scene(sid="cond", auto_block=auto(ev_leg(), conditions=cond)))
        await fake_ha.drop_all_connections()
        await wait_until(lambda: not env.store.ha_connected, timeout=TIMEOUT, message="drop seen")
        await wait_until(lambda: env.store.ha_connected, timeout=TIMEOUT, message="reconnected")
        assert await run_count(env, "cond") == 0  # reconnect snapshot never fires
        await fake_ha.set_state(BTN_ENT, ts(5), {"event_type": "Click", "event_types": CLICKS})
        await wait_runs(env, "cond", 1)
        await settle(env)
        assert calls(fake_ha)[-1:] == [("light", "turn_off")]  # the kitchen light condition held and the scene ran
        assert await run_count(env, "cond") == 1


# ============================================================================ origin hold
async def seed_button(fake: FakeHA) -> None:
    """HA always has a previous state for the button; a first-seen value never fires (engine rule)."""
    await asyncio.wait_for(fake.set_state(BTN_ENT, "unknown", {"event_types": CLICKS}), TIMEOUT)


async def _two_scenes(env) -> None:
    """A: motion turns the kitchen off (an auto call). B: any press of the button turns the bed light on."""
    await make(env, scene(sid="a_motion", auto_block=auto({"device": MOTION, "kind": "state", "to": True,
                                                           "for_minutes": 0})))
    await make(env, scene(sid="b_press", actions=[act(BED, "turn_on")], auto_block=auto(ev_leg())))


async def test_scene_template_event_during_its_own_call_never_chains(fake_ha: FakeHA, tmp_path: Path):
    """The call's child event is held until the result maps its parent: released as auto:a_motion, so B ignores it."""
    await seed_button(fake_ha)
    async with running(fake_ha, write_scene_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await _two_scenes(env)
        fake_ha.delay_call_results(0.2)
        fake_ha.emit_child_event(BTN_ENT, ts(1), {"event_type": "Click", "event_types": CLICKS})
        await fake_ha.set_state(MOTION_ENT, "on")
        await wait_runs(env, "a_motion", 1)
        await settle(env)
        assert env.store.device_state("living_room.button")["last_event_at"] == ts(1)  # the child press did happen
        assert await run_count(env, "b_press") == 0  # chained: must not happen
        await fake_ha.set_state(BTN_ENT, ts(2), {"event_type": "Click", "event_types": CLICKS})  # control: real press
        await wait_runs(env, "b_press", 1)  # B is alive: only the scene's own echo was ignored


async def test_real_press_during_pending_call_is_delayed_then_fires(fake_ha: FakeHA, tmp_path: Path):
    await seed_button(fake_ha)
    async with running(fake_ha, write_scene_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await _two_scenes(env)
        fake_ha.delay_call_results(0.3)
        await fake_ha.set_state(MOTION_ENT, "on")
        await wait_until(lambda: ("light", "turn_off") in calls(fake_ha), timeout=TIMEOUT, message="scene call started")
        await fake_ha.set_state(BTN_ENT, ts(2), {"event_type": "Click", "event_types": CLICKS})  # unrelated context
        await asyncio.sleep(0.1)  # call result still pending (0.3 s): the press must not have run its scene yet
        assert ("light", "turn_on") not in calls(fake_ha)
        await wait_runs(env, "b_press", 1)  # held while the call was pending, released after it, then fires
        await settle(env)
        assert await run_count(env, "b_press") == 1
        assert await run_count(env, "a_motion") == 1


async def test_held_press_fires_when_the_call_times_out(fake_ha: FakeHA, tmp_path: Path):
    """Result slower than the call timeout (0.5 s in tests): the timeout's finish releases the press, which fires."""
    await seed_button(fake_ha)
    async with running(fake_ha, write_scene_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await _two_scenes(env)
        fake_ha.delay_call_results(1.5)
        await fake_ha.set_state(MOTION_ENT, "on")
        await wait_until(lambda: ("light", "turn_off") in calls(fake_ha), timeout=TIMEOUT, message="scene call started")
        await fake_ha.set_state(BTN_ENT, ts(3), {"event_type": "Click", "event_types": CLICKS})
        await wait_runs(env, "b_press", 1)
        assert await run_count(env, "b_press") == 1




# ============================================================================ context merge in diffs
async def test_bare_id_diff_keeps_the_previous_parent(fake_ha: FakeHA, tmp_path: Path):
    """HA sends a bare id when only the id changed: user and parent are kept from the previous state."""
    async with running(fake_ha, write_scene_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await fake_ha.set_state(KITCHEN_ENT, "off", parent_id="P1")  # seeded on: "off" makes a change
        await wait_until(lambda: env.store.get_raw(KITCHEN_ENT).context_parent_id == "P1", timeout=TIMEOUT, message="P1")
        await fake_ha.set_state(KITCHEN_ENT, "on", parent_id="P1")  # new id, same parent: bare id in the diff
        await wait_until(lambda: env.store.get_raw(KITCHEN_ENT).state == "on", timeout=TIMEOUT, message="on")
        assert env.store.get_raw(KITCHEN_ENT).context_parent_id == "P1"


async def test_partial_diff_with_null_parent_clears_the_parent(fake_ha: FakeHA, tmp_path: Path):
    """HA sends {"id": new, "parent_id": null} when the parent went away: the stored parent is cleared."""
    async with running(fake_ha, write_scene_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await fake_ha.set_state(KITCHEN_ENT, "off", parent_id="P1")  # seeded on: "off" makes a change
        await wait_until(lambda: env.store.get_raw(KITCHEN_ENT).context_parent_id == "P1", timeout=TIMEOUT, message="P1")
        await fake_ha.set_state(KITCHEN_ENT, "on")  # new id, no parent
        await wait_until(lambda: env.store.get_raw(KITCHEN_ENT).state == "on", timeout=TIMEOUT, message="on")
        assert env.store.get_raw(KITCHEN_ENT).context_parent_id is None


async def test_call_started_after_a_held_press_does_not_delay_its_release(fake_ha: FakeHA, tmp_path: Path):
    """Call A (0.4 s) is in flight, a real press arrives and is held, then call C (0.9 s) starts. The press is released
    at A's completion (B dispatches while C is still in flight): a call that starts after the press cannot hold it."""
    await seed_button(fake_ha)
    async with running(fake_ha, write_scene_cfg(tmp_path), str(tmp_path / "hub.db"), ha_call_timeout=3.0) as env:
        await _two_scenes(env)  # A: motion -> kitchen off; B: press -> bed on
        await make(env, scene(sid="c_off", actions=[act(BED, "turn_off")],
                              auto_block=auto({"device": "hall.decor", "kind": "state", "to": False, "for_minutes": 0})))
        fake_ha.delay_call_results(0.4)
        await fake_ha.set_state(MOTION_ENT, "on")  # call A in flight
        await _until(lambda: ("light", "turn_off") in calls(fake_ha))
        await fake_ha.set_state(BTN_ENT, ts(4), {"event_type": "Click", "event_types": CLICKS})  # held behind A
        await asyncio.sleep(0.05)
        fake_ha.delay_call_results(0.9)
        await fake_ha.set_state(DECOR_ENT, "off")  # call C starts after the press
        await _until(lambda: calls(fake_ha).count(("light", "turn_off")) == 2)
        await _until(lambda: ("light", "turn_on") in calls(fake_ha))  # B dispatched
        inflight = [c.origin for c in env.store.origins._inflight.values()]  # origin tracker: pending calls now
        assert "auto:c_off" in inflight, f"press waited for call C (started after it): pending {inflight}"
        await wait_runs(env, "b_press", 1)


async def test_held_events_of_two_entities_release_in_arrival_order(fake_ha: FakeHA, tmp_path: Path):
    await seed_button(fake_ha)
    await asyncio.wait_for(fake_ha.set_state(BTN2_ENT, "unknown", {"event_types": CLICKS}), TIMEOUT)
    async with running(fake_ha, write_scene_cfg(tmp_path), str(tmp_path / "hub.db")) as env:
        await make(env, scene(sid="x_bed", actions=[act(BED, "turn_on")], auto_block=auto(ev_leg())))
        await make(env, scene(sid="y_decor", actions=[act("hall.decor", "turn_off")],
                              auto_block=auto({"device": BTN2, "kind": "event", "for_minutes": 0})))
        await make(env, scene(sid="a_motion", actions=[act(KITCHEN, "turn_off")],
                              auto_block=auto({"device": MOTION, "kind": "state", "to": True, "for_minutes": 0})))
        fake_ha.delay_call_results(0.4)
        await fake_ha.set_state(MOTION_ENT, "on")  # call A pending
        await _until(lambda: ("light", "turn_off") in calls(fake_ha))
        await fake_ha.set_state(BTN_ENT, ts(5), {"event_type": "Click", "event_types": CLICKS})  # first arrival
        await fake_ha.set_state(BTN2_ENT, ts(5), {"event_type": "Click", "event_types": CLICKS})  # second arrival
        await wait_runs(env, "x_bed", 1)
        await wait_runs(env, "y_decor", 1)
        order = [c for c in calls(fake_ha) if c in (("light", "turn_on"), ("switch", "turn_off"))]
        assert order == [("light", "turn_on"), ("switch", "turn_off")], order


async def _until(pred, timeout: float = TIMEOUT) -> None:
    async def loop() -> None:
        while not pred():
            await asyncio.sleep(0.01)

    await asyncio.wait_for(loop(), timeout)
