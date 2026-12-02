"""Automation engine, core behaviour, against FakeHA with a ManualClock.

Rules are defined inside the tests (custom, not the shipped examples). Time only moves through
``ManualClock.advance``; the only real waits are bounded polls (``wait_until``), a 0.2 s rule timeout,
and one real-APScheduler smoke test that fires a sunset trigger 2 s after it is scheduled.

Loop protection, guards, time triggers, isolation and the reconnect sync are covered here; the
shipped rules are in test_automations_shipped.py, the REST/WS/persistence layer in test_automations_api.py.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest

from app.automations import (
    condition, debounce, on_state, on_time, only_between, only_days, only_home, only_if, rule, throttle,
)
from app.automations.base import Rule
from app.automations.clock import ManualClock, RealClock
from app.automations.engine import AutomationEngine
from apscheduler.jobstores.base import JobLookupError
from app.core.actions import ActionService
from app.core.event_bus import EventBus
from app.core.ha_client import HAClient
from app.core.mapper import DeviceMapper, load_scenes
from app.core.db import Database
from app.core.state_store import StateStore
from fake_ha import VALID_TOKEN, FakeHA
from support import wait_until

REPO_CONFIG = Path(__file__).resolve().parents[2] / "config"
START = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
TIMEOUT = 5.0
MOTION = "outdoor.backyard_motion"
MOTION_ENT = "binary_sensor.movement_backyard"
DECOR = "living_room.decor_lights"
DECOR_ENT = "switch.decorative_lights"
BED = "bedroom.bed_light"
BED_ENT = "light.bed_light"
HVAC = "living_room.hvac"
HVAC_ENT = "climate.hvac"
HUM = "outdoor.humidity"  # sensor; its state ("home", "on", ...) stands in for a presence device
HUM_ENT = "sensor.outside_humidity"


async def wait_idle_or_fail(engine) -> None:
    """engine.wait_idle() bounded without cancelling: asyncio.wait_for would cancel the runs and can block on that
    cancel. A run still pending after 20 s fails the test with its await chain."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 20.0
    while engine._tasks:
        remaining = deadline - loop.time()
        if remaining <= 0:
            stuck = sorted(
                f"{t.get_coro().__qualname__} <- " + " <- ".join(f"{f.f_code.co_name}:{f.f_lineno}" for f in t.get_stack(limit=8))
                for t in engine._tasks
            )
            raise AssertionError(f"rule runs still pending after 20s: {stuck}")
        await asyncio.wait(set(engine._tasks), timeout=remaining)


class RecordingScheduler:
    """Stands in for APScheduler in ManualClock tests: records jobs, never fires them."""

    def __init__(self) -> None:
        self.running = False
        self.jobs: dict[str, dict[str, Any]] = {}

    def start(self) -> None:
        self.running = True

    def shutdown(self, wait: bool = False) -> None:
        self.running = False

    def add_job(self, func, trigger, args=None, id=None, replace_existing=False, **kw) -> None:  # noqa: A002
        self.jobs[id] = {"trigger": trigger, "args": args}

    def remove_job(self, job_id: str) -> None:
        if self.jobs.pop(job_id, None) is None:
            raise JobLookupError(job_id)


@dataclass
class Stack:
    fake: FakeHA
    store: StateStore
    bus: EventBus
    client: HAClient
    actions: ActionService
    db: Database
    engine: AutomationEngine
    clock: Any
    scheduler: Any
    events: list[dict[str, Any]] = field(default_factory=list)
    mapper: DeviceMapper | None = None

    def runs(self, name: str) -> int:
        return self.engine.runtimes[name].run_count

    def rt(self, name: str):
        return self.engine.runtimes[name]

    async def physical(self, entity_id: str, state: str, attrs: dict[str, Any] | None = None, *,
                       check=None) -> None:
        """A change made outside the backend (wall switch, HA UI): origin None."""
        await self.fake.set_state(entity_id, state, attrs)
        wanted = attrs or {}
        ok = check or (lambda st: st is not None and st.state == state
                       and all(st.attributes.get(k) == v for k, v in wanted.items()))
        await wait_until(lambda: ok(self.store.get_raw(entity_id)), timeout=TIMEOUT,
                         message=f"{entity_id} -> {state}")
        await wait_idle_or_fail(self.engine)

    async def settle(self) -> None:
        await wait_idle_or_fail(self.engine)

    def advance(self, seconds: float) -> None:
        self.clock.advance(seconds)


@asynccontextmanager
async def build_stack(fake: FakeHA, rules=(), *, scenes=None, clock=None, scheduler: str = "recording",
                      max_runs: int = 60, default_timeout: float = 5.0, **engine_kw):
    """Mapper from the repo config (its entities all exist in FakeHA), engine started BEFORE the client
    so the initial snapshot is observed by the engine (it must not fire anything).
    ``rules=None`` discovers the shipped rules; ``engine_kw`` (``rules_dir``, ``reload_enabled``) goes to the engine."""
    mapper = DeviceMapper.from_file(REPO_CONFIG / "devices.yaml")
    scene_list = load_scenes(REPO_CONFIG / "scenes.yaml", mapper) if scenes is None else scenes
    bus = EventBus()
    store = StateStore(mapper, bus)
    events: list[dict[str, Any]] = []
    bus.subscribe("state_changed", events.append)
    db = Database(":memory:")
    await db.connect()
    client = HAClient(
        fake.http_url, VALID_TOKEN, store=store, entity_ids=sorted(set(mapper.entity_ids()) | {"sun.sun"}),
        ping_interval=30.0, pong_timeout=2.0, call_timeout=3.0, connect_timeout=3.0,
        backoff_base=0.05, backoff_max=0.2, jitter=0.0,
    )
    actions = ActionService(client, mapper, db, bus, store)
    if clock is None:
        clock = ManualClock(START, tz="UTC")
    sched = RecordingScheduler() if scheduler == "recording" else None
    engine = AutomationEngine(
        store=store, mapper=mapper, actions=actions, db=db, bus=bus, scenes=scene_list,
        rules=None if rules is None else list(rules),
        timezone="UTC", clock=clock, scheduler=sched, default_timeout=default_timeout,
        max_runs_per_minute=max_runs, **engine_kw,
    )
    await engine.start()
    await client.start()
    assert await client.wait_connected(TIMEOUT), client.last_error
    await wait_until(lambda: store.synced, timeout=TIMEOUT, message="snapshot")
    stack = Stack(fake, store, bus, client, actions, db, engine, clock, engine._scheduler, events, mapper)
    try:
        yield stack
    finally:
        await engine.stop()
        await asyncio.wait_for(client.stop(), TIMEOUT)
        await db.close()


def R(fn) -> Rule:
    return Rule.from_function(fn)


def events_for(s: Stack, entity_id: str) -> list[dict[str, Any]]:
    return [e for e in s.events if e["entity_id"] == entity_id]


# ============================================================================ 1. on_state
async def test_to_true_fires_once_per_physical_change(fake_ha: FakeHA):
    seen: list[Any] = []

    @on_state(MOTION, to=True)
    async def motion_on(ctx):
        seen.append(ctx.event.new)

    async with build_stack(fake_ha, [R(motion_on)]) as s:
        await s.physical(MOTION_ENT, "on")
        assert seen == [True]
        await s.physical(MOTION_ENT, "off")  # to=True does not match
        assert seen == [True] and s.runs("motion_on") == 1


async def test_no_fire_when_compared_value_is_unchanged(fake_ha: FakeHA):
    @on_state(MOTION)
    async def any_change(ctx):
        pass

    async with build_stack(fake_ha, [R(any_change)]) as s:
        await s.physical(MOTION_ENT, "on")
        assert s.runs("any_change") == 1
        # same primary value (still on), only an attribute changes: no fire
        await s.physical(MOTION_ENT, "on", {"friendly_name": "Yard motion renamed"},
                         check=lambda st: st.attributes.get("friendly_name") == "Yard motion renamed")
        assert s.runs("any_change") == 1


async def test_from_and_to_combined_fire_only_on_that_transition(fake_ha: FakeHA):
    @on_state(MOTION, from_=False, to=True)
    async def off_to_on(ctx):
        pass

    async with build_stack(fake_ha, [R(off_to_on)]) as s:
        await s.physical(MOTION_ENT, "on")  # off -> on
        assert s.runs("off_to_on") == 1
        await s.physical(MOTION_ENT, "off")  # on -> off: not this transition
        assert s.runs("off_to_on") == 1
        await s.physical(MOTION_ENT, "on")  # off -> on again
        assert s.runs("off_to_on") == 2


async def test_predicate_and_collection_matching_on_climate_mode(fake_ha: FakeHA):
    heating: list[str] = []
    cooling_or_heat: list[str] = []

    @on_state(HVAC, to=lambda v: v == "heat")
    async def to_heat(ctx):
        heating.append(ctx.event.new)

    @on_state(HVAC, to={"heat", "cool"})
    async def to_heat_or_cool(ctx):
        cooling_or_heat.append(ctx.event.new)

    async with build_stack(fake_ha, [R(to_heat), R(to_heat_or_cool)]) as s:
        await s.physical(HVAC_ENT, "heat", {"hvac_action": "heating"})
        await s.physical(HVAC_ENT, "dry", {"hvac_action": "drying"})
        await s.physical(HVAC_ENT, "cool", {"hvac_action": "cooling"})
        assert heating == ["heat"]
        assert cooling_or_heat == ["heat", "cool"]


async def test_attr_compares_a_state_attribute(fake_ha: FakeHA):
    seen: list[Any] = []

    @on_state(HVAC, attr="fan_mode", to="auto_low")
    async def fan_auto(ctx):
        seen.append((ctx.event.old, ctx.event.new))

    async with build_stack(fake_ha, [R(fan_auto)]) as s:
        await s.physical(HVAC_ENT, "cool", {"fan_mode": "on_low"})  # not to=auto_low
        assert seen == []
        await s.physical(HVAC_ENT, "cool", {"fan_mode": "auto_low"})
        assert seen == [("on_low", "auto_low")]


async def test_initial_sync_never_fires(fake_ha: FakeHA):
    """The engine is subscribed before the client connects; the full snapshot must fire nothing."""
    @on_state(MOTION)
    async def any_change(ctx):
        pass

    @on_state(DECOR, to=False)
    async def decor_off(ctx):
        pass

    async with build_stack(fake_ha, [R(any_change), R(decor_off)]) as s:
        assert len(s.store.raw_states()) > 0  # the snapshot did arrive
        await s.settle()
        assert s.runs("any_change") == 0 and s.runs("decor_off") == 0


async def test_transitions_out_of_and_into_unavailable_never_fire(fake_ha: FakeHA):
    seen: list[str] = []

    @on_state(MOTION)
    async def any_change(ctx):
        seen.append(ctx.event.new)

    async with build_stack(fake_ha, [R(any_change)]) as s:
        await s.physical(MOTION_ENT, "on")  # off -> on: fires
        assert seen == [True]
        await s.physical(MOTION_ENT, "unavailable")  # on -> unavailable: no
        assert seen == [True]
        await s.physical(MOTION_ENT, "on")  # unavailable -> on: no (the device was unavailable)
        assert seen == [True]
        await s.physical(MOTION_ENT, "off")  # on -> off: yes again
        assert seen == [True, False]


async def test_for_fires_only_after_the_full_delay(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=False, for_=300)
    async def quiet_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(quiet_5_min)]) as s:
        await s.physical(MOTION_ENT, "on")
        await s.physical(MOTION_ENT, "off")  # timer starts (t = 0)
        s.advance(299)
        await s.settle()
        assert fired == []
        s.advance(1)  # t = 300
        await s.settle()
        assert fired == [False] and s.runs("quiet_5_min") == 1


async def test_for_is_cancelled_by_an_intermediate_change(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=False, for_=300)
    async def quiet_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(quiet_5_min)]) as s:
        await s.physical(MOTION_ENT, "on")
        await s.physical(MOTION_ENT, "off")  # timer starts
        s.advance(100)
        await s.physical(MOTION_ENT, "on")  # motion again: timer cancelled
        s.advance(1000)
        await s.settle()
        assert fired == [] and s.runs("quiet_5_min") == 0


# ============================================================================ 2. loop protection
async def test_self_toggle_runs_exactly_once_per_external_change(fake_ha: FakeHA):
    @on_state(BED)  # ignore_self=True is the default
    async def mirror(ctx):
        await ctx.devices[BED].toggle()

    async with build_stack(fake_ha, [R(mirror)]) as s:
        # external change (light goes on): the rule runs once and toggles the light back off
        await s.fake.set_state(BED_ENT, "on", {"brightness": 100})
        await wait_until(lambda: s.runs("mirror") == 1 and s.fake.state_of(BED_ENT)["state"] == "off",
                         timeout=TIMEOUT, message="one run and the toggle back")
        await s.settle()
        await asyncio.sleep(0.2)  # bounded: give a looping rule time to show itself
        await s.settle()
        assert s.runs("mirror") == 1  # the rule's own echo did not re-trigger it
        assert s.fake.state_of(BED_ENT)["state"] == "off"
        origins = [e["origin"] for e in events_for(s, BED_ENT)]
        assert "rule:mirror" in origins


async def test_ignore_origins_physical_skips_physical_changes(fake_ha: FakeHA):
    @on_state(DECOR, ignore_origins={"physical"})
    async def only_app_changes(ctx):
        pass

    async with build_stack(fake_ha, [R(only_app_changes)]) as s:
        await s.physical(DECOR_ENT, "off")  # origin None == "physical": skipped
        assert s.runs("only_app_changes") == 0
        await s.actions.execute(DECOR, "toggle", source="user:dev")  # origin user:dev: passes
        await s.settle()
        assert s.runs("only_app_changes") == 1


async def test_ignore_origins_user_pattern_skips_only_user_changes(fake_ha: FakeHA):
    @on_state(DECOR, ignore_origins={"user:*"})
    async def not_user(ctx):
        pass

    async with build_stack(fake_ha, [R(not_user)]) as s:
        await s.actions.execute(DECOR, "toggle", source="user:dev")
        await s.settle()
        assert s.runs("not_user") == 0
        await s.physical(DECOR_ENT, "on")  # physical passes this rule
        assert s.runs("not_user") == 1


async def test_rule_that_runs_a_scene_is_attributed_to_the_rule(fake_ha: FakeHA):
    @on_state(MOTION, to=True)
    async def scene_on_motion(ctx):
        await ctx.scenes.run("home")

    async with build_stack(fake_ha, [R(scene_on_motion)]) as s:
        await s.physical(HVAC_ENT, "cool", {"temperature": 21})  # make the scene's setpoint change visible
        await s.physical(MOTION_ENT, "on")
        await s.settle()
        assert s.runs("scene_on_motion") == 1
        hvac = [e for e in events_for(s, HVAC_ENT) if e["new_state"] and e["new_state"].attributes.get("temperature") == 24]
        assert hvac and hvac[-1]["origin"] == "rule:scene_on_motion"  # not scene:home
        acts = await s.db.recent_activity(50)
        assert any(a["kind"] == "action" and a["source"] == "rule:scene_on_motion" for a in acts)
        assert all(a["source"] != "scene:home" for a in acts)


async def test_ping_pong_without_protection_is_capped_by_rate_limit(fake_ha: FakeHA):
    """A toggles B's device, B toggles A's device: no ignore_origins. Measured, not asserted to be fast."""
    @on_state(DECOR)
    async def pong_a(ctx):
        await ctx.devices[BED].toggle()

    @on_state(BED)
    async def pong_b(ctx):
        await ctx.devices[DECOR].toggle()

    async with build_stack(fake_ha, [R(pong_a), R(pong_b)], default_timeout=5.0) as s:
        await s.physical(DECOR_ENT, "off")  # starts the chain
        await wait_until(lambda: s.rt("pong_a").error_count or s.rt("pong_b").error_count,
                         timeout=20, message="rate limit reached")
        await s.settle()
        a, b = s.rt("pong_a"), s.rt("pong_b")
        print(f"\nping-pong: a.run_count={a.run_count} a.error={a.error_count} a.skipped={a.skipped_count} "
              f"| b.run_count={b.run_count} b.error={b.error_count} b.skipped={b.skipped_count} "
              f"| last_error={a.last_error or b.last_error!r}")
        assert a.error_count + b.error_count >= 1
        acts = await s.db.recent_activity(200)
        assert any(x["kind"] == "automation" and x["ok"] is False and "rate limit" in (x["message"] or "")
                   for x in acts), "the rate-limit error must reach the activity log"
        assert a.run_count <= 61 and b.run_count <= 61  # at most the cap (+ the one recorded error run)
        assert a.run_count + b.run_count >= 60  # the loop really ran up to the cap before stopping


async def test_ping_pong_cut_by_ignore_origins_runs_once(fake_ha: FakeHA):
    @on_state(DECOR, ignore_origins={"rule:*"})
    async def chain_a(ctx):
        await ctx.devices[BED].toggle()

    @on_state(BED, ignore_origins={"rule:*"})
    async def chain_b(ctx):
        await ctx.devices[DECOR].toggle()

    async with build_stack(fake_ha, [R(chain_a), R(chain_b)]) as s:
        await s.physical(DECOR_ENT, "off")
        await wait_until(lambda: s.runs("chain_a") == 1, timeout=TIMEOUT, message="A ran")
        await s.settle()
        await asyncio.sleep(0.2)
        await s.settle()
        assert s.runs("chain_a") == 1 and s.runs("chain_b") == 0  # B never sees a non-rule origin


# ============================================================================ 3. guards
async def test_debounce_collapses_a_burst_into_one_trailing_run(fake_ha: FakeHA):
    seen: list[Any] = []

    @on_state(MOTION)
    @debounce(10)
    async def settle_then_act(ctx):
        seen.append(ctx.event.new)

    async with build_stack(fake_ha, [R(settle_then_act)]) as s:
        await s.physical(MOTION_ENT, "on")
        s.advance(2)
        await s.physical(MOTION_ENT, "off")
        s.advance(2)
        await s.physical(MOTION_ENT, "on")
        s.advance(9)  # 9 s after the last trigger: not yet
        await s.settle()
        assert s.runs("settle_then_act") == 0
        s.advance(1)  # exactly 10 s after the last trigger
        await s.settle()
        assert s.runs("settle_then_act") == 1
        assert seen == [True]  # the event is the last change of the burst


async def test_throttle_allows_the_leading_run_then_blocks(fake_ha: FakeHA):
    @on_state(MOTION)
    @throttle(60)
    async def at_most_once_a_minute(ctx):
        pass

    async with build_stack(fake_ha, [R(at_most_once_a_minute)]) as s:
        await s.physical(MOTION_ENT, "on")  # leading run
        await s.physical(MOTION_ENT, "off")  # blocked
        await s.physical(MOTION_ENT, "on")  # blocked
        r = s.rt("at_most_once_a_minute")
        assert (r.run_count, r.skipped_count) == (1, 2)
        s.advance(61)
        await s.physical(MOTION_ENT, "off")  # a minute later: allowed again
        assert (r.run_count, r.skipped_count) == (2, 2)


async def test_condition_false_increments_skipped_count(fake_ha: FakeHA):
    @on_state(MOTION)
    @condition(lambda ctx: False)
    async def never(ctx):
        raise AssertionError("must not run")

    async with build_stack(fake_ha, [R(never)]) as s:
        await s.physical(MOTION_ENT, "on")
        await s.settle()
        r = s.rt("never")
        assert r.run_count == 0 and r.skipped_count == 1 and r.error_count == 0


# ============================================================================ 4. time triggers
async def test_at_time_is_scheduled_and_fires_through_fire_trigger(fake_ha: FakeHA):
    calls: list[str] = []

    @on_time(at="23:30")
    async def night(ctx):
        calls.append(ctx.trigger)

    async with build_stack(fake_ha, [R(night)]) as s:
        jobs = {(j["rule"], j["index"]): j for j in s.engine.scheduled_jobs()}
        assert jobs[("night", 0)]["next_run"] == datetime(2026, 12, 2, 23, 30, tzinfo=timezone.utc)
        assert jobs[("night", 0)]["kind"] == "cron"
        res = await s.engine.fire_trigger("night")
        assert res is not None and res.ok is True
        assert calls and calls[0].startswith("time at 23:30")


async def test_days_weekdays_and_weekend_filter(fake_ha: FakeHA):
    saturday = datetime(2026, 12, 5, 7, 0, tzinfo=timezone.utc)
    monday = datetime(2026, 12, 7, 7, 0, tzinfo=timezone.utc)
    assert saturday.weekday() == 5 and monday.weekday() == 0

    @on_time(at="07:00", days="weekdays")
    async def workday_alarm(ctx):
        pass

    @on_time(at="07:00", days="weekend")
    async def weekend_lie_in(ctx):
        pass

    clock = ManualClock(saturday, tz="UTC")
    async with build_stack(fake_ha, [R(workday_alarm), R(weekend_lie_in)], clock=clock) as s:
        assert await s.engine.fire_trigger("workday_alarm") is None  # Saturday: filtered out
        assert (await s.engine.fire_trigger("weekend_lie_in")).ok is True
        s.clock.set(monday)
        assert (await s.engine.fire_trigger("workday_alarm")).ok is True
        assert await s.engine.fire_trigger("weekend_lie_in") is None  # Monday: weekend only


async def test_cron_is_registered_with_the_next_fire_time(fake_ha: FakeHA):
    @on_time(cron="*/5 * * * *")
    async def every_five(ctx):
        pass

    clock = ManualClock(datetime(2026, 12, 2, 12, 1, tzinfo=timezone.utc), tz="UTC")
    async with build_stack(fake_ha, [R(every_five)], clock=clock) as s:
        job = s.engine.scheduled_jobs()[0]
        assert job["kind"] == "cron" and job["summary"] == "time cron '*/5 * * * *'"
        assert job["next_run"] == datetime(2026, 12, 2, 12, 5, tzinfo=timezone.utc)
        assert "every_five:0" in s.scheduler.jobs


async def test_sun_trigger_fires_fifteen_minutes_before_next_setting(fake_ha: FakeHA):
    @on_time(sun="sunset", offset_minutes=-15)
    async def before_sunset(ctx):
        pass

    async with build_stack(fake_ha, [R(before_sunset)]) as s:
        setting = START + timedelta(hours=6)  # 18:00 UTC
        await s.fake.set_state("sun.sun", "above_horizon", {"next_setting": setting.isoformat()})
        await wait_until(lambda: any(j["rule"] == "before_sunset" for j in s.engine.scheduled_jobs()),
                         timeout=TIMEOUT, message="sun job")
        job = next(j for j in s.engine.scheduled_jobs() if j["rule"] == "before_sunset")
        assert job["kind"] == "sun" and job["next_run"] == setting - timedelta(minutes=15)
        assert job["summary"] == "time sunset -15min"


async def test_sun_trigger_reschedules_when_sun_entity_changes(fake_ha: FakeHA):
    @on_time(sun="sunset", offset_minutes=-15)
    async def before_sunset(ctx):
        pass

    async with build_stack(fake_ha, [R(before_sunset)]) as s:
        first = START + timedelta(hours=6)
        await s.fake.set_state("sun.sun", "above_horizon", {"next_setting": first.isoformat()})
        await wait_until(lambda: any(j["next_run"] == first - timedelta(minutes=15)
                                     for j in s.engine.scheduled_jobs() if j["rule"] == "before_sunset"),
                         timeout=TIMEOUT, message="first sun job")
        later = first + timedelta(minutes=40)  # e.g. HA moved the sunset (different day / correction)
        await s.fake.set_state("sun.sun", "above_horizon", {"next_setting": later.isoformat()})
        await wait_until(lambda: any(j["next_run"] == later - timedelta(minutes=15)
                                     for j in s.engine.scheduled_jobs() if j["rule"] == "before_sunset"),
                         timeout=TIMEOUT, message="rescheduled sun job")
        assert sum(1 for j in s.engine.scheduled_jobs() if j["rule"] == "before_sunset") == 1


async def test_sun_time_already_past_is_skipped_not_replayed(fake_ha: FakeHA):
    fired: list[int] = []

    @on_time(sun="sunset", offset_minutes=-15)
    async def before_sunset(ctx):
        fired.append(1)

    async with build_stack(fake_ha, [R(before_sunset)]) as s:
        past = START - timedelta(hours=3)  # sunset was three hours ago (backend restarted late)
        await s.fake.set_state("sun.sun", "below_horizon", {"next_setting": past.isoformat()})
        await s.settle()
        assert not any(j["rule"] == "before_sunset" for j in s.engine.scheduled_jobs())
        assert s.runs("before_sunset") == 0 and fired == []


# ============================================================================ 5. isolation
async def test_a_raising_rule_does_not_affect_other_rules(fake_ha: FakeHA):
    ok_calls: list[int] = []

    @on_state(MOTION, to=True)
    async def boom(ctx):
        raise RuntimeError("kaboom")

    @on_state(MOTION, to=True)
    async def fine(ctx):
        ok_calls.append(1)

    async with build_stack(fake_ha, [R(boom), R(fine)]) as s:
        await s.physical(MOTION_ENT, "on")
        boom_rt, fine_rt = s.rt("boom"), s.rt("fine")
        assert boom_rt.error_count == 1 and boom_rt.last_result == "error"
        assert boom_rt.last_error == "RuntimeError: kaboom"
        assert fine_rt.error_count == 0 and fine_rt.last_result == "ok" and ok_calls == [1]
        acts = await s.db.recent_activity(20)
        assert any(a["kind"] == "automation" and a["source"] == "rule:boom" and a["ok"] is False for a in acts)


async def test_timeout_fails_only_that_run(fake_ha: FakeHA):
    @on_state(MOTION, to=True)
    @rule(timeout=0.2)
    async def slow(ctx):
        await asyncio.sleep(5)  # cut by the rule's 0.2 s timeout

    ok: list[int] = []

    @on_state(MOTION, to=True)
    async def quick(ctx):
        ok.append(1)

    async with build_stack(fake_ha, [R(slow), R(quick)]) as s:
        await s.physical(MOTION_ENT, "on")
        assert s.rt("slow").last_error == "timeout after 0.2s" and s.rt("slow").error_count == 1
        assert ok == [1] and s.rt("quick").error_count == 0


async def test_failing_call_service_marks_the_run_as_error(fake_ha: FakeHA):
    @on_state(MOTION, to=True)
    async def needs_the_lamp(ctx):
        await ctx.devices[DECOR].turn_off()

    async with build_stack(fake_ha, [R(needs_the_lamp)]) as s:
        fake_ha.fail_call_service("bulb is unplugged", code="home_assistant_error", times=1)
        await s.physical(MOTION_ENT, "on")
        r = s.rt("needs_the_lamp")
        assert r.error_count == 1 and r.last_result == "error"
        assert "ActionFailed" in r.last_error and "bulb is unplugged" in r.last_error
        assert fake_ha.state_of(DECOR_ENT)["state"] == "on"  # HA changed nothing
        acts = await s.db.recent_activity(20)
        assert any(a["kind"] == "automation" and a["ok"] is False for a in acts)


async def test_disabled_rule_does_not_run_and_enable_restores_it(fake_ha: FakeHA):
    @on_state(MOTION, to=True)
    async def motion_light(ctx):
        pass

    async with build_stack(fake_ha, [R(motion_light)]) as s:
        await s.engine.set_enabled("motion_light", False)
        await s.physical(MOTION_ENT, "on")
        assert s.runs("motion_light") == 0
        await s.engine.set_enabled("motion_light", True)
        await s.physical(MOTION_ENT, "off")
        await s.physical(MOTION_ENT, "on")
        assert s.runs("motion_light") == 1


# ============================================================================ 6. reconnect and real clock
async def test_reconnect_snapshot_does_not_fire_per_readme(fake_ha: FakeHA):
    """README: 'the initial sync after (re)connect never fires'. Here a change happens while the
    backend is disconnected, so the reconnect snapshot carries it. Observed behaviour is reported."""
    seen: list[Any] = []

    @on_state(MOTION, to=True)
    async def on_motion(ctx):
        seen.append(ctx.event.new)

    async with build_stack(fake_ha, [R(on_motion)]) as s:
        await fake_ha.drop_all_connections()
        await wait_until(lambda: not s.store.ha_connected, timeout=TIMEOUT, message="disconnect seen")
        await fake_ha.set_state(MOTION_ENT, "on")  # changed while the backend is blind
        await wait_until(lambda: s.store.ha_connected, timeout=10, message="reconnect")
        await wait_until(lambda: s.store.get_raw(MOTION_ENT) is not None and s.store.get_raw(MOTION_ENT).state == "on",
                         timeout=TIMEOUT, message="reconnect snapshot applied")
        await s.settle()
        print(f"\nreconnect: on_motion runs={s.runs('on_motion')} seen={seen}")
        assert s.runs("on_motion") == 0, "README says the (re)connect sync never fires"


async def test_last_error_keeps_the_rate_limit_message(fake_ha: FakeHA):
    @on_state(DECOR)
    async def pong_a(ctx):
        await ctx.devices[BED].toggle()

    @on_state(BED)
    async def pong_b(ctx):
        await ctx.devices[DECOR].toggle()

    async with build_stack(fake_ha, [R(pong_a), R(pong_b)]) as s:
        await s.physical(DECOR_ENT, "off")
        await wait_until(lambda: s.rt("pong_a").error_count, timeout=20, message="rate limit")
        await s.settle()
        assert "rate limit" in (s.rt("pong_a").last_error or "")


async def test_real_scheduler_fires_a_sun_trigger_within_seconds(fake_ha: FakeHA):
    """Smoke test with the REAL clock and APScheduler (sun triggers are DateTrigger jobs, to the second)."""
    fired: list[datetime] = []

    @on_time(sun="sunset", offset_minutes=0)
    async def at_sunset_now(ctx):
        fired.append(datetime.now(timezone.utc))

    async with build_stack(fake_ha, [R(at_sunset_now)], clock=RealClock("UTC"), scheduler="real") as s:
        target = datetime.now(timezone.utc) + timedelta(seconds=2)
        await s.fake.set_state("sun.sun", "above_horizon", {"next_setting": target.isoformat()})
        await wait_until(lambda: bool(fired), timeout=8, message="real scheduler firing")
        await s.settle()
        lateness = (fired[0] - target).total_seconds()
        print(f"\nreal scheduler: target={target.isoformat()} fired_at={fired[0].isoformat()} late_by={lateness:.3f}s")
        assert -0.5 <= lateness <= 3.0
        assert s.runs("at_sunset_now") == 1


async def test_off_rule_can_turn_off_only_what_it_turned_on(fake_ha: FakeHA):
    """Design check with the current DSL (no app change): a companion rule records, from the origin of
    the decorative-light change, whether the rule itself switched the light on. The off-rule then acts
    only on lights it owns. A user's or a wall switch's 'on' is not owned."""
    owned: dict[str, bool] = {}

    @on_state(MOTION, to=True)
    async def motion_on_owned(ctx):
        await ctx.devices[DECOR].turn_on()

    @on_state(DECOR, to=True)
    async def remember_on(ctx):
        owned[DECOR] = ctx.event.origin == "rule:motion_on_owned"

    @on_state(DECOR, to=False)
    async def forget_on(ctx):
        owned[DECOR] = False

    @on_state(MOTION, to=False, for_=300)
    async def quiet_off_owned(ctx):
        if owned.pop(DECOR, False) and ctx.devices[DECOR].on:
            await ctx.devices[DECOR].turn_off()

    rules = [R(motion_on_owned), R(remember_on), R(forget_on), R(quiet_off_owned)]
    async with build_stack(fake_ha, rules) as s:
        # 1. the rule switched the light on -> it turns it off after the quiet period
        await s.physical(DECOR_ENT, "off")
        await s.physical(MOTION_ENT, "on")
        await s.physical(MOTION_ENT, "off")
        s.advance(300)
        await wait_until(lambda: s.fake.state_of(DECOR_ENT)["state"] == "off", timeout=TIMEOUT, message="owned off")
        await s.settle()
        # 2. the user switched the light on -> not owned -> stays on
        await s.actions.execute(DECOR, "turn_on", source="user:dev")
        await s.settle()
        await s.physical(MOTION_ENT, "on")
        await s.physical(MOTION_ENT, "off")
        s.advance(300)
        await s.settle()
        assert s.fake.state_of(DECOR_ENT)["state"] == "on"
        # 3. a wall switch turned it on (origin None): also not owned
        await s.physical(DECOR_ENT, "off")
        await s.physical(DECOR_ENT, "on")
        await s.settle()
        await s.physical(MOTION_ENT, "on")
        await s.physical(MOTION_ENT, "off")
        s.advance(300)
        await s.settle()
        assert s.fake.state_of(DECOR_ENT)["state"] == "on"


# ============================================================================ 7. ctx snapshot and runs
async def test_rate_limit_notice_is_not_counted_as_a_run(fake_ha: FakeHA):
    @on_state(DECOR)
    async def pong_a(ctx):
        await ctx.devices[BED].toggle()

    @on_state(BED)
    async def pong_b(ctx):
        await ctx.devices[DECOR].toggle()

    async with build_stack(fake_ha, [R(pong_a), R(pong_b)]) as s:
        await s.physical(DECOR_ENT, "off")
        await wait_until(lambda: s.rt("pong_a").error_count, timeout=20, message="rate limit")
        await s.settle()
        a = s.rt("pong_a")
        assert (a.run_count, a.error_count) == (60, 1)  # the 61st attempt is the notice, not a run
        assert s.rt("pong_b").error_count == 0


async def test_in_flight_error_after_the_limit_keeps_the_limit_message(fake_ha: FakeHA):
    started = asyncio.Event()

    @on_state(MOTION)
    async def slow_fail(ctx):
        started.set()
        await asyncio.sleep(0.2)
        raise RuntimeError("boom")

    async with build_stack(fake_ha, [R(slow_fail)], max_runs=1) as s:
        await s.fake.set_state(MOTION_ENT, "on")  # run 1 in flight
        await asyncio.wait_for(started.wait(), TIMEOUT)
        await s.fake.set_state(MOTION_ENT, "off")  # run 2: over the cap of 1 run/min
        await wait_until(lambda: s.rt("slow_fail").error_count == 1, timeout=TIMEOUT, message="rate limit notice")
        await s.settle()  # run 1 raises now
        r = s.rt("slow_fail")
        assert r.error_count == 2 and r.run_count == 1
        assert r.last_error.startswith("rate limit exceeded")


async def test_device_snapshot_is_stable_during_a_run_until_refresh(fake_ha: FakeHA):
    seen: list[Any] = []
    entered, gate = asyncio.Event(), asyncio.Event()

    @on_state(MOTION, to=True)
    async def read_three_times(ctx):
        seen.append(ctx.devices[HVAC].target_temp)
        entered.set()
        await asyncio.wait_for(gate.wait(), TIMEOUT)
        seen.append(ctx.devices[HVAC].target_temp)  # snapshot: trigger-time value
        ctx.refresh()
        seen.append(ctx.devices[HVAC].target_temp)  # re-read: current value

    async with build_stack(fake_ha, [R(read_three_times)]) as s:
        await s.fake.set_state(MOTION_ENT, "on")
        await asyncio.wait_for(entered.wait(), TIMEOUT)
        await s.fake.set_state(HVAC_ENT, "cool", {"temperature": 22})
        await wait_until(lambda: s.store.device_state(HVAC)["target_temp"] == 22, timeout=TIMEOUT, message="hvac 22")
        gate.set()
        await s.settle()
        assert seen == [21, 21, 22]


async def test_device_view_nested_edits_stay_inside_one_run(fake_ha: FakeHA):
    seen: list[Any] = []

    @on_state(MOTION, to=True)
    async def mutate(ctx):
        ctx.devices[HVAC].state["modes"].append("bogus")  # nested list: shared with this run's snapshot only
        ctx.devices[HVAC].state["target_temp"] = 99  # top level: edits a copy

    @on_state(MOTION, to=False)
    async def read(ctx):
        seen.append((list(ctx.devices[HVAC].state["modes"]), ctx.devices[HVAC].target_temp))

    async with build_stack(fake_ha, [R(mutate), R(read)]) as s:
        original = list(s.store.device_state(HVAC)["modes"])
        await s.physical(MOTION_ENT, "on")
        await s.physical(MOTION_ENT, "off")
        assert seen == [(original, 21)]
        assert s.store.device_state(HVAC)["modes"] == original


async def test_failing_condition_is_an_error_but_not_a_run(fake_ha: FakeHA):
    @on_state(MOTION)
    @condition(lambda ctx: 1 / 0)
    async def guarded(ctx):
        raise AssertionError("body must not run")

    async with build_stack(fake_ha, [R(guarded)]) as s:
        await s.physical(MOTION_ENT, "on")
        r = s.rt("guarded")
        assert r.run_count == 0 and r.error_count == 1
        assert r.last_error.startswith("condition failed: ZeroDivisionError")


async def test_rule_disabled_during_async_condition_does_not_run_body(fake_ha: FakeHA):
    entered, gate = asyncio.Event(), asyncio.Event()
    calls: list[int] = []

    async def slow_guard(ctx):
        entered.set()
        await asyncio.wait_for(gate.wait(), TIMEOUT)
        return True

    @on_state(MOTION)
    @condition(slow_guard)
    async def body(ctx):
        calls.append(1)

    async with build_stack(fake_ha, [R(body)]) as s:
        await s.fake.set_state(MOTION_ENT, "on")
        await asyncio.wait_for(entered.wait(), TIMEOUT)
        await s.engine.set_enabled("body", False)
        gate.set()
        await s.settle()
        assert calls == [] and s.runs("body") == 0


# ============================================================================ 8. on_state attr
async def test_on_state_attr_must_be_a_business_key(fake_ha: FakeHA):
    seen: list[Any] = []

    @on_state(HVAC, attr="temperature")  # HA name, not the business key
    async def ha_name(ctx):
        pass

    @on_state(HVAC, attr="")
    async def empty_attr(ctx):
        pass

    @on_state(HVAC, attr="target_temp")
    async def setpoint(ctx):
        seen.append(ctx.event.new)

    async with build_stack(fake_ha, [R(ha_name), R(empty_attr), R(setpoint)]) as s:
        assert "unknown attr 'temperature'" in s.rt("ha_name").load_error
        assert "target_temp" in s.rt("ha_name").load_error
        assert "unknown attr ''" in s.rt("empty_attr").load_error
        assert s.rt("setpoint").load_error is None
        await s.physical(HVAC_ENT, "cool", {"temperature": 22})
        assert seen == [22] and s.runs("setpoint") == 1


# ============================================================================ 9. for_ at startup and reconnect
def ts(offset: float) -> float:
    """Epoch seconds of START + offset: FakeHA last_changed on the ManualClock time base."""
    return (START + timedelta(seconds=offset)).timestamp()


async def set_at(s: Stack, entity_id: str, state: str, offset: float = 0.0, attrs=None) -> None:
    """Physical change whose HA last_changed is START + offset (the ManualClock time base)."""
    await s.fake.set_state(entity_id, state, attrs, last_changed=ts(offset))
    await wait_until(lambda: s.store.get_raw(entity_id).state == state, timeout=TIMEOUT, message=f"{entity_id} -> {state}")
    await s.settle()


async def disconnect(s: Stack) -> int:
    """Drop the HA socket. Returns the event mark for reconnect()."""
    mark = len(s.events)
    await s.fake.drop_all_connections()
    await wait_until(lambda: not s.store.ha_connected, timeout=TIMEOUT, message="disconnect seen")
    return mark


async def reconnect(s: Stack, mark: int, entity_id: str) -> None:
    """Wait until the reconnect snapshot reached the engine, then settle."""
    await wait_until(lambda: s.store.ha_connected, timeout=10, message="reconnect")
    await wait_until(lambda: any(e["entity_id"] == entity_id and e["sync"] for e in s.events[mark:]),
                     timeout=TIMEOUT, message=f"reconnect snapshot for {entity_id}")
    await s.settle()


async def test_for_resumes_remaining_time_at_startup(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=True, for_=300)
    async def held_5_min(ctx):
        fired.append(ctx.event.new)

    await fake_ha.set_state(MOTION_ENT, "on", last_changed=ts(-100))  # on for 100 s already
    async with build_stack(fake_ha, [R(held_5_min)]) as s:
        s.advance(199)
        await s.settle()
        assert fired == []
        s.advance(1)
        await s.settle()
        assert fired == [True] and s.runs("held_5_min") == 1


async def test_for_elapsed_at_startup_does_not_fire(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=True, for_=300)
    async def held_5_min(ctx):
        fired.append(ctx.event.new)

    await fake_ha.set_state(MOTION_ENT, "on", last_changed=ts(-1000))
    async with build_stack(fake_ha, [R(held_5_min)]) as s:
        s.advance(10_000)
        await s.settle()
        assert fired == [] and s.runs("held_5_min") == 0


async def test_for_value_changed_while_disconnected_fires_once_on_reconnect(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=True, for_=300)
    async def held_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(held_5_min)]) as s:
        mark = await disconnect(s)
        await fake_ha.set_state(MOTION_ENT, "on", last_changed=ts(-400))  # on since 400 s ago, while blind
        await reconnect(s, mark, MOTION_ENT)
        assert fired == [True] and s.runs("held_5_min") == 1  # fires at once: the deadline has passed
        s.advance(1000)
        await s.settle()
        assert s.runs("held_5_min") == 1


async def test_for_reconnect_with_unchanged_value_keeps_the_original_deadline(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=True, for_=300)
    async def held_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(held_5_min)]) as s:
        await set_at(s, MOTION_ENT, "on", 0)  # timer runs to t = 300
        mark = await disconnect(s)
        await reconnect(s, mark, MOTION_ENT)  # same value: timer not restarted
        s.advance(299)
        await s.settle()
        assert fired == []
        s.advance(1)
        await s.settle()
        assert fired == [True] and s.runs("held_5_min") == 1


async def test_for_reconnect_with_other_value_cancels_the_timer(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=True, for_=300)
    async def held_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(held_5_min)]) as s:
        await set_at(s, MOTION_ENT, "on", 0)
        mark = await disconnect(s)
        await fake_ha.set_state(MOTION_ENT, "off")
        await reconnect(s, mark, MOTION_ENT)
        s.advance(1000)
        await s.settle()
        assert fired == [] and s.runs("held_5_min") == 0


async def test_for_from_to_timer_is_cancelled_by_a_snapshot_showing_the_old_value(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, from_=False, to=True, for_=300)
    async def off_to_on_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(off_to_on_5_min)]) as s:
        await set_at(s, MOTION_ENT, "on", 0)  # off -> on: timer starts
        mark = await disconnect(s)
        await fake_ha.set_state(MOTION_ENT, "off")
        await reconnect(s, mark, MOTION_ENT)  # snapshot shows the old value: timer cancelled
        s.advance(1000)
        await s.settle()
        assert fired == [] and s.runs("off_to_on_5_min") == 0


async def test_for_timer_is_cancelled_when_the_entity_is_removed(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=True, for_=300)
    async def held_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(held_5_min)]) as s:
        await set_at(s, MOTION_ENT, "on", 0)
        await s.fake.remove_state(MOTION_ENT)
        await wait_until(lambda: s.store.get_raw(MOTION_ENT) is None, timeout=TIMEOUT, message="entity removed")
        await s.settle()
        s.advance(1000)
        await s.settle()
        assert fired == [] and s.runs("held_5_min") == 0


async def test_for_expiry_rechecks_the_current_value(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=True, for_=300)
    async def held_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(held_5_min)]) as s:
        await set_at(s, MOTION_ENT, "on", 0)
        s.engine._unsub()  # the engine misses the change event; the store still updates
        s.engine._unsub = None
        await s.fake.set_state(MOTION_ENT, "off")
        await wait_until(lambda: s.store.get_raw(MOTION_ENT).state == "off", timeout=TIMEOUT, message="store off")
        s.advance(300)  # the timer expires and sees the store value
        await s.settle()
        assert fired == [] and s.runs("held_5_min") == 0


async def test_for_expired_while_disconnected_value_changed_does_not_fire(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=True, for_=300)
    async def held_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(held_5_min)]) as s:
        await set_at(s, MOTION_ENT, "on", 0)
        mark = await disconnect(s)
        s.advance(300)  # expires while blind
        await fake_ha.set_state(MOTION_ENT, "off")
        await reconnect(s, mark, MOTION_ENT)
        s.advance(1000)
        await s.settle()
        assert fired == [] and s.runs("held_5_min") == 0


async def test_for_expired_while_disconnected_fires_once_on_unchanged_reconnect(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=True, for_=300)
    async def held_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(held_5_min)]) as s:
        await set_at(s, MOTION_ENT, "on", 0)
        mark = await disconnect(s)
        s.advance(300)  # expires while blind; value stays on
        await reconnect(s, mark, MOTION_ENT)
        s.advance(1000)
        await s.settle()
        assert fired == [True] and s.runs("held_5_min") == 1


async def test_for_enabled_while_disconnected_starts_timer_on_reconnect(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(MOTION, to=True, for_=300)
    async def held_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(held_5_min)]) as s:
        await s.engine.set_enabled("held_5_min", False)
        await set_at(s, MOTION_ENT, "on", 0)  # disabled: no timer
        mark = await disconnect(s)
        await s.engine.set_enabled("held_5_min", True)
        await reconnect(s, mark, MOTION_ENT)  # unchanged value, 300 s remaining: timer starts
        assert fired == []
        s.advance(299)
        await s.settle()
        assert fired == []
        s.advance(1)
        await s.settle()
        assert fired == [True]


async def test_attr_for_is_a_fresh_hold_on_reconnect(fake_ha: FakeHA):
    fired: list[Any] = []

    @on_state(HVAC, attr="fan_mode", to="auto_low", for_=300)
    async def fan_auto_5_min(ctx):
        fired.append(ctx.event.new)

    async with build_stack(fake_ha, [R(fan_auto_5_min)]) as s:
        await s.physical(HVAC_ENT, "cool", {"fan_mode": "on_low"})
        mark = await disconnect(s)
        await s.fake.set_state(HVAC_ENT, "cool", {"fan_mode": "auto_low"}, last_changed=ts(-400))
        await reconnect(s, mark, HVAC_ENT)
        assert fired == []  # attr rules do not resume from last_changed: a full 300 s hold starts now
        s.advance(299)
        await s.settle()
        assert fired == []
        s.advance(1)
        await s.settle()
        assert fired == ["auto_low"]


# ============================================================================ 10. constraints
async def test_only_between_crosses_midnight(fake_ha: FakeHA):
    @on_state(MOTION)
    @only_between("22:00", "06:00")
    async def night_only(ctx):
        await ctx.devices[DECOR].turn_on()

    clock = ManualClock(datetime(2026, 12, 2, 23, 0, tzinfo=timezone.utc), tz="UTC")
    async with build_stack(fake_ha, [R(night_only)], clock=clock) as s:
        await s.physical(MOTION_ENT, "on")  # 23:00 inside
        s.clock.set(datetime(2026, 12, 3, 5, 0, tzinfo=timezone.utc))
        await s.physical(MOTION_ENT, "off")  # 05:00 inside
        assert s.runs("night_only") == 2
        s.clock.set(datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc))
        calls = len(s.fake.received_messages("call_service"))
        await s.physical(MOTION_ENT, "on")  # 12:00 outside: skipped, no action
        r = s.rt("night_only")
        assert (r.run_count, r.skipped_count) == (2, 1)
        assert len(s.fake.received_messages("call_service")) == calls


async def test_only_between_sun_offsets_and_unknown_sun(fake_ha: FakeHA):
    @on_state(MOTION)
    @only_between("sunset-30", "23:00")
    async def evening(ctx):
        pass

    clock = ManualClock(datetime(2026, 12, 2, 17, 0, tzinfo=timezone.utc), tz="UTC")
    async with build_stack(fake_ha, [R(evening)], clock=clock) as s:
        setting = START + timedelta(hours=6)  # sunset 18:00, window opens 17:30
        await s.fake.set_state("sun.sun", "above_horizon", {"next_setting": setting.isoformat()})
        await wait_until(lambda: s.store.get_raw("sun.sun").attributes.get("next_setting") == setting.isoformat(),
                         timeout=TIMEOUT, message="sun set")
        await s.physical(MOTION_ENT, "on")  # 17:00: before sunset-30
        assert s.runs("evening") == 0 and s.rt("evening").skipped_count == 1
        s.clock.set(datetime(2026, 12, 2, 17, 45, tzinfo=timezone.utc))
        await s.physical(MOTION_ENT, "off")  # 17:45: inside
        assert s.runs("evening") == 1
        await s.fake.remove_state("sun.sun")
        await wait_until(lambda: s.store.get_raw("sun.sun") is None, timeout=TIMEOUT, message="sun removed")
        await s.physical(MOTION_ENT, "on")  # sun unknown: constraint false
        assert s.runs("evening") == 1 and s.rt("evening").skipped_count == 2


async def test_only_between_sunrise_offset_applies_to_the_instant(fake_ha: FakeHA):
    @on_state(MOTION)
    @only_between("sunrise-30", "08:00")
    async def dawn(ctx):
        pass

    # Kuala Lumpur is UTC+8: sunrise 07:00 local = 23:00 UTC; window opens 06:30 local = 22:30 UTC.
    clock = ManualClock(datetime(2026, 12, 2, 22, 0, tzinfo=timezone.utc), tz="Asia/Kuala_Lumpur")
    async with build_stack(fake_ha, [R(dawn)], clock=clock) as s:
        await s.fake.set_state("sun.sun", "below_horizon", {"next_rising": "2026-12-02T23:00:00+00:00"})
        await wait_until(lambda: s.store.get_raw("sun.sun").attributes.get("next_rising") == "2026-12-02T23:00:00+00:00",
                         timeout=TIMEOUT, message="sun rising set")
        await s.physical(MOTION_ENT, "on")  # 06:00 local: before the window
        assert s.runs("dawn") == 0 and s.rt("dawn").skipped_count == 1
        s.clock.set(datetime(2026, 12, 2, 22, 45, tzinfo=timezone.utc))  # 06:45 local
        await s.physical(MOTION_ENT, "off")
        assert s.runs("dawn") == 1


async def test_only_days_weekend_and_day_number(fake_ha: FakeHA):
    @on_state(MOTION)
    @only_days("weekend")
    async def weekend_only(ctx):
        pass

    @on_state(MOTION)
    @only_days(0)
    async def monday_only(ctx):
        pass

    clock = ManualClock(datetime(2026, 12, 5, 12, 0, tzinfo=timezone.utc), tz="UTC")  # Saturday
    async with build_stack(fake_ha, [R(weekend_only), R(monday_only)], clock=clock) as s:
        await s.physical(MOTION_ENT, "on")
        assert s.runs("weekend_only") == 1 and s.runs("monday_only") == 0
        s.clock.set(datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc))  # Monday
        await s.physical(MOTION_ENT, "off")
        assert s.runs("weekend_only") == 1 and s.runs("monday_only") == 1


async def test_only_if_checks_another_device_primary_value(fake_ha: FakeHA):
    @on_state(MOTION)
    @only_if(DECOR)  # value defaults to True
    async def when_decor_on(ctx):
        pass

    async with build_stack(fake_ha, [R(when_decor_on)]) as s:
        await s.physical(MOTION_ENT, "on")  # decor is on (seed)
        assert s.runs("when_decor_on") == 1
        await s.physical(DECOR_ENT, "off")
        await s.physical(MOTION_ENT, "off")
        r = s.rt("when_decor_on")
        assert (r.run_count, r.skipped_count) == (1, 1)


async def test_only_home_accepts_home_and_on_and_rejects_unavailable(fake_ha: FakeHA):
    @on_state(MOTION)
    @only_home(HUM, home=True)
    async def when_home(ctx):
        pass

    @on_state(MOTION)
    @only_home(HUM, home=False)
    async def when_away(ctx):
        pass

    # A sensor stands in for a presence device (none is mapped in devices.yaml yet).
    async with build_stack(fake_ha, [R(when_home), R(when_away)]) as s:
        await s.physical(HUM_ENT, "home")
        await s.physical(MOTION_ENT, "on")
        assert (s.runs("when_home"), s.runs("when_away")) == (1, 0)
        await s.physical(HUM_ENT, "on")
        await s.physical(MOTION_ENT, "off")
        assert (s.runs("when_home"), s.runs("when_away")) == (2, 0)
        await s.physical(HUM_ENT, "away")
        await s.physical(MOTION_ENT, "on")
        assert (s.runs("when_home"), s.runs("when_away")) == (2, 1)
        await s.physical(HUM_ENT, "unavailable")
        await s.physical(MOTION_ENT, "off")
        assert (s.runs("when_home"), s.runs("when_away")) == (2, 1)  # neither home nor away
