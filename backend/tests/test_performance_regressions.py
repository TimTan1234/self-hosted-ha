"""Deterministic regression coverage for performance-sensitive dispatch and action lanes.

These tests use only in-process stubs and synthetic entity state. They never connect to HA.
Every asynchronous wait is bounded so lane regressions cannot hang the suite.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any

import pytest

from app.automations.base import Rule, StateTrigger
from app.automations.clock import ManualClock
from app.automations.engine import AutomationEngine
from app.core.actions import ActionService
from app.core.event_bus import EventBus
from app.core.ha_client import HACommandError, ServiceResult
from app.core.mapper import DeviceConfig, DeviceMapper, RoomConfig

TIMEOUT = 1.0


def mapper_for(devices: dict[str, str]) -> DeviceMapper:
    return DeviceMapper(
        [RoomConfig(id="test", name="Test")],
        {alias: DeviceConfig(entity=entity, type="light", room="test") for alias, entity in devices.items()},
    )


def raw_state(state: str, *, last_changed: datetime | None = None):
    return type("Raw", (), {
        "state": state,
        "attributes": {},
        "last_changed": (last_changed or datetime(2026, 1, 1, tzinfo=timezone.utc)).timestamp(),
    })()


class StaticStore:
    def __init__(self, mapper: DeviceMapper):
        self.raw = {
            cfg.entity: type("Raw", (), {"state": "on", "attributes": {
                "supported_features": 4, "supported_color_modes": ["brightness"],
            }})()
            for cfg in (mapper.get(alias) for alias in mapper.aliases)
        }

    def get_raw(self, entity_id: str):
        return self.raw.get(entity_id)


class GateClient:
    """Controlled driver: each brightness call can be held or failed by entity and value."""

    def __init__(self):
        self.calls: list[tuple[str, int | None]] = []
        self.entered: asyncio.Queue[tuple[str, int | None]] = asyncio.Queue()
        self.gates: dict[tuple[str, int | None], asyncio.Event] = {}
        self.failures: set[tuple[str, int | None]] = set()
        self.seq = 0

    def block(self, entity: str, brightness: int | None) -> asyncio.Event:
        event = self.gates[(entity, brightness)] = asyncio.Event()
        return event

    async def call_service(self, domain, service, service_data=None, *, target=None, origin="user", timeout=None):
        entity = (target or {}).get("entity_id")
        if isinstance(entity, list):
            entity = entity[0]
        # HA takes 0-255; keys stay in percent so tests read as user values.
        bri = (service_data or {}).get("brightness")
        brightness = None if bri is None else round(bri * 100 / 255)
        call = (entity, brightness)
        self.calls.append(call)
        self.entered.put_nowait(call)
        gate = self.gates.get(call)
        if gate is not None:
            await asyncio.wait_for(gate.wait(), TIMEOUT)
        if call in self.failures:
            raise HACommandError("home_assistant_error", "synthetic driver failure")
        self.seq += 1
        return ServiceResult(context_id=f"synthetic-{self.seq}")


def make_actions(devices: dict[str, str], client: GateClient | None = None):
    mapper = mapper_for(devices)
    driver = client or GateClient()
    actions = ActionService(driver, mapper, None, EventBus(), StaticStore(mapper))
    return actions, mapper, driver


async def wait_lane_queued(actions: ActionService, alias: str, brightness: int) -> None:
    async def poll() -> None:
        while True:
            lane = actions._lanes.get(alias)
            if lane is not None and lane.queued is not None and lane.queued[1].get("brightness") == brightness:
                return
            await asyncio.sleep(0)
    await asyncio.wait_for(poll(), TIMEOUT)


async def next_call(client: GateClient) -> tuple[str, int | None]:
    return await asyncio.wait_for(client.entered.get(), TIMEOUT)


async def finish_tasks(*tasks: asyncio.Task[Any]) -> None:
    for task in tasks:
        if not task.done():
            task.cancel()
    if tasks:
        await asyncio.wait_for(asyncio.gather(*tasks, return_exceptions=True), TIMEOUT)


async def test_continuous_a_returns_before_blocked_c_and_b_is_superseded():
    alias, entity = "test.light", "light.synthetic"
    actions, _, client = make_actions({alias: entity})
    gate_a = client.block(entity, 35)
    gate_c = client.block(entity, 85)
    owner = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 35}))
    queued_b = queued_c = None
    try:
        assert await next_call(client) == (entity, 35)
        queued_b = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 60}))
        await wait_lane_queued(actions, alias, 60)
        queued_c = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 85}))
        await wait_lane_queued(actions, alias, 85)
        b_result = await asyncio.wait_for(queued_b, TIMEOUT)
        assert b_result.superseded is True
        assert b_result.ok is False
        assert b_result.error == "superseded"
        assert b_result.action == "set_brightness"

        gate_a.set()
        assert await next_call(client) == (entity, 85)
        # C remains blocked inside the driver while A's caller must already have its own result.
        a_result = await asyncio.wait_for(asyncio.shield(owner), 0.2)
        assert a_result.ok and not gate_c.is_set()
        assert owner.done()  # the result belongs to A, independent of C's release

        gate_c.set()
        c_result = await asyncio.wait_for(queued_c, TIMEOUT)
        assert c_result.ok
        assert client.calls == [(entity, 35), (entity, 85)]
    finally:
        gate_a.set()
        gate_c.set()
        await finish_tasks(owner, *(task for task in (queued_b, queued_c) if task is not None))


async def test_continuous_actions_on_different_aliases_run_concurrently():
    actions, _, client = make_actions({"test.a": "light.a", "test.b": "light.b"})
    gate_a = client.block("light.a", 35)
    gate_b = client.block("light.b", 70)
    task_a = asyncio.create_task(actions.execute("test.a", "set_brightness", {"brightness": 35}))
    task_b = asyncio.create_task(actions.execute("test.b", "set_brightness", {"brightness": 70}))
    try:
        first = await next_call(client)
        second = await next_call(client)
        assert {first, second} == {("light.a", 35), ("light.b", 70)}
        assert not gate_a.is_set() and not gate_b.is_set()
        gate_a.set()
        gate_b.set()
        results = await asyncio.wait_for(asyncio.gather(task_a, task_b), TIMEOUT)
        assert all(result.ok for result in results)
    finally:
        gate_a.set()
        gate_b.set()
        await finish_tasks(task_a, task_b)


async def test_cancelled_queued_action_is_never_sent_and_lane_recovers():
    alias, entity = "test.light", "light.synthetic"
    actions, _, client = make_actions({alias: entity})
    gate_a = client.block(entity, 35)
    owner = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 35}))
    queued = None
    try:
        assert await next_call(client) == (entity, 35)
        queued = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 60}))
        await wait_lane_queued(actions, alias, 60)
        queued.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(queued, TIMEOUT)
        gate_a.set()
        assert (await asyncio.wait_for(owner, TIMEOUT)).ok
        fresh = await asyncio.wait_for(actions.execute(alias, "set_brightness", {"brightness": 75}), TIMEOUT)
        assert fresh.ok
        assert client.calls == [(entity, 35), (entity, 75)]
    finally:
        gate_a.set()
        await finish_tasks(owner, *(task for task in (queued,) if task is not None))


async def test_cancelled_lane_owner_does_not_strand_queued_waiter():
    alias, entity = "test.light", "light.synthetic"
    actions, _, client = make_actions({alias: entity})
    gate_a = client.block(entity, 35)
    owner = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 35}))
    queued = None
    try:
        assert await next_call(client) == (entity, 35)
        queued = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 60}))
        await wait_lane_queued(actions, alias, 60)
        owner.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(owner, TIMEOUT)
        gate_a.set()
        queued_result = await asyncio.wait_for(queued, TIMEOUT)
        assert queued_result.ok
        assert client.calls == [(entity, 35), (entity, 60)]
    finally:
        gate_a.set()
        await finish_tasks(owner, *(task for task in (queued,) if task is not None))


async def test_driver_exception_does_not_strand_latest_queued_action():
    alias, entity = "test.light", "light.synthetic"
    actions, _, client = make_actions({alias: entity})
    gate_a = client.block(entity, 35)
    gate_c = client.block(entity, 85)
    client.failures.add((entity, 35))
    owner = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 35}))
    queued = None
    try:
        assert await next_call(client) == (entity, 35)
        queued = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 85}))
        await wait_lane_queued(actions, alias, 85)
        gate_a.set()
        assert await next_call(client) == (entity, 85)
        gate_c.set()
        failed, succeeded = await asyncio.wait_for(asyncio.gather(owner, queued), TIMEOUT)
        assert not failed.ok and failed.error == "ha_error"
        assert succeeded.ok
        assert client.calls == [(entity, 35), (entity, 85)]
    finally:
        gate_a.set()
        gate_c.set()
        await finish_tasks(owner, *(task for task in (queued,) if task is not None))


async def test_forget_alias_rejects_old_queue_and_reuse_targets_new_entity():
    alias, old_entity, new_entity = "test.light", "light.old", "light.new"
    actions, mapper, client = make_actions({alias: old_entity})
    gate_old = client.block(old_entity, 35)
    owner = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 35}))
    queued = replacement = None
    try:
        assert await next_call(client) == (old_entity, 35)
        queued = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 60}))
        await wait_lane_queued(actions, alias, 60)
        actions.forget_alias(alias)
        mapper.remove_device(alias)
        mapper.add_device(alias, DeviceConfig(entity=new_entity, type="light", room="test"))
        actions.store.raw[new_entity] = type("Raw", (), {"state": "on", "attributes": {
            "supported_features": 4, "supported_color_modes": ["brightness"],
        }})()
        queued_result = await asyncio.wait_for(queued, TIMEOUT)
        assert not queued_result.ok and queued_result.error == "unknown_device"
        replacement = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 75}))
        assert await next_call(client) == (new_entity, 75)
        assert (await asyncio.wait_for(replacement, TIMEOUT)).ok
        gate_old.set()
        assert (await asyncio.wait_for(owner, TIMEOUT)).ok
        assert client.calls == [(old_entity, 35), (new_entity, 75)]
    finally:
        gate_old.set()
        await finish_tasks(owner, *(task for task in (queued, replacement) if task is not None))


async def test_action_lane_accepts_a_fresh_request_after_becoming_idle():
    alias, entity = "test.light", "light.synthetic"
    actions, _, client = make_actions({alias: entity})
    first = await asyncio.wait_for(actions.execute(alias, "set_brightness", {"brightness": 30}), TIMEOUT)
    second = await asyncio.wait_for(actions.execute(alias, "set_brightness", {"brightness": 90}), TIMEOUT)
    assert first.ok and second.ok
    assert client.calls == [(entity, 30), (entity, 90)]
    assert alias not in actions._lanes


async def test_action_service_shutdown_cancels_active_and_queued_lane():
    alias, entity = "test.light", "light.synthetic"
    actions, _, client = make_actions({alias: entity})
    gate = client.block(entity, 35)
    owner = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 35}))
    queued = None
    try:
        assert await next_call(client) == (entity, 35)
        queued = asyncio.create_task(actions.execute(alias, "set_brightness", {"brightness": 60}))
        await wait_lane_queued(actions, alias, 60)
        close = getattr(actions, "aclose", None)
        assert callable(close), "ActionService should provide bounded shutdown cleanup for pending slider lanes"
        await asyncio.wait_for(close(), TIMEOUT)
        active_result = await asyncio.wait_for(owner, TIMEOUT)
        queued_result = await asyncio.wait_for(queued, TIMEOUT)
        assert not active_result.ok and active_result.error == "ha_error"
        assert active_result.message == "service stopped"
        assert not queued_result.ok and queued_result.error == "ha_error"
        assert queued_result.message == "service stopped"
        assert actions._lanes == {}
    finally:
        gate.set()
        await finish_tasks(owner, *(task for task in (queued,) if task is not None))


def test_state_dispatch_preserves_alias_and_trigger_declaration_order():
    entity = "light.shared"
    alias_a, alias_b = "test.a", "test.b"
    mapper = mapper_for({alias_a: entity, alias_b: entity})
    fired: list[tuple[str, str]] = []

    def make_rule(name: str, alias: str, labels: tuple[str, ...]) -> Rule:
        return Rule(name, lambda _ctx: None,
                    [StateTrigger(alias, to=True, label=label) for label in labels])

    rules = [make_rule("first", alias_a, ("a-1", "a-2")), make_rule("second", alias_b, ("b-1",))]
    engine = AutomationEngine(store=None, mapper=mapper, actions=None, db=None, bus=EventBus(),
                              rules=rules, clock=ManualClock(datetime(2026, 1, 1, tzinfo=timezone.utc)),
                              scheduler=object())
    engine._dispatch = lambda runtime, summary, _event: fired.append((runtime.rule.name, summary))
    old_state = raw_state("off")
    new_state = raw_state("on")
    engine._handle_state_changed({"entity_id": entity, "old_state": old_state, "new_state": new_state})
    assert fired == [("first", "a-1"), ("first", "a-2"), ("second", "b-1")]


def test_disabled_for_transition_does_not_arm_and_sync_resumes_from_last_changed():
    alias, entity = "test.light", "light.synthetic"
    mapper = mapper_for({alias: entity})
    clock = ManualClock(datetime(2026, 1, 1, tzinfo=timezone.utc))
    rule = Rule("held", lambda _ctx: None, [StateTrigger(alias, to=True, for_=5)])
    engine = AutomationEngine(store=None, mapper=mapper, actions=None, db=None, bus=EventBus(),
                              rules=[rule], clock=clock, scheduler=object())
    runtime = engine.runtimes["held"]
    runtime.enabled = False
    old_state = raw_state("off")
    on_state = raw_state("on", last_changed=datetime.fromtimestamp(
        clock.now().timestamp() - 2, tz=timezone.utc,
    ))
    engine._handle_state_changed({"entity_id": entity, "old_state": old_state, "new_state": on_state})
    assert not engine._timers and clock.pending == 0

    runtime.enabled = True
    engine._handle_state_changed({"entity_id": entity, "old_state": on_state, "new_state": on_state, "sync": True})
    assert ("held", 0) in engine._timers and clock.pending == 1  # resume the remaining 3 s from last_changed


def test_disabled_norm_trigger_updates_predicate_then_dispatches_only_on_new_false_to_true():
    alias, entity = "test.light", "light.synthetic"
    mapper = mapper_for({alias: entity})
    clock = ManualClock(datetime(2026, 1, 1, tzinfo=timezone.utc))
    rule = Rule("predicate", lambda _ctx: None,
                [StateTrigger(alias, to=True, norm=lambda value: value)])
    engine = AutomationEngine(store=None, mapper=mapper, actions=None, db=None, bus=EventBus(),
                              rules=[rule], clock=clock, scheduler=object())
    runtime = engine.runtimes["predicate"]
    runtime.enabled = False
    fired: list[str] = []
    engine._dispatch = lambda _runtime, summary, _event: fired.append(summary)
    off = raw_state("off")
    on = raw_state("on")
    engine._handle_state_changed({"entity_id": entity, "old_state": off, "new_state": on})
    assert engine._preds[("predicate", 0)] is True and fired == [] and clock.pending == 0

    runtime.enabled = True
    engine._handle_state_changed({"entity_id": entity, "old_state": on, "new_state": off})
    engine._handle_state_changed({"entity_id": entity, "old_state": off, "new_state": on})
    assert fired == ["state test.light to=True"] and clock.pending == 0


async def test_automation_index_behavior_survives_alias_forget_and_revalidation():
    alias, entity = "test.light", "light.synthetic"
    mapper = mapper_for({alias: entity})
    rule = Rule("twice", lambda _ctx: None, [
        StateTrigger(alias, to=True, label="first"),
        StateTrigger(alias, to=True, label="second"),
    ])
    engine = AutomationEngine(store=None, mapper=mapper, actions=None, db=None, bus=EventBus(),
                              rules=[rule], clock=ManualClock(datetime(2026, 1, 1, tzinfo=timezone.utc)),
                              scheduler=object())
    fired: list[str] = []
    engine._dispatch = lambda _runtime, summary, _event: fired.append(summary)
    off = raw_state("off")
    on = raw_state("on")

    engine._handle_state_changed({"entity_id": entity, "old_state": off, "new_state": on})
    assert fired == ["first", "second"]
    fired.clear()
    await asyncio.wait_for(engine.forget_alias(alias), TIMEOUT)
    mapper.remove_device(alias)
    assert engine.runtimes["twice"].load_error is not None
    mapper.add_device(alias, DeviceConfig(entity=entity, type="light", room="test"))
    await asyncio.wait_for(engine.revalidate_rules(), TIMEOUT)
    assert engine.runtimes["twice"].load_error is None
    engine._handle_state_changed({"entity_id": entity, "old_state": off, "new_state": on})
    assert fired == ["first", "second"]


async def test_revalidated_rule_keeps_runtime_order_in_shared_alias_index():
    entity = "light.shared"
    shared_alias, missing_alias = "test.shared", "test.missing"
    mapper = mapper_for({shared_alias: entity})
    first = Rule("first", lambda _ctx: None, [
        StateTrigger(shared_alias, to=True, label="first"),
        StateTrigger(missing_alias, to=True, label="unrelated"),
    ])
    second = Rule("second", lambda _ctx: None, [StateTrigger(shared_alias, to=True, label="second")])
    engine = AutomationEngine(store=None, mapper=mapper, actions=None, db=None, bus=EventBus(),
                              rules=[first, second],
                              clock=ManualClock(datetime(2026, 1, 1, tzinfo=timezone.utc)),
                              scheduler=object())
    assert list(engine.runtimes) == ["first", "second"]
    assert engine.runtimes["first"].load_error is not None

    mapper.add_device(missing_alias, DeviceConfig(entity="light.other", type="light", room="test"))
    await asyncio.wait_for(engine.revalidate_rules(), TIMEOUT)
    assert engine.runtimes["first"].load_error is None

    fired: list[str] = []
    engine._dispatch = lambda _runtime, summary, _event: fired.append(summary)
    engine._handle_state_changed({
        "entity_id": entity,
        "old_state": raw_state("off"),
        "new_state": raw_state("on"),
    })
    assert fired == ["first", "second"]
