"""Short-lived household controls, exercised against FakeHA with an injected clock."""
import asyncio
import pytest

from support import wait_until
from test_scenes_crud import KITCHEN, KITCHEN_ENT, write_scene_config
from test_schedules import UNTIL_1AM, calls, clock_at, create, goto, kl, one, sbody, scheduling


async def change_skip(s, item, skip=True):
    due = (item.get("skip") or item.get("next_phases") or {}).get("at", item["next_run"])
    async with asyncio.timeout(5):
        return await s.http.put(f"/api/schedules/{item['id']}/skip", json={
            "skip": skip, "due": due, "version": item["version"],
        })


async def test_skip_single_is_revocable_and_bound_to_version_and_date(fake_ha, tmp_path):
    cfg = write_scene_config(tmp_path)
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, ":memory:", clock_at("2026-12-07 07:58")) as s:
        item = await create(s, sbody(id="work"))
        stale = dict(item, next_run=kl("2026-12-14 08:00").isoformat())
        assert (await change_skip(s, stale)).status_code == 409
        skipped = (await change_skip(s, item)).raise_for_status().json()
        assert skipped["next_run"] == stale["next_run"]
        assert (await change_skip(s, item)).status_code == 412
        assert (await s.http.put("/api/schedules/work", json=sbody(at="06:30"))).status_code == 409
        undo = (await change_skip(s, skipped, False)).raise_for_status().json()
        assert undo["next_run"] == item["next_run"] and "skip" not in undo
        await goto(s, kl("2026-12-07 08:00"))
        assert calls(fake_ha) == [("light", "turn_on")]


async def test_cross_midnight_skip_persists_and_does_not_trigger_a_missed_notice(fake_ha, tmp_path):
    cfg, db = write_scene_config(tmp_path), str(tmp_path / "hub.db")
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, db, clock_at("2026-12-07 21:00")) as s:
        item = await create(s, sbody(id="night", days=[1, 2], at="22:00", until=UNTIL_1AM))
        skipped = (await change_skip(s, item)).raise_for_status().json()
        assert skipped["skip"] == {"at": kl("2026-12-07 22:00").isoformat(),
                                    "until": kl("2026-12-08 01:00").isoformat()}
        assert skipped["next_run"] == kl("2026-12-08 22:00").isoformat()
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, db, clock_at("2026-12-08 00:30")) as s:
        again = await one(s, "night")
        assert again["skip"] == skipped["skip"] and "missed" not in again
        assert (await change_skip(s, again, False)).status_code == 409
        await goto(s, kl("2026-12-08 01:00"))
        assert not calls(fake_ha)
        assert "skip" not in await one(s, "night")
        await goto(s, kl("2026-12-08 22:00"))
        await goto(s, kl("2026-12-09 01:00"))
        assert calls(fake_ha) == [("light", "turn_on"), ("light", "turn_off")]


async def test_skipping_next_start_keeps_current_end(fake_ha, tmp_path):
    cfg = write_scene_config(tmp_path)
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, ":memory:", clock_at("2026-12-07 21:55")) as s:
        await create(s, sbody(id="night", days=[1, 2], at="22:00", until=UNTIL_1AM))
        await goto(s, kl("2026-12-07 22:00"))
        s.clock.advance(1)
        current = await one(s, "night")
        item = (await change_skip(s, current)).raise_for_status().json()
        assert item["skip"]["until"] == kl("2026-12-09 01:00").isoformat()
        assert item["next_run"] == kl("2026-12-08 01:00").isoformat()
        await goto(s, kl("2026-12-08 01:00"))
        await goto(s, kl("2026-12-08 22:00"))
        await goto(s, kl("2026-12-09 01:00"))
        assert calls(fake_ha) == [("light", "turn_on"), ("light", "turn_off")]


async def test_skip_survives_pause_and_late_callback(fake_ha, tmp_path):
    cfg = write_scene_config(tmp_path)
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, ":memory:", clock_at("2026-12-07 07:56")) as s:
        item = await create(s, sbody(id="work", days=[1, 2]))
        skipped = (await change_skip(s, item)).raise_for_status().json()
        for enabled in (False, True):
            response = await s.http.put("/api/schedules/work/enabled", json={"enabled": enabled})
            assert response.raise_for_status().json()["skip"] == skipped["skip"]
        await goto(s, kl("2026-12-07 08:02"))
        assert not calls(fake_ha)
        assert "skip" not in await one(s, "work")
        await goto(s, kl("2026-12-08 08:00"))
        assert calls(fake_ha) == [("light", "turn_on")]


async def timer(s, minutes=15, old=None, *, extend=False, alias=KITCHEN):
    return await s.http.put(f"/api/countdowns/{alias}", json={
        "minutes": minutes, "expected": old and old["id"], "extend": extend,
    })


async def cancel(s, item):
    return await s.http.delete(f"/api/countdowns/{KITCHEN}", headers={"If-Match": f'"{item["id"]}"'})


async def timers(s):
    return (await s.http.get("/api/countdowns")).raise_for_status().json()


async def settled(s, status=None):
    async with asyncio.timeout(5):
        while True:
            items = await timers(s)
            if items and status and items[0]["status"] == status:
                return items[0]
            if not items and not status:
                return
            await asyncio.sleep(.01)


async def test_countdown_survives_restart_and_closes_once(fake_ha, tmp_path):
    cfg, db = write_scene_config(tmp_path), str(tmp_path / "hub.db")
    await fake_ha.set_state(KITCHEN_ENT, "on")
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, db, clock_at("2026-12-07 23:50")) as s:
        first = (await timer(s)).raise_for_status().json()
        assert not any(k.startswith("_") for k in first)
        assert first["source"] and first["due"] == kl("2026-12-08 00:05").isoformat()
        assert (await timer(s, 60)).status_code == 409
        second = (await timer(s, 30, first, extend=True)).raise_for_status().json()
        assert second["due"] == kl("2026-12-08 00:35").isoformat()
        assert (await cancel(s, first)).status_code == 409
        assert (await s.http.delete(f"/api/countdowns/{KITCHEN}")).status_code == 409
        s.clock.advance(900)
        assert await timers(s) == [second] and not calls(fake_ha)
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, db, clock_at("2026-12-08 00:34")) as s:
        assert await timers(s) == [second]
        s.clock.advance(60)
        await settled(s)
        assert calls(fake_ha) == [("light", "turn_off")]
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, db, clock_at("2026-12-08 00:39")) as s:
        assert not await timers(s)
        assert calls(fake_ha) == [("light", "turn_off")]


async def test_countdown_racing_family_operations_never_replace_blindly(fake_ha, tmp_path):
    cfg = write_scene_config(tmp_path)
    await fake_ha.set_state(KITCHEN_ENT, "on")
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, ":memory:", clock_at("2026-12-07 07:40")) as s:
        responses = await asyncio.gather(timer(s), timer(s, 30))
        assert sorted(r.status_code for r in responses) == [200, 409]
        old, = await timers(s)
        longer, removed = await asyncio.gather(timer(s, 15, old, extend=True), cancel(s, old))
        assert (longer.status_code, removed.status_code) in ((200, 409), (409, 204))
        if longer.is_success:
            assert (await cancel(s, longer.json())).status_code == 204
        assert not await timers(s)
        s.clock.advance(3600)
        assert not calls(fake_ha)


async def test_turning_off_then_back_on_drops_deadline(fake_ha, tmp_path):
    cfg = write_scene_config(tmp_path)
    await fake_ha.set_state(KITCHEN_ENT, "on")
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, ":memory:", clock_at("2026-12-07 07:40")) as s:
        (await timer(s)).raise_for_status()
        await fake_ha.set_state(KITCHEN_ENT, "off")
        await fake_ha.set_state(KITCHEN_ENT, "on")
        await settled(s)
        await wait_until(lambda: s.store.device_state(KITCHEN)["on"])
        s.clock.advance(900)
        assert not await timers(s) and not calls(fake_ha)


@pytest.mark.parametrize("case", ["overdue", "new_on", "offline", "delayed", "failure"])
async def test_uncertain_close_requires_review_and_never_retries(case, fake_ha, tmp_path):
    cfg, db = write_scene_config(tmp_path), str(tmp_path / "hub.db")
    await fake_ha.set_state(KITCHEN_ENT, "on")
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, db, clock_at("2026-12-07 07:40")) as s:
        first = (await timer(s)).raise_for_status().json()
    if case == "new_on":
        await fake_ha.set_state(KITCHEN_ENT, "off")
        await fake_ha.set_state(KITCHEN_ENT, "on")
    if case == "offline":
        await fake_ha.set_state(KITCHEN_ENT, "unavailable")
    if case == "failure":
        fake_ha.fail_call_service()
    start = "07:56" if case == "overdue" else "07:54"
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, db, clock_at("2026-12-07 " + start)) as s:
        s.clock.advance(120 if case == "delayed" else 60)
        item = await settled(s, "review")
        assert item["reason"] and item["id"] != first["id"]
        assert (await cancel(s, first)).status_code == 409
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, db, clock_at("2026-12-07 09:00")) as s:
        assert await timers(s) == [item]
        assert (await cancel(s, item)).status_code == 204
        assert not await timers(s)
        assert len(calls(fake_ha)) == (1 if case == "failure" else 0)


async def test_only_confirmed_ordinary_lights_and_fans(fake_ha, tmp_path):
    cfg = write_scene_config(tmp_path)
    with (cfg / "devices.yaml").open("a", encoding="utf-8") as f:
        f.write("  hall.fan: {type: fan, entity: fan.hall}\n")
    await fake_ha.set_state(KITCHEN_ENT, "off")
    await fake_ha.set_state("switch.decorative_lights", "on")
    await fake_ha.set_state("fan.hall", "on")
    async with asyncio.timeout(12), scheduling(fake_ha, cfg, ":memory:", clock_at("2026-12-07 07:40")) as s:
        for alias in (KITCHEN, "hall.decor", "garage.charger", "living_room.ac", "missing"):
            assert (await timer(s, alias=alias)).status_code == 422
        for value in [1, -15, 15.5, True, "15", 0, 120]:
            assert (await timer(s, value, alias="hall.fan")).status_code == 422
        item = (await timer(s, 60, alias="hall.fan")).raise_for_status().json()
        assert await timers(s) == [item]
        s.clock.advance(3600)
        await settled(s)
        assert calls(fake_ha) == [("fan", "turn_off")]
