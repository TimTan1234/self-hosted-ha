"""Origin tracking (PLAN 7.5) with FakeHA in the REAL order: the state diff is pushed before the
call_service result (verified on real HA 2025.1.4 and 2026.11.3, see probe_real_ha.py).

Expected origin of each state_changed event on the bus:
  * our service call from the user       -> "user:dev"
  * a call made inside a scene           -> "scene:<id>"
  * a physical set_state during our call -> None (not ours), and it is still published
  * our call that FAILS                  -> nothing changes; a later physical change -> None, not held
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

import pytest
import pytest_asyncio
from websockets.asyncio.client import connect

from app.core.actions import ActionService
from app.core.event_bus import EventBus
from app.core.ha_client import HAClient
from app.core.mapper import DeviceMapper, SceneActionConfig, SceneConfig
from app.core.state_store import StateStore
from fake_ha import VALID_TOKEN, FakeHA, authenticate
from support import wait_until

pytestmark = pytest.mark.asyncio

TIMEOUT = 5.0
BED = "light.bed_light"
CEILING = "light.ceiling_lights"


@pytest.fixture
def mapper() -> DeviceMapper:
    return DeviceMapper.from_dict(
        {
            "devices": {
                "bedroom.bed_light": {"entity": BED, "name": "Bed", "type": "light"},
                "living_room.ceiling": {"entity": CEILING, "name": "Ceiling", "type": "light"},
            }
        }
    )


@pytest_asyncio.fixture(loop_scope="function")
async def stack(fake_ha: FakeHA, mapper: DeviceMapper):
    bus = EventBus()
    store = StateStore(mapper, bus)
    client = HAClient(
        fake_ha.http_url, VALID_TOKEN, store=store, entity_ids=mapper.entity_ids(),
        ping_interval=30.0, pong_timeout=2.0, call_timeout=3.0, connect_timeout=3.0,
        backoff_base=0.05, backoff_max=0.2, jitter=0.0,
    )
    events: list[dict[str, Any]] = []
    bus.subscribe("state_changed", lambda payload: events.append(payload))
    await client.start()
    assert await client.wait_connected(TIMEOUT), client.last_error
    await wait_until(lambda: store.synced, timeout=TIMEOUT, message="snapshot")
    actions = ActionService(client, mapper, None, bus, store)
    yield {"fake": fake_ha, "client": client, "store": store, "actions": actions, "events": events, "bus": bus}
    await asyncio.wait_for(client.stop(), TIMEOUT)


def events_for(events: list[dict[str, Any]], entity_id: str) -> list[dict[str, Any]]:
    return [e for e in events if e["entity_id"] == entity_id]


async def test_user_call_origin_is_user_dev(stack):
    actions, events = stack["actions"], stack["events"]
    res = await asyncio.wait_for(actions.execute("bedroom.bed_light", "turn_on", source="user:dev"), TIMEOUT)
    assert res.ok is True
    await wait_until(lambda: any(e["new_state"] and e["new_state"].state == "on" for e in events_for(events, BED)),
                     timeout=TIMEOUT, message="bed light state_changed on the bus")
    ours = [e for e in events_for(events, BED) if e["new_state"] and e["new_state"].state == "on"]
    assert ours[-1]["origin"] == "user:dev"
    assert ours[-1]["context_id"] == res.context_id


async def test_scene_call_origin_is_scene_id(stack):
    actions, events = stack["actions"], stack["events"]
    scene = SceneConfig(
        id="home",
        name="Home",
        actions=[
            SceneActionConfig(device="bedroom.bed_light", action="turn_on"),
            SceneActionConfig(device="living_room.ceiling", action="turn_off"),
        ],
    )
    results = await asyncio.wait_for(actions.run_scene(scene, source="user:dev"), TIMEOUT)
    assert all(r.ok for r in results)
    await wait_until(lambda: any(e["new_state"] and e["new_state"].state == "off" for e in events_for(events, CEILING)),
                     timeout=TIMEOUT, message="ceiling off on the bus")
    bed_on = [e for e in events_for(events, BED) if e["new_state"] and e["new_state"].state == "on"]
    ceiling_off = [e for e in events_for(events, CEILING) if e["new_state"] and e["new_state"].state == "off"]
    assert bed_on[-1]["origin"] == "scene:home"
    assert ceiling_off[-1]["origin"] == "scene:home"


async def test_physical_change_during_our_call_has_origin_none_and_is_published(stack):
    fake, actions, events = stack["fake"], stack["actions"], stack["events"]
    fake.set_response_delay(0.4, ["call_service"])  # our call is in flight for 0.4 s
    # toggle: the physical change turned the light on first, so our toggle is a real change (off)
    task = asyncio.ensure_future(actions.execute("bedroom.bed_light", "toggle", source="user:dev"))
    await asyncio.sleep(0.1)
    await fake.set_state(BED, "on", {"brightness": 10})  # someone presses the wall switch
    res = await asyncio.wait_for(task, TIMEOUT)
    fake.set_response_delay(0)
    assert res.ok is True

    await wait_until(lambda: len(events_for(events, BED)) >= 2, timeout=TIMEOUT, message="two bus events")
    bed = events_for(events, BED)
    physical = [e for e in bed if e["new_state"] and e["new_state"].attributes.get("brightness") == 10]
    assert physical, [e["origin"] for e in bed]
    assert physical[0]["origin"] is None
    assert physical[0]["context_id"] is not None and physical[0]["context_id"] != res.context_id
    ours = [e for e in bed if e["context_id"] == res.context_id]
    assert ours and ours[0]["origin"] == "user:dev"
    # held events are released in order: the physical change first, then ours
    assert bed.index(physical[0]) < bed.index(ours[0])
    assert stack["store"]._held == {}


async def test_failed_call_releases_hold_and_later_physical_change_is_not_held(stack):
    fake, actions, events, store = stack["fake"], stack["actions"], stack["events"], stack["store"]
    fake.fail_call_service("boom", code="home_assistant_error", times=1)
    res = await asyncio.wait_for(actions.execute("bedroom.bed_light", "turn_on", source="user:dev"), TIMEOUT)
    assert res.ok is False and res.error == "ha_error"
    assert fake.state_of(BED)["state"] == "off"  # a failed call changes nothing
    assert store._held == {}  # the in-flight registration was released in finally

    started = time.monotonic()
    await fake.set_state(BED, "on", {"brightness": 20})
    await wait_until(lambda: any(e["new_state"] and e["new_state"].attributes.get("brightness") == 20
                                 for e in events_for(events, BED)), timeout=1.0, message="physical event")
    assert time.monotonic() - started < 1.0  # published promptly, not held
    physical = [e for e in events_for(events, BED) if e["new_state"] and e["new_state"].attributes.get("brightness") == 20]
    assert physical[-1]["origin"] is None


async def test_fake_sends_state_diff_before_command_result():
    """Guards the premise of the tests above: the fake is in the real order."""
    fake = FakeHA()
    await fake.start()
    try:
        async with connect(fake.url, open_timeout=TIMEOUT) as ws:
            await authenticate(ws, VALID_TOKEN)
            await ws.send(json.dumps({"id": 1, "type": "subscribe_entities", "entity_ids": [BED]}))
            await asyncio.wait_for(ws.recv(), TIMEOUT)  # result
            await asyncio.wait_for(ws.recv(), TIMEOUT)  # snapshot
            await ws.send(json.dumps({"id": 2, "type": "call_service", "domain": "light", "service": "turn_on",
                                      "target": {"entity_id": BED}}))
            order = []
            while "result" not in order:
                msg = json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))
                if msg.get("type") == "result" and msg.get("id") == 2:
                    order.append("result")
                elif msg.get("type") == "event" and msg.get("id") == 1:
                    order.append("diff")
            assert order == ["diff", "result"]
    finally:
        await fake.stop()
