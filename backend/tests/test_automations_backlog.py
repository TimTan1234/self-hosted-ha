"""Automation backlog: ctx.wait_for, jitter_minutes, reload() / AUTOMATIONS_RELOAD, last_origin,
gen_types (alias generation) and check_rule_aliases. Built on test_automations.build_stack
(FakeHA, ManualClock, RecordingScheduler); every await has a timeout.
"""

from __future__ import annotations

import ast
import asyncio
import itertools
import os
import random
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

import app.automations.engine as engine_module
from app.automations import on_ha_trigger, on_state, on_time, rule
from app.automations.base import Rule
from app.core.state_store import EntityState
from app.tools.gen_types import check_rule_aliases
from fake_ha import FakeHA
from support import make_settings, wait_until
from test_automations import BED, BED_ENT, HVAC, HVAC_ENT, MOTION, MOTION_ENT, R, START, TIMEOUT, build_stack

BACKEND = Path(__file__).resolve().parents[1]
DEVICES = BACKEND.parent / "config" / "devices.yaml"
SHIPPED_ALIASES = BACKEND / "app" / "automations" / "aliases.py"
KITCHEN, KITCHEN_ENT = "kitchen.lights", "light.kitchen_lights"
CEILING, CEILING_ENT = "living_room.ceiling_light", "light.ceiling_lights"
_STAMP = itertools.count(1)


async def run(s, name):
    return await asyncio.wait_for(s.engine.run_manual(name), TIMEOUT)


async def change(s, entity_id: str, state: str, attrs: dict | None = None) -> None:
    """Change a device without settling: the run in flight keeps waiting unless the change ends it."""
    await s.fake.set_state(entity_id, state, attrs)
    await wait_until(lambda: s.store.get_raw(entity_id).state == state, timeout=TIMEOUT, message=f"{entity_id}={state}")


async def lights_off(s) -> None:
    """The fake seeds the kitchen and ceiling lights on; reload tests assert on them from off."""
    await s.physical(KITCHEN_ENT, "off")
    await s.physical(CEILING_ENT, "off")


async def pin_motion_before_start(fake: FakeHA) -> None:
    """FakeHA stamps last_changed with real time, but build_stack's ManualClock starts at the fixed START.
    A real-time stamp later than START - 300 s makes the shipped backyard_motion_light_off hold arm at
    startup, so the pending count then depends on today's date. Stamp the sensor an hour before START."""
    past = START.timestamp() - 3600
    await fake.set_state(MOTION_ENT, "on", last_changed=past)
    await fake.set_state(MOTION_ENT, "off", last_changed=past)


def wait_listeners(s) -> list:
    """wait_for listeners on the bus; each one is removed when its wait ends."""
    return [h for h in s.bus._subs["state_changed"] if getattr(h, "__name__", "") == "on_change"]


# ============================================================================ ctx.wait_for
async def test_wait_for_is_true_at_once_when_already_matching(fake_ha: FakeHA):
    seen: list[bool] = []

    @on_state(MOTION, to=True)
    async def waiter(ctx):
        seen.append(await ctx.wait_for(HVAC, to="heat", timeout=30))

    async with build_stack(fake_ha, [R(waiter)]) as s:
        await s.physical(HVAC_ENT, "heat", {"hvac_action": "heating"})
        res = await run(s, "waiter")
        assert res.ok is True and seen == [True]
        assert s.clock.pending == 0  # answered from the current state: no timer was armed


async def test_wait_for_is_true_when_the_value_changes_before_the_timeout(fake_ha: FakeHA):
    seen: list[bool] = []
    entered = asyncio.Event()

    @on_state(MOTION, to=True)
    async def waiter(ctx):
        entered.set()
        seen.append(await ctx.wait_for(HVAC, to="heat", timeout=30))

    async with build_stack(fake_ha, [R(waiter)]) as s:
        await s.physical(HVAC_ENT, "cool", {"hvac_action": "cooling"})
        task = asyncio.ensure_future(s.engine.run_manual("waiter"))
        await asyncio.wait_for(entered.wait(), TIMEOUT)
        assert seen == [] and not task.done()
        await s.physical(HVAC_ENT, "heat", {"hvac_action": "heating"})  # also ends the run
        res = await asyncio.wait_for(task, TIMEOUT)
        assert res.ok is True and seen == [True]
        assert s.clock.pending == 0  # the timeout timer was cancelled with the wait


async def test_wait_for_is_false_when_the_timeout_passes(fake_ha: FakeHA):
    seen: list[bool] = []
    entered = asyncio.Event()

    @on_state(MOTION, to=True)
    async def waiter(ctx):
        entered.set()
        seen.append(await ctx.wait_for(HVAC, to="heat", timeout=30))

    async with build_stack(fake_ha, [R(waiter)]) as s:
        await s.physical(HVAC_ENT, "cool", {"hvac_action": "cooling"})
        task = asyncio.ensure_future(s.engine.run_manual("waiter"))
        await asyncio.wait_for(entered.wait(), TIMEOUT)
        s.advance(29)
        assert not task.done()
        s.advance(1)
        res = await asyncio.wait_for(task, TIMEOUT)
        assert res.ok is True and seen == [False]


async def test_wait_for_attr_matches_only_the_attribute(fake_ha: FakeHA):
    seen: list[bool] = []
    entered = asyncio.Event()

    @on_state(MOTION, to=True)
    async def waiter(ctx):
        entered.set()
        seen.append(await ctx.wait_for(HVAC, attr="fan_mode", to="auto_low", timeout=30))

    async with build_stack(fake_ha, [R(waiter)]) as s:
        await s.physical(HVAC_ENT, "cool", {"fan_mode": "on_low"})
        task = asyncio.ensure_future(s.engine.run_manual("waiter"))
        await asyncio.wait_for(entered.wait(), TIMEOUT)
        await change(s, HVAC_ENT, "heat", {"fan_mode": "on_low"})  # primary value changed, attr did not match
        assert not task.done()
        await s.physical(HVAC_ENT, "heat", {"fan_mode": "auto_low"})
        res = await asyncio.wait_for(task, TIMEOUT)
        assert res.ok is True and seen == [True]


async def test_wait_time_counts_against_the_rule_timeout(fake_ha: FakeHA):
    seen: list[bool] = []

    @on_state(MOTION, to=True)
    @rule(timeout=0.3)
    async def impatient(ctx):
        seen.append(await ctx.wait_for(HVAC, to="heat", timeout=600))

    async with build_stack(fake_ha, [R(impatient)]) as s:
        res = await run(s, "impatient")  # the clock never advances: only the rule timeout can end the run
        assert res.ok is False and res.error == "timeout after 0.3s"
        assert seen == []
        assert s.clock.pending == 0 and wait_listeners(s) == []


async def test_disabling_the_rule_cancels_its_wait(fake_ha: FakeHA):
    entered = asyncio.Event()
    after: list[object] = []

    @on_state(MOTION, to=True)
    async def waiter(ctx):
        entered.set()
        after.append(await ctx.wait_for(HVAC, to="heat", timeout=600))
        after.append("body continued")

    async with build_stack(fake_ha, [R(waiter)]) as s:
        task = asyncio.ensure_future(s.engine.run_manual("waiter"))
        await asyncio.wait_for(entered.wait(), TIMEOUT)
        assert s.clock.pending == 1 and len(wait_listeners(s)) == 1
        await asyncio.wait_for(s.engine.set_enabled("waiter", False), TIMEOUT)
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, TIMEOUT)
        assert after == []
        assert s.clock.pending == 0 and wait_listeners(s) == []
        assert s.rt("waiter").tasks == set()
        await asyncio.wait_for(s.engine.wait_idle(), TIMEOUT)


async def test_engine_stop_cancels_a_wait_without_leftovers(fake_ha: FakeHA):
    entered = asyncio.Event()

    @on_state(MOTION, to=True)
    async def waiter(ctx):
        entered.set()
        await ctx.wait_for(HVAC, to="heat", timeout=600)

    async with build_stack(fake_ha, [R(waiter)]) as s:
        task = asyncio.ensure_future(s.engine.run_manual("waiter"))
        await asyncio.wait_for(entered.wait(), TIMEOUT)
        await asyncio.wait_for(s.engine.stop(), TIMEOUT)
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, TIMEOUT)
        assert s.clock.pending == 0 and wait_listeners(s) == []
        await asyncio.wait_for(s.engine.wait_idle(), TIMEOUT)


async def test_sync_snapshot_events_do_not_satisfy_a_wait(fake_ha: FakeHA):
    seen: list[bool] = []

    @on_state(MOTION, to=True)
    async def waiter(ctx):
        seen.append(await ctx.wait_for(HVAC, to="heat", timeout=30))

    async with build_stack(fake_ha, [R(waiter)]) as s:
        await s.physical(HVAC_ENT, "cool", {"hvac_action": "cooling"})
        old = s.store.get_raw(HVAC_ENT)
        heat = EntityState(HVAC_ENT, "heat", {"hvac_action": "heating"})

        task = asyncio.ensure_future(s.engine.run_manual("waiter"))
        await wait_until(lambda: s.clock.pending == 1, timeout=TIMEOUT, message="wait armed")
        s.bus.publish("state_changed", {"entity_id": HVAC_ENT, "old_state": old, "new_state": heat, "sync": True})
        assert not task.done() and seen == []  # a reconnect snapshot showing the value is not a change
        s.advance(30)
        assert (await asyncio.wait_for(task, TIMEOUT)).ok is True and seen == [False]

        # control: the same payload as a real change satisfies the wait
        task = asyncio.ensure_future(s.engine.run_manual("waiter"))
        await wait_until(lambda: s.clock.pending == 1, timeout=TIMEOUT, message="second wait armed")
        s.bus.publish("state_changed", {"entity_id": HVAC_ENT, "old_state": old, "new_state": heat})
        assert (await asyncio.wait_for(task, TIMEOUT)).ok is True and seen == [False, True]


# ============================================================================ jitter_minutes
@pytest.mark.parametrize("kind", ["at", "cron", "sun"])
async def test_jitter_delays_each_occurrence_by_a_seeded_amount(fake_ha: FakeHA, kind: str):
    calls: list[str] = []
    deco = {
        "at": on_time(at="23:30", jitter_minutes=10),
        "cron": on_time(cron="30 23 * * *", jitter_minutes=10),
        "sun": on_time(sun="sunset", jitter_minutes=10),
    }[kind]

    async def night(ctx):
        calls.append(ctx.trigger)

    fn = deco(night)
    async with build_stack(fake_ha, [R(fn)]) as s:
        s.engine.random.seed(7)
        expected = random.Random(7).uniform(0, 10) * 60
        assert 0 < expected < 600
        assert await s.engine.fire_trigger("night") is None  # delayed, not run now
        s.advance(expected - 1)
        await s.settle()
        assert calls == []
        s.advance(2)
        await s.settle()
        assert len(calls) == 1 and s.runs("night") == 1


async def test_zero_jitter_runs_at_once_and_draws_no_random_number(fake_ha: FakeHA):
    calls: list[str] = []

    @on_time(at="23:30")
    async def night(ctx):
        calls.append(ctx.trigger)

    async with build_stack(fake_ha, [R(night)]) as s:
        s.engine.random.seed(7)
        res = await s.engine.fire_trigger("night")
        assert res is not None and res.ok is True and len(calls) == 1
        assert s.clock.pending == 0 and s.rt("night").jitter_handles == set()
        assert s.engine.random.random() == random.Random(7).random()  # the generator was not used


async def test_pending_jitter_is_cancelled_by_disable(fake_ha: FakeHA):
    calls: list[str] = []

    @on_time(at="23:30", jitter_minutes=10)
    async def night(ctx):
        calls.append(ctx.trigger)

    async with build_stack(fake_ha, [R(night)]) as s:
        s.engine.random.seed(7)
        assert await s.engine.fire_trigger("night") is None
        assert s.clock.pending == 1
        await asyncio.wait_for(s.engine.set_enabled("night", False), TIMEOUT)
        assert s.clock.pending == 0
        s.advance(600)
        await s.settle()
        assert calls == []


# ============================================================================ reload()
def write_rule(path: Path, source: str) -> None:
    """Write a rule file and bump its mtime: reload() detects edits by mtime, and coarse filesystem
    clocks can give two quick writes the same value."""
    path.write_text(textwrap.dedent(source), encoding="utf-8")
    # Some Windows filesystems round mtimes to whole seconds.
    stamp = 2 * 10**18 + next(_STAMP) * 1_000_000_000
    os.utime(path, ns=(stamp, stamp))


def rule_file(decorator: str, name: str, body: str) -> str:
    return (
        "from app.automations import on_ha_trigger, on_state, on_time\n\n"
        f"{decorator}\nasync def {name}(ctx):\n" + textwrap.indent(textwrap.dedent(body), "    ")
    )


def lamp(alias: str) -> str:
    """Motion -> turn on ``alias``; rule name ``lamp``."""
    return rule_file(f'@on_state("{MOTION}", to=True)', "lamp", f'await ctx.devices["{alias}"].turn_on()\n')


async def test_reload_applies_an_edited_rule_file(fake_ha: FakeHA, tmp_path: Path):
    rules_dir = tmp_path / "rules"
    rules_dir.mkdir()
    path = rules_dir / "rl_edit.py"
    write_rule(path, lamp(KITCHEN))
    async with build_stack(fake_ha, rules=None, rules_dir=rules_dir) as s:
        await lights_off(s)
        await s.physical(MOTION_ENT, "on")
        assert s.fake.state_of(KITCHEN_ENT)["state"] == "on"
        await s.physical(KITCHEN_ENT, "off")
        await s.physical(MOTION_ENT, "off")

        write_rule(path, lamp(CEILING))
        assert await asyncio.wait_for(s.engine.reload(), TIMEOUT) == ["automations_user_rl_edit"]
        assert await asyncio.wait_for(s.engine.reload(), TIMEOUT) == []  # nothing changed since
        assert s.rt("lamp").run_count == 0  # a fresh runtime

        await s.physical(MOTION_ENT, "on")
        assert s.fake.state_of(CEILING_ENT)["state"] == "on"
        assert s.fake.state_of(KITCHEN_ENT)["state"] == "off"
        assert s.runs("lamp") == 1


async def test_reload_drops_pending_for_timers_of_the_old_module(fake_ha: FakeHA, tmp_path: Path):
    rules_dir = tmp_path / "rules"
    rules_dir.mkdir()
    path = rules_dir / "rl_timer.py"

    def cooldown(alias: str) -> str:
        return rule_file(f'@on_state("{HVAC}", to="off", for_=300)', "cooldown",
                         f'await ctx.devices["{alias}"].turn_on()\n')

    write_rule(path, cooldown(CEILING))
    await pin_motion_before_start(fake_ha)
    async with build_stack(fake_ha, rules=None, rules_dir=rules_dir) as s:
        await lights_off(s)
        await s.physical(HVAC_ENT, "cool", {"hvac_action": "cooling"})
        # starts the 300 s hold; stamped before START like pin_motion_before_start, so reload's resume reads it as elapsed
        await s.fake.set_state(HVAC_ENT, "off", {"hvac_action": "off"}, last_changed=START.timestamp() - 3600)
        await wait_until(lambda: s.store.get_raw(HVAC_ENT).state == "off", timeout=TIMEOUT, message="hvac off")
        await s.settle()
        assert s.clock.pending == 1

        write_rule(path, cooldown(KITCHEN))
        assert await asyncio.wait_for(s.engine.reload(), TIMEOUT) == ["automations_user_rl_timer"]
        assert s.clock.pending == 0
        s.advance(300)
        await s.settle()
        assert s.fake.state_of(CEILING_ENT)["state"] == "off"
        assert s.fake.state_of(KITCHEN_ENT)["state"] == "off"
        assert s.runs("cooldown") == 0


async def test_reload_replaces_scheduled_jobs(fake_ha: FakeHA, tmp_path: Path):
    rules_dir = tmp_path / "rules"
    rules_dir.mkdir()
    path = rules_dir / "rl_sched.py"

    def alarm(at: str) -> str:
        return rule_file(f'@on_time(at="{at}")', "alarm", f'await ctx.devices["{KITCHEN}"].turn_on()\n')

    write_rule(path, alarm("23:30"))
    async with build_stack(fake_ha, rules=None, rules_dir=rules_dir) as s:
        await lights_off(s)
        assert [j["summary"] for j in s.engine.scheduled_jobs() if j["rule"] == "alarm"] == ["time at 23:30"]

        write_rule(path, alarm("07:00"))
        await asyncio.wait_for(s.engine.reload(), TIMEOUT)
        jobs = [j for j in s.engine.scheduled_jobs() if j["rule"] == "alarm"]
        assert [j["summary"] for j in jobs] == ["time at 07:00"]
        assert jobs[0]["next_run"].hour == 7 and jobs[0]["next_run"].minute == 0
        assert "alarm:0" in s.scheduler.jobs

        path.unlink()  # a removed file drops its jobs and its rules
        assert await asyncio.wait_for(s.engine.reload(), TIMEOUT) == ["automations_user_rl_sched"]
        assert [j for j in s.engine.scheduled_jobs() if j["rule"] == "alarm"] == []
        assert "alarm:0" not in s.scheduler.jobs
        assert s.engine.get("alarm") is None


async def test_reload_cancels_a_wait_in_progress(fake_ha: FakeHA, tmp_path: Path):
    rules_dir = tmp_path / "rules"
    rules_dir.mkdir()
    path = rules_dir / "rl_wait.py"

    def waiter(alias: str) -> str:
        return rule_file(f'@on_state("{MOTION}", to=True)', "waiter",
                         f'await ctx.wait_for("{HVAC}", to="heat", timeout=600)\n'
                         f'await ctx.devices["{alias}"].turn_on()\n')

    write_rule(path, waiter(KITCHEN))
    await pin_motion_before_start(fake_ha)
    async with build_stack(fake_ha, rules=None, rules_dir=rules_dir) as s:
        await lights_off(s)
        old_rt = s.rt("waiter")
        await s.fake.set_state(MOTION_ENT, "on")
        await wait_until(lambda: s.clock.pending == 1, timeout=TIMEOUT, message="wait armed")

        write_rule(path, waiter(CEILING))
        assert await asyncio.wait_for(s.engine.reload(), TIMEOUT) == ["automations_user_rl_wait"]
        assert s.clock.pending == 0 and old_rt.tasks == set() and wait_listeners(s) == []

        await s.physical(HVAC_ENT, "heat", {"hvac_action": "heating"})
        await s.settle()
        assert s.fake.state_of(KITCHEN_ENT)["state"] == "off"  # the old body did not resume
        assert s.fake.state_of(CEILING_ENT)["state"] == "off"
        assert s.runs("waiter") == 0


async def test_reload_replaces_native_trigger_subscriptions(fake_ha: FakeHA, tmp_path: Path):
    rules_dir = tmp_path / "rules"
    rules_dir.mkdir()
    path = rules_dir / "rl_native.py"
    guest = {"platform": "state", "entity_id": "input_boolean.guest_mode", "to": "on"}

    def guest_rule(alias: str) -> str:
        return rule_file(f"@on_ha_trigger({guest!r})", "guest", f'await ctx.devices["{alias}"].turn_on()\n')

    write_rule(path, guest_rule(KITCHEN))
    async with build_stack(fake_ha, rules=None, rules_dir=rules_dir) as s:
        await lights_off(s)
        await wait_until(lambda: len(s.fake.active_triggers()) == 1, timeout=TIMEOUT, message="HA trigger subscribed")
        old_sid = s.fake.active_triggers()[0][0]

        write_rule(path, guest_rule(CEILING))
        await asyncio.wait_for(s.engine.reload(), TIMEOUT)
        subs = s.fake.active_triggers()
        assert len(subs) == 1 and subs[0][0] != old_sid and subs[0][1] == guest

        assert await asyncio.wait_for(s.fake.fire_trigger(guest), TIMEOUT) == 1
        await wait_until(lambda: s.runs("guest") == 1, timeout=TIMEOUT, message="guest run")
        await s.settle()
        assert s.fake.state_of(CEILING_ENT)["state"] == "on"
        assert s.fake.state_of(KITCHEN_ENT)["state"] == "off"


async def test_enabled_override_survives_reload(fake_ha: FakeHA, tmp_path: Path):
    rules_dir = tmp_path / "rules"
    rules_dir.mkdir()
    path = rules_dir / "rl_enabled.py"
    write_rule(path, lamp(KITCHEN))
    async with build_stack(fake_ha, rules=None, rules_dir=rules_dir) as s:
        await lights_off(s)
        await asyncio.wait_for(s.engine.set_enabled("lamp", False), TIMEOUT)
        write_rule(path, lamp(CEILING))
        await asyncio.wait_for(s.engine.reload(), TIMEOUT)
        assert s.rt("lamp").enabled is False
        await s.physical(MOTION_ENT, "on")
        assert s.runs("lamp") == 0 and s.fake.state_of(CEILING_ENT)["state"] == "off"

        await s.physical(MOTION_ENT, "off")
        await asyncio.wait_for(s.engine.set_enabled("lamp", True), TIMEOUT)
        write_rule(path, lamp(KITCHEN))
        await asyncio.wait_for(s.engine.reload(), TIMEOUT)
        assert s.rt("lamp").enabled is True
        await s.physical(MOTION_ENT, "on")
        assert s.runs("lamp") == 1 and s.fake.state_of(KITCHEN_ENT)["state"] == "on"


async def test_syntax_error_keeps_the_entry_and_fixing_recovers(fake_ha: FakeHA, tmp_path: Path):
    rules_dir = tmp_path / "rules"
    rules_dir.mkdir()
    bad = rules_dir / "rl_bad.py"
    good = rules_dir / "rl_good.py"
    write_rule(bad, lamp(KITCHEN))
    write_rule(good, rule_file(f'@on_state("{HVAC}", to="cool")', "cooler",
                               f'await ctx.devices["{CEILING}"].turn_on()\n'))
    async with build_stack(fake_ha, rules=None, rules_dir=rules_dir) as s:
        await lights_off(s)
        cooler_before = s.rt("cooler")

        write_rule(bad, "from app.automations import on_state\n\n@on_state(MOTION, to=True\nasync def lamp(ctx):\n    pass\n")
        assert await asyncio.wait_for(s.engine.reload(), TIMEOUT) == ["automations_user_rl_bad"]
        assert s.engine.get("lamp")["load_error"].startswith("SyntaxError")
        assert {"lamp", "cooler"} <= {entry["name"] for entry in s.engine.list()}
        assert s.engine.get("cooler")["target_aliases"] == [CEILING]
        assert s.rt("cooler") is cooler_before

        await s.physical(HVAC_ENT, "heat", {"hvac_action": "heating"})
        await s.physical(HVAC_ENT, "cool", {"hvac_action": "cooling"})
        assert s.fake.state_of(CEILING_ENT)["state"] == "on"  # the other module is unaffected
        await s.physical(MOTION_ENT, "on")
        assert s.fake.state_of(KITCHEN_ENT)["state"] == "off"  # broken rule does not run

        write_rule(bad, lamp(KITCHEN))
        assert await asyncio.wait_for(s.engine.reload(), TIMEOUT) == ["automations_user_rl_bad"]
        assert s.engine.get("lamp")["load_error"] is None
        assert s.engine.get("lamp")["target_aliases"] == [KITCHEN]
        await s.physical(MOTION_ENT, "off")
        await s.physical(MOTION_ENT, "on")
        assert s.fake.state_of(KITCHEN_ENT)["state"] == "on"


def test_automations_reload_defaults_to_off(config_dir: Path):
    assert make_settings(config_dir, "http://127.0.0.1:1").automations_reload is False


async def test_engine_without_reload_has_no_poll_task(fake_ha: FakeHA):
    async with build_stack(fake_ha, rules=()) as s:
        assert s.engine._reload_task is None


async def test_polling_picks_up_an_edited_file_when_enabled(fake_ha: FakeHA, tmp_path: Path, monkeypatch):
    monkeypatch.setattr(engine_module, "RELOAD_INTERVAL", 0.02)
    rules_dir = tmp_path / "rules"
    rules_dir.mkdir()
    path = rules_dir / "rl_poll.py"
    write_rule(path, lamp(KITCHEN))
    async with build_stack(fake_ha, rules=None, rules_dir=rules_dir, reload_enabled=True) as s:
        await lights_off(s)
        assert s.engine._reload_task is not None
        old = s.rt("lamp")
        write_rule(path, lamp(CEILING))
        await wait_until(lambda: s.engine.runtimes.get("lamp") is not old, timeout=TIMEOUT, message="poll reload")
        await s.physical(MOTION_ENT, "on")
        assert s.fake.state_of(CEILING_ENT)["state"] == "on"
        assert s.fake.state_of(KITCHEN_ENT)["state"] == "off"


# ============================================================================ last_origin
async def test_last_origin_follows_user_rule_and_physical_changes(fake_ha: FakeHA):
    seen: list[str | None] = []

    @on_state(MOTION, to=True)
    async def probe(ctx):
        seen.append(ctx.devices[BED].last_origin)

    @on_state(MOTION, to=True)
    async def lights_off(ctx):
        await ctx.devices[BED].turn_off()

    async with build_stack(fake_ha, [R(probe), R(lights_off)]) as s:
        await asyncio.wait_for(s.actions.execute(BED, "turn_on", source="user:alice"), TIMEOUT)
        await wait_until(lambda: s.store.last_origin(BED_ENT) == "user:alice", timeout=TIMEOUT, message="user origin")
        await run(s, "probe")
        assert seen == ["user:alice"]

        await run(s, "lights_off")
        await wait_until(lambda: s.store.last_origin(BED_ENT) == "rule:lights_off", timeout=TIMEOUT,
                         message="rule origin")
        await run(s, "probe")
        assert seen == ["user:alice", "rule:lights_off"]

        await s.physical(BED_ENT, "on")
        await run(s, "probe")
        assert seen == ["user:alice", "rule:lights_off", None]


# ============================================================================ gen_types / check_rule_aliases
def generate(tmp: Path, *extra: str) -> bytes:
    """Run the documented CLI (stdout returned). ``--py-out`` defaults into tmp, so the repo file is never rewritten."""
    args = [sys.executable, "-m", "app.tools.gen_types", "--devices", str(DEVICES), "--py-out", str(tmp / "unused.py"), *extra]
    proc = subprocess.run(args, cwd=BACKEND, capture_output=True, timeout=60, check=False)
    assert proc.returncode == 0, proc.stderr.decode(errors="replace")
    return proc.stdout


def test_generated_python_is_deterministic(tmp_path: Path):
    a, b = tmp_path / "a.py", tmp_path / "b.py"
    generate(tmp_path, "--py-out", str(a))
    generate(tmp_path, "--py-out", str(b))
    assert a.read_bytes() == b.read_bytes()


def test_generated_typescript_is_deterministic(tmp_path: Path):
    a, b = tmp_path / "a.ts", tmp_path / "b.ts"
    generate(tmp_path, "--ts-out", str(a))
    generate(tmp_path, "--ts-out", str(b))
    assert a.read_bytes() == b.read_bytes() and b"export type Alias" in a.read_bytes()


def test_generated_literals_are_sorted(tmp_path: Path):
    out = tmp_path / "aliases.py"
    generate(tmp_path, "--py-out", str(out))
    literals = 0
    for node in ast.parse(out.read_text(encoding="utf-8")).body:
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Subscript) and getattr(node.value.value, "id", "") == "Literal":
            elts = node.value.slice.elts if isinstance(node.value.slice, ast.Tuple) else [node.value.slice]
            values = [e.value for e in elts]
            assert values == sorted(values), node.targets[0].id
            literals += 1
    assert literals >= 2  # Alias plus the per-type literals


def test_shipped_aliases_py_matches_devices_yaml(tmp_path: Path):
    out = tmp_path / "aliases.py"
    generate(tmp_path, "--py-out", str(out))
    assert out.read_text(encoding="utf-8") == SHIPPED_ALIASES.read_text(encoding="utf-8"), \
        "stale: run `python -m app.tools.gen_types` from backend/"


def test_check_rule_aliases_flags_unknown_alias_and_passes_shipped_rules():
    @on_state("kitchen.ghost", to=True)
    async def ghost(ctx):
        pass

    assert check_rule_aliases(DEVICES, rules=[Rule.from_function(ghost)]) == {"ghost": ("kitchen.ghost",)}
    assert check_rule_aliases(DEVICES) == {}
