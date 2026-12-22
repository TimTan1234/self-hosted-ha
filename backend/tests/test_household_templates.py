"""Confirmed household templates with a manual clock and isolated HA state."""
from __future__ import annotations

import asyncio
import tarfile
from pathlib import Path

import httpx
import pytest
from websockets.asyncio.client import connect

from app.automations.clock import ManualClock
from fake_ha import FakeHA
from support import PHONE_TOKEN, wait_until
from test_family_roundtrip import sample_home
from test_phase5 import run_backup
from test_scene_auto import (
    AUTH, KITCHEN, KITCHEN_ENT, START, TIMEOUT, act, advance, auto, calls, edit, get_scene,
    make, recv_until, running, scene, serving, set_raw, trig,
)

SENSOR = "kitchen.presence"
ENTITY = "binary_sensor.kitchen_occupancy"
FILTER = "kitchen.purifier_filter"
FILTER_ENTITY = "sensor.filter_life"
REMINDER = f"/api/devices/{FILTER}/filter-reminder"


@pytest.fixture
async def household(fake_ha: FakeHA, tmp_path: Path):
    cfg = tmp_path / "config"
    cfg.mkdir()
    (cfg / "devices.yaml").write_text("""\
rooms:
  - {id: kitchen, name: Kitchen}
  - {id: bedroom, name: Bedroom}
devices:
  kitchen.lights: {entity: light.kitchen_lights, room: kitchen, type: light}
  bedroom.light: {entity: light.bed_light, room: bedroom, type: light}
  kitchen.lamp: {entity: light.kitchen_lamp, room: kitchen, type: light}
  kitchen.plug: {entity: switch.decorative_lights, room: kitchen, type: switch, display_as: light}
  kitchen.presence: {entity: binary_sensor.kitchen_occupancy, room: kitchen, type: binary_sensor}
  kitchen.motion: {entity: binary_sensor.movement_backyard, room: kitchen, type: binary_sensor}
  kitchen.purifier_filter: {entity: sensor.filter_life, room: kitchen, type: sensor, options: {precision: 0}}
  kitchen.humidity: {entity: sensor.humidity, room: kitchen, type: sensor}
""", encoding="utf-8")
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    async with asyncio.timeout(30):
        await fake_ha.set_state(ENTITY, "off", {"device_class": "occupancy"})
        await fake_ha.set_state(FILTER_ENTITY, "10.4", {"unit_of_measurement": "%"})
        await fake_ha.set_state("sensor.humidity", "10", {"unit_of_measurement": "%"})
        await fake_ha.set_state("light.kitchen_lamp", "off")
        yield cfg, str(tmp_path / "hub.db")


def vacancy(minutes=10, sensor=SENSOR, targets=None):
    block = auto(trig(sensor, to=False, for_minutes=minutes))
    block["vacancy_room"] = "kitchen"
    return scene("Kitchen lights", auto_block=block, actions=targets)


async def test_vacancy_requires_an_observed_departure_and_10_uninterrupted_minutes(fake_ha, household):
    async with running(fake_ha, *household) as env:
        created = await make(env, vacancy())
        assert created["auto"]["vacancy_room"] == "kitchen"
        await advance(env, 720)  # already empty at creation
        await set_raw(env, ENTITY, "on")
        await set_raw(env, ENTITY, "off")
        await advance(env, 599)
        await set_raw(env, ENTITY, "on")  # someone returns
        await advance(env, 60)
        await set_raw(env, ENTITY, "off")
        await advance(env, 599)
        assert calls(fake_ha) == []
        await advance(env, 1)
        assert calls(fake_ha) == [("light", "turn_off")]
        assert fake_ha.received_messages("call_service")[0]["target"] == {"entity_id": KITCHEN_ENT}
        assert (await get_scene(env, created["id"]))["auto_status"]["last_result"] == "ok"


async def test_offline_sensor_blocks_new_vacancy_targets_but_not_safe_edits(fake_ha, household):
    lamp, offline = "kitchen.lamp", "在线的人体存在传感器"  # the live check, not body validation, must reject
    async with running(fake_ha, *household) as env:
        sid = (await make(env, vacancy()))["id"]
        await set_raw(env, ENTITY, "unavailable")

        def put(body):
            return env.http.put(f"/api/scenes/{sid}", json=body)

        def paused(body):
            body["auto"]["enabled"] = False
            return body

        assert offline in (await put(vacancy(2))).text  # enabled: duration change
        assert offline in (await put(vacancy(targets=[act(lamp, "turn_off")]))).text  # enabled: new target
        renamed = vacancy()
        renamed["name"] = "新名称"
        await edit(env, sid, renamed)  # rename only
        await edit(env, sid, paused(vacancy()))  # turn auto-run off
        assert (await put(paused(vacancy(targets=[act("kitchen.plug", "turn_off")])))).status_code == 422
        assert offline in (await put(vacancy())).text  # disabled -> enabled
        def enable():
            return env.http.put(f"/api/scenes/{sid}/auto-enabled", json={"enabled": True})

        assert offline in (await enable()).text
        await set_raw(env, ENTITY, "off")
        assert (await enable()).status_code == 200
        assert (await edit(env, sid, vacancy(targets=[act(lamp, "turn_off")])))["auto"]["enabled"] is True
        assert calls(fake_ha) == []


@pytest.mark.parametrize("gap", ["unavailable", "unknown", "invalid", "reconnect", "expired", "removed"])
async def test_vacancy_cancels_on_gaps_and_never_catches_up(fake_ha, household, gap):
    async with running(fake_ha, *household) as env:
        await make(env, vacancy(1))
        await set_raw(env, ENTITY, "on")
        await set_raw(env, ENTITY, "off")
        await advance(env, 50)
        if gap in ("reconnect", "expired"):
            await fake_ha.drop_all_connections()
            await wait_until(lambda: not env.store.ha_connected, timeout=TIMEOUT)
            if gap == "expired":
                await advance(env, 10)
            await wait_until(lambda: env.store.ha_connected, timeout=TIMEOUT)
        elif gap == "removed":
            await fake_ha.remove_state(ENTITY)
            await wait_until(lambda: env.store.get_raw(ENTITY) is None, timeout=TIMEOUT)
            await set_raw(env, ENTITY, "on", {"device_class": "occupancy"})
        else:
            await set_raw(env, ENTITY, gap)
            await set_raw(env, ENTITY, "off")
        await advance(env, 120)
        assert calls(fake_ha) == []
        await set_raw(env, ENTITY, "on")
        await set_raw(env, ENTITY, "off")
        await advance(env, 60)
        assert calls(fake_ha) == [("light", "turn_off")]


async def test_vacancy_checks_room_targets_and_duplicate_creates_under_lock(fake_ha, household):
    async with running(fake_ha, *household) as env:
        for body in (
            vacancy(0), vacancy(1.1), vacancy(1441), vacancy(sensor="kitchen.motion"),
            vacancy(targets=[act("kitchen.plug", "turn_off")]),
            vacancy(targets=[act(KITCHEN, "turn_on")]),
            vacancy(targets=[act("bedroom.light", "turn_off")]),
            vacancy(targets=[act(KITCHEN, "turn_off")] * 2),
        ):
            res = await env.http.post("/api/scenes", json=body)
            assert res.status_code == 422, res.text
        attempts = await asyncio.gather(*(env.http.post("/api/scenes", json=vacancy()) for _ in range(2)))
        assert sorted(a.status_code for a in attempts) == [201, 409]
        sid = next(a.json()["id"] for a in attempts if a.status_code == 201)
        # A scene edit without "auto" retains the room guard.
        res = await env.http.put(f"/api/scenes/{sid}", json=scene(actions=[act("bedroom.light", "turn_off")]))
        assert res.status_code == 422
        await set_raw(env, ENTITY, "on")
        await set_raw(env, ENTITY, "off")
        res = await env.http.put(f"/api/devices/{KITCHEN}/room", json={"room": "bedroom"})
        assert res.status_code == 200
        await advance(env, 600)
        assert calls(fake_ha) == []
        assert "房间" in (await get_scene(env, sid))["auto_status"]["last_error"]


async def test_vacancy_edit_and_restart_discard_old_timers(fake_ha, household):
    async with running(fake_ha, *household) as env:
        sid = (await make(env, vacancy()))["id"]
        await set_raw(env, ENTITY, "on")
        await set_raw(env, ENTITY, "off")
        legacy = vacancy(2)
        del legacy["auto"]["vacancy_room"]
        assert (await edit(env, sid, legacy))["auto"]["vacancy_room"] == "kitchen"
        await advance(env, 600)
        await set_raw(env, ENTITY, "on")
        await set_raw(env, ENTITY, "off")
        await advance(env, 119)
    async with running(fake_ha, *household) as env:
        await advance(env, 600)
        assert calls(fake_ha) == []
        await set_raw(env, ENTITY, "on")
        await set_raw(env, ENTITY, "off")
        await advance(env, 120)
        assert calls(fake_ha) == [("light", "turn_off")]


async def test_filter_is_shared_precise_persistent_and_removable_offline(fake_ha, household):
    async with running(fake_ha, *household) as env:
        updates = []
        env.store.bus.subscribe("device_update", updates.append)
        resp = await env.http.put(REMINDER, json={"threshold": 10, "previous": None})
        assert resp.status_code == 200, resp.text
        assert resp.json()["value"] == 10 and resp.json()["filter_level"] == 10.4
        assert updates[-1]["state"]["filter_threshold"] == 10
        stale = await env.http.put(REMINDER, json={"threshold": 25, "previous": None})
        assert stale.status_code == 409
    async with running(fake_ha, *household) as env:
        assert env.store.device_state(FILTER)["filter_threshold"] == 10
        for raw in ("0", "10", "100", "100.1", "-1", "NaN", "inf", "none", "unknown", "unavailable"):
            await set_raw(env, FILTER_ENTITY, raw)
            expected = float(raw) if raw in ("0", "10", "100") else None
            assert env.store.device_state(FILTER)["filter_level"] == expected
        assert (await env.http.put(REMINDER, json={"threshold": 5, "previous": 10})).status_code == 422
        assert (await env.http.put(REMINDER, json={"threshold": None, "previous": 10})).status_code == 200
    async with running(fake_ha, *household) as env:
        assert env.store.device_state(FILTER)["filter_threshold"] is None
        assert calls(fake_ha) == []


async def test_filter_rejects_bad_thresholds_unrelated_sensors_and_units(fake_ha, household):
    async with running(fake_ha, *household) as env:
        for threshold in (True, -1, 101, 0.5, "10"):
            res = await env.http.put(REMINDER, json={"threshold": threshold, "previous": None})
            assert res.status_code == 422
        body = {"threshold": 10, "previous": None}
        for alias in ("kitchen.humidity", KITCHEN):
            assert (await env.http.put(f"/api/devices/{alias}/filter-reminder", json=body)).status_code == 422
        assert (await env.http.put(REMINDER, json={"threshold": 10})).status_code == 422
        assert (await env.http.put(REMINDER, json=body, headers={"authorization": "Bearer invalid"})).status_code == 401
        for previous, threshold in [(None, 0), (0, 100), (100, None)]:
            res = await env.http.put(REMINDER, json={"threshold": threshold, "previous": previous})
            assert res.status_code == 200 and res.json()["filter_threshold"] == threshold
        await set_raw(env, FILTER_ENTITY, "2", {"unit_of_measurement": "h"})
        assert (await env.http.put(REMINDER, json=body)).status_code == 422
        await set_raw(env, FILTER_ENTITY, "3", {"unit_of_measurement": "%", "device_class": "humidity"})
        assert (await env.http.put(REMINDER, json=body)).status_code == 422
        await set_raw(env, FILTER_ENTITY, "4", {"device_class": None, "friendly_name": "滤芯已用"})
        assert (await env.http.put(REMINDER, json=body)).status_code == 422
        assert calls(fake_ha) == []


async def test_two_phones_receive_threshold_and_raw_updates_without_commands(fake_ha, household):
    async with serving(fake_ha, *household, ManualClock(START, tz="UTC")) as port:
        url = f"ws://127.0.0.1:{port}/ws?token={PHONE_TOKEN}"
        async with (
            httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=TIMEOUT, headers=AUTH) as http,
            connect(url, open_timeout=TIMEOUT) as first, connect(url, open_timeout=TIMEOUT) as second,
        ):
            for phone in (first, second):
                initial = (await recv_until(phone, lambda m: m["type"] == "snapshot"))[-1]
                assert initial["devices"][FILTER]["filter_threshold"] is None
            assert (await http.put(REMINDER, json={"threshold": 10, "previous": None})).status_code == 200
            await fake_ha.set_state(FILTER_ENTITY, "10")
            for phone in (first, second):
                events = await recv_until(phone, lambda m: m.get("state", {}).get("filter_level") == 10)
                states = [m["state"] for m in events if m.get("alias") == FILTER]
                assert [s["filter_level"] for s in states] == [10.4, 10]
                assert all(s["filter_threshold"] == 10 for s in states)
            assert calls(fake_ha) == []


async def test_filter_setting_is_bound_to_the_same_entity_after_restart(fake_ha, household):
    async with running(fake_ha, *household) as env:
        assert (await env.http.put(REMINDER, json={"threshold": 10, "previous": None})).status_code == 200
    path = household[0] / "devices.yaml"
    path.write_text(path.read_text().replace(FILTER_ENTITY, "sensor.replacement_filter"), encoding="utf-8")
    await fake_ha.set_state("sensor.replacement_filter", "1", {"unit_of_measurement": "%"})
    async with running(fake_ha, *household) as env:
        assert env.store.device_state(FILTER)["filter_threshold"] is None


async def test_household_backup_preserves_both_settings_and_never_replays_a_hold(tmp_path, fake_ha):
    async with asyncio.timeout(40):
        devices = await sample_home(tmp_path, fake_ha)  # real layout, synthetic entity IDs
        source, lamp, cartridge = "gaming_room.presence", "gaming_room.monitor_light", "living_room.purifier_filter"
        occupancy = devices[source]["entity"]
        await fake_ha.set_state(occupancy, "on")
        await fake_ha.set_state(devices[cartridge]["entity"], "10", {"unit_of_measurement": "%"})
        tmp_path.joinpath("ha").mkdir()
        tree = {"config": tmp_path / "config", "db": tmp_path / "data/hub.db", "ha": tmp_path / "ha"}
        async with running(fake_ha, tree["config"], str(tree["db"])) as env:
            body = vacancy(sensor=source, targets=[act(lamp, "turn_off")])
            body["auto"]["vacancy_room"] = "gaming_room"
            body["name"] = "游戏室无人关灯"
            created = await make(env, body)
            result = await env.http.put(f"/api/devices/{cartridge}/filter-reminder",
                                        json={"threshold": 10, "previous": None})
            assert result.status_code == 200
            await set_raw(env, occupancy, "off")
            await advance(env, 580)
            backup = await asyncio.to_thread(run_backup, tree, tmp_path / "archives")
            assert backup.returncode == 0, backup.stderr
        restored = tmp_path / "restored"
        with tarfile.open(next((tmp_path / "archives").glob("*.tar.gz"))) as archive:
            archive.extractall(restored, filter="data")
        async with running(fake_ha, restored / "config", str(restored / "data/hub.db")) as env:
            assert env.store.device_state(cartridge)["filter_threshold"] == 10
            assert (await get_scene(env, created["id"]))["auto"] == created["auto"]
            await advance(env, 600)
            assert not calls(fake_ha)
            await set_raw(env, occupancy, "on")
            await set_raw(env, occupancy, "off")
            await advance(env, 600)
            [call] = fake_ha.received_messages("call_service")
            assert call["service"] == "turn_off" and call["target"]["entity_id"] == devices[lamp]["entity"]
