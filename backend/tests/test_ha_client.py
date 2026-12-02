"""HAClient against FakeHA: auth, snapshot/diff/removal merging, whitelist, call_service,
timeouts, reconnects, pong timeout and backoff (PLAN 7.3-7.5)."""

from __future__ import annotations

import asyncio
import random

import pytest
import pytest_asyncio

from app.core.event_bus import EventBus
from app.core.ha_client import HAClient, HACommandError, HAConnectionError, HATimeoutError
from app.core.mapper import DeviceMapper
from app.core.state_store import StateStore
from fake_ha import FakeHA, INVALID_TOKEN, VALID_TOKEN
from support import WHITELIST, wait_until

pytestmark = pytest.mark.asyncio

TIMEOUT = 3.0
BED = "light.bed_light"
CEILING = "light.ceiling_lights"
KITCHEN = "light.kitchen_lights"
HUMIDITY = "sensor.outside_humidity"
POWER = "sensor.power_meter"

# Fast timings: no ping noise, tiny backoff, no jitter so delays are exact.
FAST = dict(
    ping_interval=30.0,
    pong_timeout=1.0,
    call_timeout=0.5,
    connect_timeout=2.0,
    backoff_base=0.05,
    backoff_max=0.2,
    jitter=0.0,
)


@pytest.fixture
def mapper(config_dir) -> DeviceMapper:
    return DeviceMapper.from_file(config_dir / "devices.yaml")


@pytest.fixture
def store(mapper) -> StateStore:
    return StateStore(mapper, EventBus())


@pytest_asyncio.fixture(loop_scope="function")
async def make_client():
    """Factory for HAClient instances; every client is stopped at teardown."""
    clients: list[HAClient] = []

    def make(url: str, token: str = VALID_TOKEN, *, store=None, entity_ids=WHITELIST, **overrides) -> HAClient:
        options = {**FAST, **overrides}
        client = HAClient(url, token, store=store, entity_ids=entity_ids, **options)
        clients.append(client)
        return client

    yield make
    for client in clients:
        await asyncio.wait_for(client.stop(), TIMEOUT)


async def start_connected(client: HAClient) -> None:
    await client.start()
    assert await client.wait_connected(TIMEOUT), f"client did not connect: {client.last_error}"


# ---------------------------------------------------------------------------
# Auth
# ---------------------------------------------------------------------------

async def test_auth_ok_records_version_and_connects(fake_ha: FakeHA, make_client, store):
    client = make_client(fake_ha.url, store=store)
    await start_connected(client)

    assert client.connected
    assert client.ha_version == fake_ha.ha_version
    assert client.auth_failed is False
    assert client.connect_count == 1
    assert client.last_connected_at is not None
    await wait_until(lambda: store.ha_connected, message="store to see the connection")


async def test_auth_invalid_reports_auth_failure_and_not_connected(fake_ha: FakeHA, make_client, store):
    client = make_client(fake_ha.url, INVALID_TOKEN, store=store)
    await client.start()

    await wait_until(lambda: client.auth_failed, message="auth_failed flag")
    assert not client.connected
    assert not await client.wait_connected(0.05)
    assert client.last_error and client.last_error.startswith("auth failed")
    assert not store.ha_connected
    assert fake_ha.received_messages("auth")[-1]["access_token"] == INVALID_TOKEN


async def test_auth_failure_keeps_reconnect_loop_alive(fake_ha: FakeHA, make_client, store):
    """BACKEND BUG expected: after auth_invalid, HAClient._run computes the delay with
    attempt=10_000, so backoff_delay overflows and the reconnect task dies."""
    client = make_client(fake_ha.url, INVALID_TOKEN, store=store)
    await client.start()
    await wait_until(lambda: client.auth_failed, message="auth_failed flag")

    await asyncio.sleep(0.3)
    assert client._task is not None and not client._task.done(), (
        f"reconnect loop stopped after auth failure: task={client._task!r}"
    )


# ---------------------------------------------------------------------------
# Snapshot, diffs, removals
# ---------------------------------------------------------------------------

async def test_snapshot_fills_store(fake_ha: FakeHA, make_client, store):
    client = make_client(fake_ha.url, store=store)
    await start_connected(client)
    # The snapshot event arrives after the subscribe result, so wait for the store itself.
    await wait_until(lambda: len(store.raw_states()) == len(WHITELIST), message="snapshot")

    assert set(store.raw_states()) == set(WHITELIST)
    assert store.synced is True
    assert store.last_event_at is not None

    ceiling = store.get_raw(CEILING)
    assert ceiling.state == "on"
    assert ceiling.attributes["brightness"] == 180
    assert ceiling.attributes["friendly_name"] == "Ceiling Lights"
    assert ceiling.context_user_id is None
    assert ceiling.context_id == fake_ha.state_of(CEILING)["context"]["id"]
    assert ceiling.last_changed is not None

    device = store.device_state("living_room.ceiling")
    assert device["available"] is True
    assert device["on"] is True
    assert device["brightness"] == round(180 * 100 / 255)


async def test_diff_merges_attributes(fake_ha: FakeHA, make_client, store):
    client = make_client(fake_ha.url, store=store)
    await start_connected(client)
    await wait_until(lambda: store.get_raw(BED) is not None, message="snapshot")

    await fake_ha.set_state(BED, "on", {"brightness": 10})
    await wait_until(lambda: store.get_raw(BED).state == "on", message="bed light on")

    bed = store.get_raw(BED)
    assert bed.attributes["brightness"] == 10  # changed attribute
    assert bed.attributes["friendly_name"] == "Bed Light"  # untouched attributes survive the merge
    assert bed.context_id == fake_ha.state_of(BED)["context"]["id"]
    assert store.device_state("bedroom.bed_light")["on"] is True


async def test_diff_removes_attributes(fake_ha: FakeHA, make_client, store):
    client = make_client(fake_ha.url, store=store)
    await start_connected(client)
    await wait_until(lambda: store.get_raw(CEILING) is not None, message="snapshot")

    await fake_ha.set_state(CEILING, "on", {}, replace_attrs=True)
    await wait_until(lambda: store.get_raw(CEILING).attributes == {}, message="attributes cleared")
    assert store.device_state("living_room.ceiling")["brightness"] is None


async def test_removal_marks_entity_gone_and_device_unavailable(fake_ha: FakeHA, make_client, store):
    client = make_client(fake_ha.url, store=store)
    await start_connected(client)
    await wait_until(lambda: store.get_raw(KITCHEN) is not None, message="snapshot")

    await fake_ha.remove_state(KITCHEN)
    await wait_until(lambda: store.get_raw(KITCHEN) is None, message="kitchen removal")
    assert store.device_state("kitchen.lights")["available"] is False


# ---------------------------------------------------------------------------
# Whitelist
# ---------------------------------------------------------------------------

async def test_whitelist_is_sent_and_power_meter_never_enters_store(fake_ha: FakeHA, make_client, store):
    client = make_client(fake_ha.url, store=store)
    await start_connected(client)
    await wait_until(lambda: len(store.raw_states()) == len(WHITELIST), message="snapshot")

    subscribe = fake_ha.received_messages("subscribe_entities")[-1]
    assert subscribe["entity_ids"] == sorted(WHITELIST)
    assert POWER not in store.raw_states()

    await fake_ha.set_state(POWER, "1500")
    await client.send_command({"type": "ping"})  # round trip: the event would have arrived by now
    assert store.get_raw(POWER) is None
    assert POWER not in store.raw_states()


async def test_without_whitelist_power_meter_is_stored(fake_ha: FakeHA, make_client, store):
    """Control case for the test above: no entity_ids means every entity is subscribed."""
    client = make_client(fake_ha.url, store=store, entity_ids=None)
    await start_connected(client)
    await wait_until(lambda: POWER in store.raw_states(), message="power meter in snapshot")
    assert fake_ha.received_messages("subscribe_entities")[-1].get("entity_ids") is None


# ---------------------------------------------------------------------------
# call_service, origin, errors
# ---------------------------------------------------------------------------

async def test_call_service_returns_context_and_origin_is_recorded(fake_ha: FakeHA, make_client, store):
    client = make_client(fake_ha.url, store=store)
    await start_connected(client)
    await wait_until(lambda: store.get_raw(BED) is not None, message="snapshot")

    result = await client.call_service(
        "light", "turn_on", {"brightness": 128}, target={"entity_id": BED}, origin="user:phone"
    )

    assert result.context_id
    assert client.origin_of(result.context_id) == "user:phone"
    assert client.origin_of(None) is None
    assert client.origin_of("unknown-context") is None
    assert fake_ha.state_of(BED)["context"]["id"] == result.context_id

    # The state diff carries the same context id, so the store can attribute it.
    await wait_until(lambda: store.get_raw(BED).context_id == result.context_id, message="diff with context")
    assert store.get_raw(BED).state == "on"
    assert store.get_raw(BED).attributes["brightness"] == 128
    assert client.origin_of(store.get_raw(BED).context_id) == "user:phone"
    assert client.calls_total == 1
    assert client.calls_failed == 0


async def test_call_service_default_origin_is_user(fake_ha: FakeHA, make_client):
    client = make_client(fake_ha.url, entity_ids=None)
    await start_connected(client)

    result = await client.call_service("switch", "toggle", target={"entity_id": "switch.decorative_lights"})
    assert client.origin_of(result.context_id) == "user"


async def test_call_when_disconnected_raises_connection_error(fake_ha: FakeHA, make_client):
    client = make_client(fake_ha.url)  # never started
    with pytest.raises(HAConnectionError):
        await client.call_service("light", "turn_on", target={"entity_id": BED})
    assert client.calls_failed == 1


async def test_call_timeout_raises_hatimeout_and_connection_survives(fake_ha: FakeHA, make_client, store):
    client = make_client(fake_ha.url, store=store)
    await start_connected(client)
    fake_ha.set_response_delay(1.0, ["call_service"])

    with pytest.raises(HATimeoutError):
        await client.call_service("light", "turn_on", target={"entity_id": BED}, timeout=0.2)
    assert client.calls_failed == 1
    assert client.connected  # a slow command does not drop the connection

    # The late answer for the timed-out id is ignored; later calls still work.
    fake_ha.set_response_delay(0)
    result = await client.call_service("light", "turn_off", target={"entity_id": CEILING}, timeout=TIMEOUT)
    assert result.context_id


async def test_ha_error_result_raises_hacommanderror(fake_ha: FakeHA, make_client, store):
    client = make_client(fake_ha.url, store=store)
    await start_connected(client)
    await wait_until(lambda: store.get_raw(KITCHEN) is not None, message="snapshot")
    fake_ha.fail_call_service("boom", code="home_assistant_error", times=1)

    with pytest.raises(HACommandError) as info:
        await client.call_service("light", "turn_off", target={"entity_id": KITCHEN})
    assert info.value.code == "home_assistant_error"
    assert info.value.message == "boom"
    assert client.calls_failed == 1
    assert fake_ha.state_of(KITCHEN)["state"] == "on"  # failed call changed nothing


async def test_unknown_service_raises_hacommanderror(fake_ha: FakeHA, make_client):
    client = make_client(fake_ha.url, entity_ids=None)
    await start_connected(client)

    with pytest.raises(HACommandError) as info:
        await client.call_service("lock", "unlock", target={"entity_id": "lock.front_door"})
    assert info.value.code == "not_found"


# ---------------------------------------------------------------------------
# Reconnect and keepalive
# ---------------------------------------------------------------------------

async def test_reconnect_after_drop_restores_state_including_offline_changes(fake_ha: FakeHA, make_client, store):
    # A wider backoff keeps the disconnected window open long enough to observe it.
    client = make_client(fake_ha.url, store=store, backoff_base=0.5, backoff_max=1.0)
    events: list[bool] = []
    store.bus.subscribe("connection", lambda payload: events.append(payload["ha_connected"]))

    await start_connected(client)
    await wait_until(lambda: store.synced and len(store.raw_states()) == len(WHITELIST), message="snapshot")
    assert client.connect_count == 1

    await fake_ha.drop_all_connections()
    await wait_until(lambda: not store.ha_connected, message="disconnect seen")

    # Changes made while the backend is blind.
    await fake_ha.set_state(BED, "on", {"brightness": 55})
    await fake_ha.remove_state(HUMIDITY)

    await wait_until(lambda: client.connect_count == 2 and store.ha_connected, timeout=5, message="reconnect")
    await wait_until(lambda: store.get_raw(HUMIDITY) is None, message="removal applied by snapshot")

    bed = store.get_raw(BED)
    assert bed.state == "on"
    assert bed.attributes["brightness"] == 55
    assert client.disconnect_count == 1
    assert events == [True, False, True]


async def test_pong_timeout_triggers_reconnect(fake_ha: FakeHA, make_client, store):
    client = make_client(fake_ha.url, store=store, ping_interval=0.1, pong_timeout=0.1)
    fake_ha.set_respond_to_pings(False)
    await start_connected(client)

    await wait_until(lambda: client.disconnect_count >= 1, timeout=5, message="pong timeout disconnect")
    assert client.last_error and "pong timeout" in client.last_error

    # Answer pings again: the client must come back and stay up.
    fake_ha.set_respond_to_pings(True)
    await wait_until(lambda: client.connected and store.ha_connected, timeout=5, message="reconnect")
    connects = fake_ha.connection_count
    assert connects >= 2
    await asyncio.sleep(0.4)  # several ping intervals with pongs answered
    assert client.connected
    assert len(fake_ha.received_messages("ping")) >= 2


# ---------------------------------------------------------------------------
# Backoff
# ---------------------------------------------------------------------------

async def test_backoff_delay_bounds_and_cap(fake_ha: FakeHA):
    client = HAClient(fake_ha.url, VALID_TOKEN, backoff_base=1.0, backoff_max=60.0, jitter=0.3)
    rng_state = random.getstate()
    random.seed(1234)
    try:
        for attempt in range(0, 12):
            base = min(60.0, 1.0 * 2**attempt)
            samples = [client.backoff_delay(attempt) for _ in range(200)]
            assert all(base * 0.7 - 1e-9 <= s <= base + 1e-9 for s in samples), (attempt, min(samples), max(samples))
        # Early attempts double: attempt 0 <= 1s, attempt 3 <= 8s and above 5.6s.
        assert max(client.backoff_delay(0) for _ in range(100)) <= 1.0
        assert min(client.backoff_delay(3) for _ in range(100)) >= 5.6 - 1e-9
        # Capped at backoff_max with jitter below it.
        assert all(42.0 - 1e-9 <= client.backoff_delay(20) <= 60.0 for _ in range(100))
    finally:
        random.setstate(rng_state)


async def test_backoff_delay_large_attempt_stays_capped(fake_ha: FakeHA):
    """BACKEND BUG expected: 1.0 * 2**attempt overflows a float for attempt >= 1024, so a long
    HA outage (1024 consecutive failed reconnects) or the auth-failure path (attempt=10_000)
    raises OverflowError instead of returning the capped delay."""
    client = HAClient(fake_ha.url, VALID_TOKEN, backoff_base=1.0, backoff_max=60.0, jitter=0.0)
    assert client.backoff_delay(2000) == pytest.approx(60.0)
