"""Self-tests for fake_ha.FakeHA, driven with a raw websockets client."""

from __future__ import annotations

import asyncio
import json

import httpx
import pytest
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

import time
from datetime import datetime, timezone
from typing import Any

from fake_ha import FAKE_USER_ID, VALID_TOKEN, FakeHA, authenticate

pytestmark = pytest.mark.asyncio

TIMEOUT = 2.0

SEEDED = {
    "light.bed_light",
    "light.ceiling_lights",
    "light.kitchen_lights",
    "climate.hvac",
    "climate.ecobee",
    "cover.kitchen_window",
    "cover.living_room_window",
    "fan.ceiling_fan",
    "fan.living_room_fan",
    "fan.percentage_full_fan",
    "fan.percentage_limited_fan",
    "fan.preset_only_limited_fan",
    "fan.legacy_fan",
    "light.standalone_onoff_light",
    "light.ct_only_light",
    "light.hs_only_light",
    "light.legacy_light",
    "sensor.outside_temperature",
    "sensor.outside_humidity",
    "switch.decorative_lights",
    "binary_sensor.movement_backyard",
    "sensor.power_meter",
    "sun.sun",
}


async def recv_json(ws, timeout: float = TIMEOUT):
    return json.loads(await asyncio.wait_for(ws.recv(), timeout))


async def send_json(ws, payload: dict) -> None:
    await ws.send(json.dumps(payload))


async def recv_result(ws, msg_id: int, timeout: float = TIMEOUT) -> tuple[dict, list[dict]]:
    """Read until the result for ``msg_id``. Real HA may push the state diff before the result, so
    tests must not assume an order. Returns (result, events seen before it)."""
    events: list[dict] = []
    while True:
        msg = await recv_json(ws, timeout)
        if msg.get("id") == msg_id and msg.get("type") == "result":
            return msg, events
        if msg.get("type") == "event":
            events.append(msg)


# ---------------------------------------------------------------------------
# Handshake
# ---------------------------------------------------------------------------

async def test_auth_ok(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        # authenticate() reads auth_required itself, so do not read it here first.
        reply = await authenticate(ws, valid_token)
        assert reply == {"type": "auth_ok", "ha_version": fake_ha.ha_version}


async def test_auth_invalid_then_closed(fake_ha, invalid_token):
    async with connect(fake_ha.url) as ws:
        reply = await authenticate(ws, invalid_token)
        assert reply["type"] == "auth_invalid"
        with pytest.raises(ConnectionClosed):
            await asyncio.wait_for(ws.recv(), TIMEOUT)


async def test_command_before_auth_is_rejected(fake_ha):
    async with connect(fake_ha.url) as ws:
        await recv_json(ws)  # auth_required
        await send_json(ws, {"id": 1, "type": "ping"})
        reply = await recv_json(ws)
        assert reply["type"] == "auth_invalid"


async def test_wrong_path_is_rejected(fake_ha):
    wrong = fake_ha.url.replace("/api/websocket", "/websocket")
    with pytest.raises(InvalidStatus):
        async with connect(wrong):
            pass


async def test_connection_count_and_received_recorded(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 5, "type": "ping"})
        assert (await recv_json(ws))["type"] == "pong"
    assert fake_ha.connection_count == 1
    auth_msgs = fake_ha.received_messages("auth")
    assert auth_msgs and auth_msgs[0]["access_token"] == VALID_TOKEN
    assert fake_ha.received_messages("ping") == [{"id": 5, "type": "ping"}]
    fake_ha.clear_received()
    assert fake_ha.received_messages() == []


# ---------------------------------------------------------------------------
# Basic commands
# ---------------------------------------------------------------------------

async def test_ping_pong(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 7, "type": "ping"})
        assert await recv_json(ws) == {"id": 7, "type": "pong"}


async def test_unknown_command_gets_error_result(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 3, "type": "no_such_command"})
        reply = await recv_json(ws)
        assert reply["id"] == 3
        assert reply["type"] == "result"
        assert reply["success"] is False


async def test_get_states_lists_seeded_entities(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 1, "type": "get_states"})
        reply = await recv_json(ws)
    assert reply["id"] == 1 and reply["success"] is True
    states = {s["entity_id"]: s for s in reply["result"]}
    assert set(states) == SEEDED
    bed = states["light.bed_light"]
    assert bed["state"] == "off"
    assert bed["attributes"]["friendly_name"] == "Bed Light"
    assert isinstance(bed["last_changed"], str)
    assert bed["context"]["user_id"] is None


async def test_registry_lists_return_canned_data(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        expectations = {
            "config/area_registry/list": ("area_id", "living_room"),
            "config/device_registry/list": ("id", "dev_bed_light"),
            "config/entity_registry/list": ("entity_id", "light.bed_light"),
        }
        for idx, (command, (key, expected)) in enumerate(expectations.items(), start=10):
            await send_json(ws, {"id": idx, "type": command})
            reply = await recv_json(ws)
            assert reply["id"] == idx and reply["success"] is True
            assert isinstance(reply["result"], list) and reply["result"]
            assert expected in {item[key] for item in reply["result"]}


# ---------------------------------------------------------------------------
# subscribe_entities
# ---------------------------------------------------------------------------

async def test_subscribe_entities_initial_snapshot(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 1, "type": "subscribe_entities"})

        result = await recv_json(ws)
        assert result == {"id": 1, "type": "result", "success": True, "result": None}

        event = await recv_json(ws)
        assert event["id"] == 1 and event["type"] == "event"
        snapshot = event["event"]["a"]
        assert set(snapshot) == SEEDED
        ceiling = snapshot["light.ceiling_lights"]
        assert ceiling["s"] == "on"
        assert ceiling["a"]["brightness"] == 180
        assert isinstance(ceiling["c"], str)
        assert isinstance(ceiling["lc"], float)
        assert "lu" not in ceiling  # real HA omits lu when it equals lc


async def test_subscribe_entities_filter_limits_snapshot_and_diffs(fake_ha, valid_token):
    wanted = {"light.bed_light", "sensor.outside_temperature"}
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 1, "type": "subscribe_entities", "entity_ids": sorted(wanted)})
        assert (await recv_json(ws))["success"] is True
        snapshot = (await recv_json(ws))["event"]["a"]
        assert set(snapshot) == wanted

        # Changes to an entity outside the filter must not produce an event.
        await fake_ha.set_state("sensor.power_meter", "1500")
        await send_json(ws, {"id": 2, "type": "ping"})
        assert await recv_json(ws) == {"id": 2, "type": "pong"}

        # Changes inside the filter do.
        await fake_ha.set_state("light.bed_light", "on", {"brightness": 10})
        event = await recv_json(ws)
        assert event["id"] == 1
        assert set(event["event"]["c"]) == {"light.bed_light"}


async def test_call_service_diff_carries_matching_context_id(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 1, "type": "subscribe_entities", "entity_ids": ["light.bed_light"]})
        await recv_json(ws)  # result
        await recv_json(ws)  # snapshot

        await send_json(
            ws,
            {
                "id": 2,
                "type": "call_service",
                "domain": "light",
                "service": "turn_on",
                "target": {"entity_id": "light.bed_light"},
                "service_data": {"brightness": 128},
            },
        )
        # Real HA: the state diff is pushed before the command result (verified in probe_real_ha.py).
        result, events = await recv_result(ws, 2)
        assert result["success"] is True
        context = result["result"]["context"]
        assert context["parent_id"] is None
        assert context["user_id"] == FAKE_USER_ID
        assert isinstance(context["id"], str) and context["id"]
        if not events:
            event = await recv_json(ws)
            events = [event]
        event = events[0]
        assert event["id"] == 1 and event["type"] == "event"
        entry = event["event"]["c"]["light.bed_light"]
        assert "-" not in entry
        diff = entry["+"]
        assert diff["s"] == "on"
        assert diff["a"] == {"brightness": 128}
        # diff context is an object {id, user_id} (real HA); snapshot context is a plain id
        assert diff["c"] == {"id": context["id"], "user_id": FAKE_USER_ID}

    st = fake_ha.state_of("light.bed_light")
    assert st["state"] == "on"
    assert st["attributes"]["brightness"] == 128
    assert st["context"]["id"] == context["id"]
    assert st["context"]["user_id"] == FAKE_USER_ID


@pytest.mark.parametrize(
    "domain, service, data, entity_id, expected_state, expected_attrs",
    [
        ("light", "toggle", {}, "light.bed_light", "on", {"brightness": 255}),
        ("light", "turn_off", {}, "light.kitchen_lights", "off", {}),
        ("switch", "toggle", {}, "switch.decorative_lights", "off", {}),
        ("climate", "set_hvac_mode", {"hvac_mode": "heat"}, "climate.hvac", "heat", {}),
        ("climate", "set_temperature", {"temperature": 24}, "climate.hvac", "cool", {"temperature": 24.0}),
        # kitchen window has no set_position (feature bit 4 missing): use the living room window
        ("cover", "set_cover_position", {"position": 30}, "cover.living_room_window", "open", {"current_position": 30}),
        ("cover", "close_cover", {}, "cover.kitchen_window", "closed", {"current_position": 0}),
        ("cover", "open_cover", {}, "cover.kitchen_window", "open", {"current_position": 100}),
    ],
)
async def test_call_service_applies_state_with_context(
    fake_ha, valid_token, domain, service, data, entity_id, expected_state, expected_attrs
):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 1, "type": "subscribe_entities", "entity_ids": [entity_id]})
        await recv_json(ws)
        await recv_json(ws)

        await send_json(
            ws,
            {
                "id": 2,
                "type": "call_service",
                "domain": domain,
                "service": service,
                "target": {"entity_id": entity_id},
                "service_data": data,
            },
        )
        result, events = await recv_result(ws, 2)
        assert result["success"] is True
        context_id = result["result"]["context"]["id"]
        if not events:
            events = [await recv_json(ws)]
        assert events[0]["event"]["c"][entity_id]["+"]["c"]["id"] == context_id

    st = fake_ha.state_of(entity_id)
    assert st["state"] == expected_state
    for key, value in expected_attrs.items():
        assert st["attributes"][key] == value
    assert st["context"]["id"] == context_id


async def test_call_service_invalid_hvac_mode_is_error_and_no_change(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(
            ws,
            {
                "id": 1,
                "type": "call_service",
                "domain": "climate",
                "service": "set_hvac_mode",
                "target": {"entity_id": "climate.hvac"},
                "service_data": {"hvac_mode": "plasma"},
            },
        )
        reply = await recv_json(ws)
        assert reply["success"] is False
        assert reply["error"]["code"] == "invalid_format"  # real HA (verified)
    assert fake_ha.state_of("climate.hvac")["state"] == "cool"


async def test_unsupported_service_returns_not_found(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(
            ws,
            {"id": 1, "type": "call_service", "domain": "lock", "service": "unlock", "target": {"entity_id": "lock.front"}},
        )
        reply = await recv_json(ws)
        assert reply["success"] is False
        assert reply["error"]["code"] == "not_found"


async def test_call_service_failure_changes_nothing(fake_ha, valid_token):
    fake_ha.fail_call_service("boom", code="home_assistant_error", times=1)
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 1, "type": "subscribe_entities", "entity_ids": ["light.kitchen_lights"]})
        await recv_json(ws)
        await recv_json(ws)

        call = {
            "type": "call_service",
            "domain": "light",
            "service": "turn_off",
            "target": {"entity_id": "light.kitchen_lights"},
        }
        await send_json(ws, {"id": 2, **call})
        reply = await recv_json(ws)
        assert reply == {
            "id": 2,
            "type": "result",
            "success": False,
            "error": {"code": "home_assistant_error", "message": "boom"},
        }
        # No state_changed event follows a failed call.
        await send_json(ws, {"id": 3, "type": "ping"})
        assert await recv_json(ws) == {"id": 3, "type": "pong"}
        assert fake_ha.state_of("light.kitchen_lights")["state"] == "on"

        # The failure was only armed for one call.
        await send_json(ws, {"id": 4, **call})
        ok, events = await recv_result(ws, 4)
        assert ok["success"] is True
        assert events[0]["event"]["c"]["light.kitchen_lights"]["+"]["s"] == "off"


# ---------------------------------------------------------------------------
# Physical changes, events, removals
# ---------------------------------------------------------------------------

async def test_set_state_physical_change_has_no_user(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 1, "type": "subscribe_entities", "entity_ids": ["binary_sensor.movement_backyard"]})
        await recv_json(ws)
        await recv_json(ws)

        await fake_ha.set_state("binary_sensor.movement_backyard", "on")
        event = await recv_json(ws)
        diff = event["event"]["c"]["binary_sensor.movement_backyard"]["+"]
        assert diff["s"] == "on"

    st = fake_ha.state_of("binary_sensor.movement_backyard")
    assert st["state"] == "on"
    assert st["context"]["user_id"] is None
    assert diff["c"] == st["context"]["id"]  # user-less context: plain id (real HA, verified)


async def test_subscribe_events_state_changed(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 1, "type": "subscribe_events", "event_type": "state_changed"})
        assert await recv_json(ws) == {"id": 1, "type": "result", "success": True, "result": None}

        await fake_ha.set_state("binary_sensor.movement_backyard", "on")
        event = await recv_json(ws)
        assert event["id"] == 1 and event["type"] == "event"
        body = event["event"]
        assert body["event_type"] == "state_changed"
        assert body["data"]["entity_id"] == "binary_sensor.movement_backyard"
        assert body["data"]["old_state"]["state"] == "off"
        assert body["data"]["new_state"]["state"] == "on"
        assert body["context"]["user_id"] is None
        assert body["context"]["id"] == body["data"]["new_state"]["context"]["id"]


async def test_remove_state_sends_removal(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 1, "type": "subscribe_entities", "entity_ids": ["sensor.power_meter"]})
        await recv_json(ws)
        await recv_json(ws)

        await fake_ha.remove_state("sensor.power_meter")
        event = await recv_json(ws)
        assert event == {"id": 1, "type": "event", "event": {"r": ["sensor.power_meter"]}}

    assert fake_ha.state_of("sensor.power_meter") is None


# ---------------------------------------------------------------------------
# Test hooks: drops, silenced pings, delays, handshake refusal
# ---------------------------------------------------------------------------

async def test_drop_all_connections_then_server_still_accepts(fake_ha, valid_token):
    async with connect(fake_ha.url) as first, connect(fake_ha.url) as second:
        await authenticate(first, valid_token)
        await authenticate(second, valid_token)

        await fake_ha.drop_all_connections()

        for ws in (first, second):
            with pytest.raises(ConnectionClosed):
                await asyncio.wait_for(ws.recv(), TIMEOUT)

    async with connect(fake_ha.url) as ws:
        assert (await authenticate(ws, valid_token))["type"] == "auth_ok"


async def test_ping_can_be_silenced(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        fake_ha.set_respond_to_pings(False)
        await send_json(ws, {"id": 1, "type": "ping"})
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(ws.recv(), 0.3)

        fake_ha.set_respond_to_pings(True)
        await send_json(ws, {"id": 2, "type": "ping"})
        # The silenced ping was never answered, so the next pong is for id 2.
        assert await recv_json(ws) == {"id": 2, "type": "pong"}


async def test_response_delay_defers_only_selected_command(fake_ha, valid_token):
    fake_ha.set_response_delay(0.5, ["ping"])
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 1, "type": "ping"})
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(ws.recv(), 0.1)
        assert await recv_json(ws, timeout=2.0) == {"id": 1, "type": "pong"}

        # Other commands are not delayed.
        await send_json(ws, {"id": 2, "type": "get_states"})
        assert (await recv_json(ws, timeout=0.2))["id"] == 2


async def test_set_accepting_connections_false_refuses_handshake(fake_ha, valid_token):
    fake_ha.set_accepting_connections(False)
    with pytest.raises(InvalidStatus):
        async with connect(fake_ha.url):
            pass

    fake_ha.set_accepting_connections(True)
    async with connect(fake_ha.url) as ws:
        assert (await authenticate(ws, valid_token))["type"] == "auth_ok"


async def test_http_api_requires_token(fake_ha, valid_token):
    async with httpx.AsyncClient(trust_env=False) as client:
        unauth = await client.get(f"{fake_ha.http_url}/api/")
        assert unauth.status_code == 401

        headers = {"Authorization": f"Bearer {valid_token}"}
        root = await client.get(f"{fake_ha.http_url}/api/", headers=headers)
        assert root.status_code == 200
        assert root.json() == {"message": "API running."}

        one = await client.get(f"{fake_ha.http_url}/api/states/light.bed_light", headers=headers)
        assert one.status_code == 200
        assert one.json()["state"] == "off"

        missing = await client.get(f"{fake_ha.http_url}/api/states/light.nope", headers=headers)
        assert missing.status_code == 404


# ---------------------------------------------------------------------------
# New seeds: ecobee (heat_cool) and living room window
# ---------------------------------------------------------------------------

async def test_ecobee_and_living_room_window_seeded_and_controllable(fake_ha, valid_token):
    ecobee = fake_ha.state_of("climate.ecobee")
    assert ecobee["state"] == "heat_cool"
    assert ecobee["attributes"]["target_temp_low"] == 21  # real demo values
    assert ecobee["attributes"]["target_temp_high"] == 24
    window = fake_ha.state_of("cover.living_room_window")
    assert window["state"] == "open" and window["attributes"]["current_position"] == 70

    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(
            ws,
            {
                "id": 1,
                "type": "call_service",
                "domain": "climate",
                "service": "set_temperature",
                "target": {"entity_id": "climate.ecobee"},
                "service_data": {"target_temp_low": 19, "target_temp_high": 25},
            },
        )
        assert (await recv_json(ws))["success"] is True
        await send_json(
            ws,
            {
                "id": 2,
                "type": "call_service",
                "domain": "climate",
                "service": "set_temperature",
                "target": {"entity_id": "climate.ecobee"},
                "service_data": {},
            },
        )
        reply = await recv_json(ws)
        assert reply["success"] is False and reply["error"]["code"] == "invalid_format"

        await send_json(
            ws,
            {
                "id": 3,
                "type": "call_service",
                "domain": "cover",
                "service": "set_cover_position",
                "target": {"entity_id": "cover.living_room_window"},
                "service_data": {"position": 30},
            },
        )
        assert (await recv_json(ws))["success"] is True

    ecobee = fake_ha.state_of("climate.ecobee")
    assert ecobee["attributes"]["target_temp_low"] == 19 and ecobee["attributes"]["target_temp_high"] == 25
    window = fake_ha.state_of("cover.living_room_window")
    assert window["attributes"]["current_position"] == 30 and window["state"] == "open"


# ---------------------------------------------------------------------------
# history/history_during_period
# ---------------------------------------------------------------------------

def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


async def _history(ws, msg_id: int = 77, **args) -> dict[str, Any]:
    await send_json(ws, {"id": msg_id, "type": "history/history_during_period", **args})
    reply = await recv_json(ws)
    assert reply["id"] == msg_id
    return reply


async def test_history_sensor_series_in_ha_shape(fake_ha, valid_token):
    end = time.time()
    start = end - 86400
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        reply = await _history(
            ws,
            entity_ids=["sensor.outside_temperature"],
            start_time=_iso(start),
            end_time=_iso(end),
            minimal_response=True,
            no_attributes=True,
        )
    assert reply["success"] is True and reply["type"] == "result"
    entries = reply["result"]["sensor.outside_temperature"]
    # real HA (verified): every entry is compressed {"s", "lu"}; no_attributes drops "a"
    assert all(set(e) == {"s", "lu"} for e in entries)
    assert len(entries) >= 90  # synthetic 15-minute readings across 24h (see fake docstring)
    lus = [e["lu"] for e in entries]
    assert lus == sorted(lus) and start <= lus[0] <= end
    values = [float(e["s"]) for e in entries]
    assert 5 < min(values) and max(values) < 30
    assert max(values) - min(values) > 3  # a visible daily cycle


async def test_history_is_deterministic_and_non_sensors_have_current_state(fake_ha, valid_token):
    end = time.time()
    args = dict(entity_ids=["sensor.outside_humidity", "light.bed_light", "light.unknown"],
                start_time=_iso(end - 3600), end_time=_iso(end))
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        first = await _history(ws, **args)
        second = await _history(ws, msg_id=78, **args)
    assert first["result"] == second["result"]  # same absolute times, same readings
    assert set(first["result"]) == {"sensor.outside_humidity", "light.bed_light"}  # unknown omitted
    light = first["result"]["light.bed_light"]
    assert len(light) == 1
    assert light[0]["s"] == "off" and "lu" in light[0]
    assert "a" in light[0]  # attributes included unless no_attributes


async def test_history_defaults_to_last_24_hours_and_rejects_bad_times(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        default = await _history(ws, entity_ids=["sensor.outside_temperature"])
        assert len(default["result"]["sensor.outside_temperature"]) >= 90

        bad = await _history(ws, msg_id=2, entity_ids=["sensor.outside_temperature"], start_time="yesterday")
        assert bad["success"] is False and bad["error"]["code"] == "invalid_format"

        backwards = await _history(
            ws, msg_id=3, entity_ids=["sensor.outside_temperature"],
            start_time=_iso(time.time()), end_time=_iso(time.time() - 3600),
        )
        assert backwards["success"] is False and backwards["error"]["code"] == "invalid_format"
    assert fake_ha.errors == []


# ---------------------------------------------------------------------------
# Cover transition (opt-in)
# ---------------------------------------------------------------------------

async def test_cover_transition_steps_through_positions_with_same_context():
    fake = FakeHA(cover_step_seconds=0.05)
    await fake.start()
    try:
        cover = "cover.living_room_window"  # seeded open at position 70, as on the real demo
        async with connect(fake.url) as ws:
            await authenticate(ws, VALID_TOKEN)
            await send_json(ws, {"id": 1, "type": "subscribe_entities", "entity_ids": [cover]})
            await recv_json(ws)  # result
            await recv_json(ws)  # snapshot

            await send_json(
                ws,
                {"id": 2, "type": "call_service", "domain": "cover", "service": "close_cover",
                 "target": {"entity_id": cover}},
            )
            result, events = await recv_result(ws, 2)
            context_id = result["result"]["context"]["id"]
            # closing (1) + positions 60..10 (6) + final closed at 0 (1): stop at the final state
            while not events or events[-1]["event"]["c"][cover]["+"].get("s") != "closed":
                events.append(await recv_json(ws, timeout=2))

            first = events[0]["event"]["c"][cover]["+"]
            assert first["s"] == "closing" and first["c"]["id"] == context_id
            positions = [e["event"]["c"][cover]["+"]["a"]["current_position"] for e in events[1:]]
            assert positions == [60, 50, 40, 30, 20, 10, 0]  # 10 points per step, last is the final state
            assert all("c" not in e["event"]["c"][cover]["+"] for e in events[1:])  # context unchanged: no "c" (HA diff)
            final = events[-1]["event"]["c"][cover]["+"]
            assert final["s"] == "closed"

        st = fake.state_of(cover)
        assert st["state"] == "closed" and st["attributes"]["current_position"] == 0
        assert st["context"]["id"] == context_id
        assert fake.errors == []
    finally:
        await fake.stop()


async def test_cover_transition_is_off_by_default(fake_ha, valid_token):
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(
            ws,
            {"id": 1, "type": "call_service", "domain": "cover", "service": "close_cover",
             "target": {"entity_id": "cover.kitchen_window"}},
        )
        assert (await recv_json(ws))["success"] is True
    assert fake_ha.state_of("cover.kitchen_window")["state"] == "closed"


# ---------------------------------------------------------------------------
# Simulation (opt-in)
# ---------------------------------------------------------------------------

async def test_simulate_drifts_sensors_and_toggles_motion_as_physical_changes():
    fake = FakeHA(simulate=True, simulate_interval=0.02, seed=7)
    await fake.start()
    try:
        seen: list[dict[str, Any]] = []
        async with connect(fake.url) as ws:
            await authenticate(ws, VALID_TOKEN)
            await send_json(ws, {"id": 1, "type": "subscribe_events", "event_type": "state_changed"})
            await recv_json(ws)  # result

            def sensor_events() -> int:
                return sum(1 for m in seen if m["event"]["data"]["entity_id"].startswith("sensor."))

            def motion_events() -> int:
                return sum(1 for m in seen if m["event"]["data"]["entity_id"] == "binary_sensor.movement_backyard")

            async def collect() -> None:
                while sensor_events() < 3 or motion_events() < 1:
                    seen.append(json.loads(await ws.recv()))

            await asyncio.wait_for(collect(), 5)

        assert all(m["event"]["context"]["user_id"] is None for m in seen)
        assert fake.errors == []
    finally:
        await fake.stop()


# ---------------------------------------------------------------------------
# Dev HTTP endpoints
# ---------------------------------------------------------------------------

async def test_dev_endpoints_physical_change_failures_and_drop(fake_ha, valid_token):
    base = fake_ha.http_url
    async with httpx.AsyncClient(trust_env=False, timeout=TIMEOUT) as http:
        r = await http.post(
            f"{base}/_dev/set_state",
            params={"entity_id": "light.bed_light", "state": "on", "attrs": json.dumps({"brightness": 40})},
        )
        assert r.status_code == 200
        assert r.json()["state"]["state"] == "on"
        assert fake_ha.state_of("light.bed_light")["attributes"]["brightness"] == 40
        assert fake_ha.state_of("light.bed_light")["context"]["user_id"] is None

        async with connect(fake_ha.url) as ws:
            await authenticate(ws, valid_token)
            r = await http.post(f"{base}/_dev/fail_next_call", params={"message": "dev boom", "times": "1"})
            assert r.json()["armed"] == 1
            call = {"type": "call_service", "domain": "light", "service": "turn_off",
                    "target": {"entity_id": "light.bed_light"}}
            await send_json(ws, {"id": 1, **call})
            failed = await recv_json(ws)
            assert failed["success"] is False and failed["error"]["message"] == "dev boom"
            await send_json(ws, {"id": 2, **call})
            ok, _ = await recv_result(ws, 2)
            assert ok["success"] is True  # armed for one call only

            r = await http.post(f"{base}/_dev/drop")
            assert r.json()["dropped"] == 1
            with pytest.raises(ConnectionClosed):
                await asyncio.wait_for(ws.recv(), TIMEOUT)

        r = await http.post(f"{base}/_dev/accepting", params={"enabled": "0"})
        assert r.json()["accepting"] is False
        with pytest.raises(InvalidStatus):
            async with connect(fake_ha.url):
                pass
        r = await http.post(f"{base}/_dev/accepting", params={"enabled": "1"})
        assert r.json()["accepting"] is True

        status = (await http.get(f"{base}/_dev/status")).json()
        assert status["ok"] is True and status["cover_step_seconds"] == 0.0
        states = (await http.get(f"{base}/_dev/states")).json()
        assert any(s["entity_id"] == "climate.ecobee" for s in states)


async def test_dev_endpoints_reject_bad_input(fake_ha):
    base = fake_ha.http_url
    async with httpx.AsyncClient(trust_env=False, timeout=TIMEOUT) as http:
        missing = await http.post(f"{base}/_dev/set_state", params={"state": "on"})
        assert missing.status_code == 400 and "entity_id" in missing.json()["error"]

        not_json = await http.post(
            f"{base}/_dev/set_state", params={"entity_id": "light.bed_light", "state": "on", "attrs": "{nope"}
        )
        assert not_json.status_code == 400

        not_object = await http.post(
            f"{base}/_dev/set_state", params={"entity_id": "light.bed_light", "state": "on", "attrs": "[1]"}
        )
        assert not_object.status_code == 400

        bad_flag = await http.post(f"{base}/_dev/accepting", params={"enabled": "maybe"})
        assert bad_flag.status_code == 400

        unknown = await http.post(f"{base}/_dev/does_not_exist")
        assert unknown.status_code == 404
    assert fake_ha.state_of("light.bed_light")["state"] == "off"  # nothing was applied


async def test_diff_context_is_plain_id_without_user_and_object_with_user(fake_ha, valid_token):
    """Real HA (verified on 2026.11.3): a user-less change (physical) carries "c" as a plain id,
    a change made by an API call carries {id, user_id}."""
    async with connect(fake_ha.url) as ws:
        await authenticate(ws, valid_token)
        await send_json(ws, {"id": 1, "type": "subscribe_entities", "entity_ids": ["binary_sensor.movement_backyard"]})
        await recv_json(ws)
        await recv_json(ws)
        await fake_ha.set_state("binary_sensor.movement_backyard", "on")
        physical = (await recv_json(ws))["event"]["c"]["binary_sensor.movement_backyard"]["+"]["c"]
        assert isinstance(physical, str)
    # an API call (light.turn_on) carries the user, so its diff context is an object
    fake2 = FakeHA()
    await fake2.start()
    try:
        async with connect(fake2.url) as ws:
            await authenticate(ws, valid_token)
            await send_json(ws, {"id": 1, "type": "subscribe_entities", "entity_ids": ["light.bed_light"]})
            await recv_json(ws)
            await recv_json(ws)
            await send_json(ws, {"id": 2, "type": "call_service", "domain": "light", "service": "turn_on",
                                 "target": {"entity_id": "light.bed_light"}})
            _, events = await recv_result(ws, 2)
            if not events:
                events = [await recv_json(ws)]
            ctx = events[0]["event"]["c"]["light.bed_light"]["+"]["c"]
            assert ctx == {"id": ctx["id"], "user_id": FAKE_USER_ID}
    finally:
        await fake2.stop()
