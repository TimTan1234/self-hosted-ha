"""Native HA triggers (``on_ha_trigger``) against FakeHA: subscribe, guards, rejects, reconnect.

Reuses the stack and helpers of test_automations.py. Every wait is a bounded poll.
"""

from __future__ import annotations

import asyncio
from typing import Any

from app.automations import condition, on_ha_trigger, throttle
from app.core.ha_client import HAClient
from fake_ha import VALID_TOKEN, FakeHA
from support import wait_until
from test_automations import BED_ENT, DECOR, DECOR_ENT, TIMEOUT, R, Stack, build_stack, disconnect

A = {"platform": "event", "event_type": "zha_event", "event_data": {"device_ieee": "00:11", "command": "single"}}
B = {"platform": "event", "event_type": "zha_event", "event_data": {"device_ieee": "00:22", "command": "double"}}
C = {"platform": "event", "event_type": "zha_event", "event_data": {"device_ieee": "00:33", "command": "hold"}}


def payload(cfg: dict[str, Any], **extra: Any) -> dict[str, Any]:
    """What HA puts in the ``trigger`` variable when ``cfg`` matches."""
    return {**cfg, "description": "event 'zha_event'", **extra}


def same(cfg: dict[str, Any]):
    return lambda stored: stored == cfg


def sub_ids(fake: FakeHA, cfg: dict[str, Any]) -> list[int]:
    return [m["id"] for m in fake.received_messages("subscribe_trigger") if m["trigger"] == cfg]


def count(s: Stack, name: str) -> int:
    rt = s.rt(name)
    return rt.run_count + rt.skipped_count + rt.error_count


async def fire(s: Stack, cfg: dict[str, Any], name: str, *, times: int = 1, **extra: Any) -> None:
    """Send ``times`` events for ``cfg`` and wait until rule ``name`` has counted each one."""
    before = count(s, name)
    for _ in range(times):
        assert await s.fake.fire_trigger(payload(cfg, **extra), match=same(cfg)) == 1
    await wait_until(lambda: count(s, name) == before + times, timeout=TIMEOUT, message=f"{name} counted")
    await s.settle()


async def drop(s: Stack) -> None:
    """Drop the HA socket and refuse new handshakes so nothing reconnects until resume()."""
    s.fake.set_accepting_connections(False)
    await disconnect(s)


def resume(s: Stack) -> None:
    s.fake.set_accepting_connections(True)


# ============================================================================ 1. event delivery
async def test_trigger_rule_runs_with_ctx_event_trigger_and_data(fake_ha: FakeHA):
    seen: list[tuple[Any, Any, Any]] = []

    @on_ha_trigger(A)
    async def button(ctx):
        seen.append((ctx.event.trigger, ctx.event.data, ctx.event.origin))

    async with build_stack(fake_ha, [R(button)]) as s:
        assert [m["trigger"] for m in fake_ha.received_messages("subscribe_trigger")] == [A]
        await fire(s, A, "button", extra_key="x")
        assert seen == [(payload(A, extra_key="x"), {"trigger": payload(A, extra_key="x")}, None)]
        assert s.runs("button") == 1


async def test_events_reach_only_the_rule_whose_trigger_matches(fake_ha: FakeHA):
    @on_ha_trigger(A)
    async def rule_a(ctx):
        pass

    @on_ha_trigger(B)
    async def rule_b(ctx):
        pass

    async with build_stack(fake_ha, [R(rule_a), R(rule_b)]) as s:
        await fire(s, B, "rule_b")
        assert (s.runs("rule_a"), s.runs("rule_b")) == (0, 1)


# ============================================================================ 2. guards
async def test_throttle_and_condition_apply_to_trigger_runs(fake_ha: FakeHA):
    @on_ha_trigger(A)
    @throttle(60)
    async def limited(ctx):
        pass

    @on_ha_trigger(B)
    @condition(lambda ctx: ctx.event.trigger.get("tag") == "night")
    async def night_only(ctx):
        pass

    async with build_stack(fake_ha, [R(limited), R(night_only)]) as s:
        await fire(s, A, "limited", times=3)  # leading run, then two blocked
        r = s.rt("limited")
        assert (r.run_count, r.skipped_count) == (1, 2)

        await fire(s, B, "night_only", tag="day")  # condition false -> skipped, not run
        assert (s.runs("night_only"), s.rt("night_only").skipped_count) == (0, 1)
        await fire(s, B, "night_only", tag="night")
        assert s.runs("night_only") == 1

        s.advance(61)
        await fire(s, A, "limited")  # window passed: allowed again
        assert s.runs("limited") == 2


# ============================================================================ 3. rejected triggers
async def test_rejected_trigger_marks_only_its_rule(fake_ha: FakeHA):
    @on_ha_trigger(A)
    async def rejected(ctx):
        pass

    @on_ha_trigger(B)
    async def fine(ctx):
        pass

    fake_ha.reject_trigger(same(A), code="invalid_format", message="zha_event not supported")
    async with build_stack(fake_ha, [R(rejected), R(fine)]) as s:
        bad = s.rt("rejected")
        assert bad.last_error is not None and "HA trigger subscription failed" in bad.last_error
        assert "zha_event not supported" in bad.last_error
        assert bad.load_error is None and bad.enabled
        assert s.rt("fine").last_error is None

        await fire(s, B, "fine")
        assert s.runs("fine") == 1 and s.runs("rejected") == 0


async def test_trigger_rejected_on_reconnect_is_reported_and_others_restored(fake_ha: FakeHA):
    @on_ha_trigger(A)
    async def a_rule(ctx):
        pass

    @on_ha_trigger(B)
    async def b_rule(ctx):
        pass

    async with build_stack(fake_ha, [R(a_rule), R(b_rule)]) as s:
        fake_ha.reject_trigger(same(A), message="now refused")
        await drop(s)
        resume(s)
        await wait_until(lambda: len(fake_ha.active_triggers()) == 1, timeout=10, message="B restored")
        assert "now refused" in (s.rt("a_rule").last_error or "")
        assert s.rt("b_rule").last_error is None
        await fire(s, B, "b_rule")
        assert s.runs("b_rule") == 1


# ============================================================================ 4. enable / disable
async def test_disable_unsubscribes_and_enable_resubscribes(fake_ha: FakeHA):
    @on_ha_trigger(A)
    async def button(ctx):
        pass

    async with build_stack(fake_ha, [R(button)]) as s:
        first = sub_ids(fake_ha, A)
        assert len(first) == 1 and len(fake_ha.active_triggers()) == 1

        await s.engine.set_enabled("button", False)
        assert [m["subscription"] for m in fake_ha.received_messages("unsubscribe_events")] == first
        assert fake_ha.active_triggers() == []
        assert await fake_ha.fire_trigger(payload(A), match=same(A)) == 0

        await s.engine.set_enabled("button", True)
        second = sub_ids(fake_ha, A)
        assert len(second) == 2 and second[1] > first[0]  # a new subscribe message
        await fire(s, A, "button")
        assert s.runs("button") == 1


# ============================================================================ 5. reconnect
async def test_reconnect_resubscribes_each_trigger_once_in_rule_order(fake_ha: FakeHA):
    @on_ha_trigger(A)
    async def a_rule(ctx):
        pass

    @on_ha_trigger(B)
    async def b_rule(ctx):
        pass

    @on_ha_trigger(C)
    async def c_rule(ctx):
        pass

    async with build_stack(fake_ha, [R(a_rule), R(b_rule), R(c_rule)]) as s:
        mark = len(fake_ha.received)
        await drop(s)
        resume(s)
        await wait_until(lambda: len(fake_ha.active_triggers()) == 3, timeout=10, message="3 restored")
        resent = [m["trigger"] for m in fake_ha.received[mark:] if m.get("type") == "subscribe_trigger"]
        assert resent == [A, B, C]  # one message per trigger, on the new connection
        await fire(s, C, "c_rule")
        assert s.runs("c_rule") == 1


async def test_event_for_resubscribed_trigger_is_delivered_while_later_ones_are_pending(fake_ha: FakeHA):
    @on_ha_trigger(A)
    async def a_rule(ctx):
        pass

    @on_ha_trigger(B)
    async def b_rule(ctx):
        pass

    @on_ha_trigger(C)
    async def c_rule(ctx):
        pass

    async with build_stack(fake_ha, [R(a_rule), R(b_rule), R(c_rule)]) as s:
        fake_ha.delay_trigger_results(1.0, match=same(B))  # B's result arrives after 1 s
        mark = len(fake_ha.received)
        await drop(s)
        resume(s)

        def sent(cfg: dict[str, Any]) -> bool:
            return any(m.get("type") == "subscribe_trigger" and m["trigger"] == cfg for m in fake_ha.received[mark:])

        await wait_until(lambda: sent(B), timeout=10, message="B subscribe sent")
        assert not sent(C)  # restore is one at a time: C waits for B's result
        await fire(s, A, "a_rule")  # A is live while B is still pending
        assert s.runs("a_rule") == 1 and not sent(C)

        await wait_until(lambda: len(fake_ha.active_triggers()) == 3, timeout=10, message="all restored")
        await fire(s, C, "c_rule")
        assert s.runs("c_rule") == 1


async def test_reconnect_does_not_synthesize_trigger_runs(fake_ha: FakeHA):
    @on_ha_trigger(A)
    async def button(ctx):
        pass

    async with build_stack(fake_ha, [R(button)]) as s:
        await drop(s)
        resume(s)
        await wait_until(lambda: len(fake_ha.active_triggers()) == 1, timeout=10, message="restored")
        await s.settle()
        assert s.runs("button") == 0 and s.rt("button").error_count == 0


async def test_events_sent_while_disconnected_are_not_delivered_or_replayed(fake_ha: FakeHA):
    @on_ha_trigger(A)
    async def button(ctx):
        pass

    async with build_stack(fake_ha, [R(button)]) as s:
        await drop(s)
        assert await fake_ha.fire_trigger(payload(A), match=same(A)) == 0  # no live subscription
        resume(s)
        await wait_until(lambda: len(fake_ha.active_triggers()) == 1, timeout=10, message="restored")
        await s.settle()
        assert s.runs("button") == 0  # the missed event is not replayed
        await fire(s, A, "button")
        assert s.runs("button") == 1


async def test_enabled_rule_keeps_its_trigger_when_the_link_drops_during_subscribe(fake_ha: FakeHA):
    @on_ha_trigger(A)
    async def button(ctx):
        pass

    async with build_stack(fake_ha, [R(button)]) as s:
        await s.engine.set_enabled("button", False)
        fake_ha.delay_trigger_results(1.0, match=same(A))  # keep the subscribe pending
        enable = asyncio.create_task(s.engine.set_enabled("button", True))
        await wait_until(lambda: len(sub_ids(fake_ha, A)) == 2, timeout=TIMEOUT, message="subscribe sent")
        await drop(s)  # the link dies while the subscribe is pending: deferred, not dropped
        fake_ha.clear_trigger_hooks()
        await asyncio.wait_for(enable, TIMEOUT)
        resume(s)
        await wait_until(lambda: len(fake_ha.active_triggers()) == 1, timeout=10, message="re-subscribed")
        await fire(s, A, "button")
        assert s.runs("button") == 1


# ============================================================================ 6. timeouts, offline enable, handlers, bad triggers
async def plain_client(fake: FakeHA, call_timeout: float) -> HAClient:
    """A bare HAClient (no store) with a short call timeout, connected."""
    client = HAClient(fake.http_url, VALID_TOKEN, store=None, call_timeout=call_timeout, connect_timeout=3.0,
                      ping_interval=30.0, pong_timeout=2.0, backoff_base=0.05, backoff_max=0.2, jitter=0.0)
    await client.start()
    assert await client.wait_connected(TIMEOUT), client.last_error
    return client


async def test_subscribe_answer_after_timeout_is_adopted_while_still_wanted(fake_ha: FakeHA):
    client = await plain_client(fake_ha, call_timeout=0.2)
    try:
        fake_ha.delay_trigger_results(0.5, match=same(A))  # the answer comes after the 0.2 s call timeout
        got: list[Any] = []
        await client.subscribe_trigger(A, got.append)  # a timeout is not raised: the desire is kept
        await wait_until(lambda: len(fake_ha.active_triggers()) == 1, timeout=TIMEOUT, message="late registration")
        assert await fake_ha.fire_trigger(payload(A), match=same(A)) == 1
        await wait_until(lambda: got, timeout=TIMEOUT, message="adopted handler called")
        assert got == [{"trigger": payload(A)}]
        assert fake_ha.received_messages("unsubscribe_events") == []
    finally:
        await asyncio.wait_for(client.stop(), TIMEOUT)


async def test_late_subscribe_answer_is_unsubscribed_when_no_longer_wanted(fake_ha: FakeHA):
    client = await plain_client(fake_ha, call_timeout=0.2)
    try:
        fake_ha.delay_trigger_results(0.5, match=same(A))
        handle = await client.subscribe_trigger(A, lambda _: None)
        await client.unsubscribe_trigger(handle)  # the rule gave the trigger up before the answer
        def gone() -> bool:
            # the fake records a message before its dispatch task pops the subscription: wait for both
            return ([m["subscription"] for m in fake_ha.received_messages("unsubscribe_events")] == sub_ids(fake_ha, A)
                    and fake_ha.active_triggers() == [])

        await wait_until(gone, timeout=TIMEOUT, message="late answer unsubscribed on the fake")
        assert [m["subscription"] for m in fake_ha.received_messages("unsubscribe_events")] == sub_ids(fake_ha, A)
        assert fake_ha.active_triggers() == []
    finally:
        await asyncio.wait_for(client.stop(), TIMEOUT)


async def test_rule_enabled_while_disconnected_is_subscribed_after_reconnect(fake_ha: FakeHA):
    @on_ha_trigger(A)
    async def button(ctx):
        pass

    async with build_stack(fake_ha, [R(button)]) as s:
        await s.engine.set_enabled("button", False)
        await drop(s)
        await s.engine.set_enabled("button", True)  # offline: registered for the next session only
        assert fake_ha.active_triggers() == []
        resume(s)
        await wait_until(lambda: len(fake_ha.active_triggers()) == 1, timeout=10, message="restored")
        await fire(s, A, "button")
        assert s.runs("button") == 1


async def test_handler_awaiting_a_service_call_does_not_block_the_reader(fake_ha: FakeHA):
    started: list[bool] = []
    done: list[bool] = []

    @on_ha_trigger(A)
    async def decor_off(ctx):
        started.append(True)
        await ctx.devices[DECOR].turn_off()  # needs the reader to deliver the call_service result
        done.append(True)

    async with build_stack(fake_ha, [R(decor_off)]) as s:
        fake_ha.set_response_delay(0.5, ["call_service"])
        assert await fake_ha.fire_trigger(payload(A), match=same(A)) == 1
        await wait_until(lambda: started, timeout=TIMEOUT, message="handler started")
        await fake_ha.set_state(BED_ENT, "on")  # a plain state event while the handler waits on HA
        await wait_until(lambda: s.store.get_raw(BED_ENT).state == "on", timeout=TIMEOUT, message="event processed")
        assert done == []  # the reader kept running: the state event came in before the call finished
        await wait_until(lambda: done, timeout=TIMEOUT, message="handler finished")
        await s.settle()
        assert s.runs("decor_off") == 1 and s.rt("decor_off").last_error is None
        assert fake_ha.state_of(DECOR_ENT)["state"] == "off"


async def test_unserializable_trigger_is_reported_and_the_other_trigger_survives_reconnect(fake_ha: FakeHA):
    class Opaque:
        pass

    bad = {"platform": "event", "event_type": "zha_event", "event_data": {"x": Opaque()}}

    @on_ha_trigger(bad)
    @on_ha_trigger(A)
    async def mixed(ctx):
        pass

    async with build_stack(fake_ha, [R(mixed)]) as s:
        assert "invalid_trigger" in (s.rt("mixed").last_error or "")
        assert [m["trigger"] for m in fake_ha.received_messages("subscribe_trigger")] == [A]
        await drop(s)
        resume(s)
        await wait_until(lambda: len(fake_ha.active_triggers()) == 1, timeout=10, message="A restored")
        assert fake_ha.active_triggers()[0][1] == A
        await fire(s, A, "mixed")
        assert s.runs("mixed") == 1

