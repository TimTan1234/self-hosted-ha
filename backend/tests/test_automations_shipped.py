"""The shipped example rules (app/automations/rules/) against FakeHA, with the repo config and a ManualClock.

  backyard_motion_light_on   motion after dark -> decorative lights on
  backyard_motion_light_off  no motion for 300 s -> decorative lights off (if on)
  night_ac_setpoint          23:30 and cooling -> setpoint 26
  evening_scene              15 min before sunset -> scene 'home'
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

from app.automations.engine import discover_rules
from fake_ha import FakeHA
from test_automations import BED_ENT, DECOR, DECOR_ENT, HVAC, HVAC_ENT, MOTION, MOTION_ENT, START, build_stack, events_for
from support import wait_until

SHIPPED = {"backyard_motion_light_on", "backyard_motion_light_off", "night_ac_setpoint", "evening_scene"}


def call_count(fake: FakeHA) -> int:
    return len(fake.received_messages("call_service"))


async def set_sun(s, state: str, next_setting: datetime | None = None) -> None:
    attrs = {"next_setting": next_setting.isoformat()} if next_setting else None
    await s.fake.set_state("sun.sun", state, attrs)
    # wait for the attribute too: the seeded sun.sun already has this state
    await wait_until(lambda: s.store.get_raw("sun.sun").state == state and (
        next_setting is None or s.store.get_raw("sun.sun").attributes.get("next_setting") == next_setting.isoformat()),
        timeout=5, message="sun state")


def test_discovery_finds_exactly_the_shipped_rules():
    assert {r.name for r in discover_rules(include_demo=True)} == SHIPPED


async def test_backyard_motion_at_night_turns_decor_lights_on(fake_ha: FakeHA):
    rules = discover_rules(include_demo=True)
    async with build_stack(fake_ha, rules) as s:
        await set_sun(s, "below_horizon")
        await s.physical(DECOR_ENT, "off")  # start with the lights off
        await s.physical(MOTION_ENT, "on")
        await s.settle()
        assert s.fake.state_of(DECOR_ENT)["state"] == "on"
        assert s.runs("backyard_motion_light_on") == 1
        ev = events_for(s, DECOR_ENT)[-1]
        assert ev["origin"] == "rule:backyard_motion_light_on"


async def test_backyard_motion_in_daylight_does_nothing(fake_ha: FakeHA):
    rules = discover_rules(include_demo=True)
    async with build_stack(fake_ha, rules) as s:
        await set_sun(s, "above_horizon")
        await s.physical(DECOR_ENT, "off")
        before = call_count(s.fake)
        await s.physical(MOTION_ENT, "on")
        await s.settle()
        assert s.fake.state_of(DECOR_ENT)["state"] == "off"
        assert call_count(s.fake) == before
        assert s.rt("backyard_motion_light_on").skipped_count == 1  # condition: sun is up


async def test_backyard_off_after_300_seconds_without_motion(fake_ha: FakeHA):
    rules = discover_rules(include_demo=True)
    async with build_stack(fake_ha, rules) as s:
        await s.physical(MOTION_ENT, "on")
        await s.physical(MOTION_ENT, "off")  # the 300 s quiet period starts
        s.advance(299)
        await s.settle()
        assert s.fake.state_of(DECOR_ENT)["state"] == "on"  # not yet
        s.advance(1)
        await wait_until(lambda: s.fake.state_of(DECOR_ENT)["state"] == "off", timeout=5, message="decor off")
        await s.settle()
        assert s.runs("backyard_motion_light_off") == 1
        assert events_for(s, DECOR_ENT)[-1]["origin"] == "rule:backyard_motion_light_off"


async def test_motion_within_the_quiet_period_keeps_the_lights_on(fake_ha: FakeHA):
    rules = discover_rules(include_demo=True)
    async with build_stack(fake_ha, rules) as s:
        await s.physical(MOTION_ENT, "on")
        await s.physical(MOTION_ENT, "off")
        s.advance(200)
        await s.physical(MOTION_ENT, "on")  # motion again before 300 s: timer cancelled
        s.advance(500)
        await s.settle()
        assert s.fake.state_of(DECOR_ENT)["state"] == "on"
        assert s.runs("backyard_motion_light_off") == 0


async def test_off_rule_does_not_touch_lights_that_are_already_off(fake_ha: FakeHA):
    rules = discover_rules(include_demo=True)
    async with build_stack(fake_ha, rules) as s:
        await s.physical(DECOR_ENT, "off")
        await s.physical(MOTION_ENT, "on")
        await s.physical(MOTION_ENT, "off")
        before = call_count(s.fake)
        s.advance(300)
        await s.settle()
        assert s.runs("backyard_motion_light_off") == 1  # it ran, found the lights off, sent nothing
        assert call_count(s.fake) == before


async def test_off_rule_turns_off_lights_the_user_switched_on_manually(fake_ha: FakeHA):
    """Current behaviour (see the design note in the report): the rule does not check who turned the
    lights on, so a user's manual 'on' is switched off after the quiet period."""
    rules = discover_rules(include_demo=True)
    async with build_stack(fake_ha, rules) as s:
        await s.physical(DECOR_ENT, "off")
        await s.actions.execute(DECOR, "turn_on", source="user:dev")  # the user switches them on
        await s.settle()
        await s.physical(MOTION_ENT, "on")
        await s.physical(MOTION_ENT, "off")
        s.advance(300)
        await wait_until(lambda: s.fake.state_of(DECOR_ENT)["state"] == "off", timeout=5, message="decor off")
        await s.settle()
        assert events_for(s, DECOR_ENT)[-1]["origin"] == "rule:backyard_motion_light_off"


async def test_night_ac_setpoint_raises_the_target_when_cooling(fake_ha: FakeHA):
    rules = discover_rules(include_demo=True)
    async with build_stack(fake_ha, rules) as s:
        await s.physical(HVAC_ENT, "cool", {"hvac_action": "cooling", "temperature": 21})
        res = await s.engine.fire_trigger("night_ac_setpoint")
        assert res is not None and res.ok is True
        assert s.fake.state_of(HVAC_ENT)["attributes"]["temperature"] == 26
        await s.settle()
        assert events_for(s, HVAC_ENT)[-1]["origin"] == "rule:night_ac_setpoint"


async def test_night_ac_setpoint_does_nothing_when_not_cooling(fake_ha: FakeHA):
    rules = discover_rules(include_demo=True)
    async with build_stack(fake_ha, rules) as s:
        await s.physical(HVAC_ENT, "heat", {"hvac_action": "heating", "temperature": 21})
        before = call_count(s.fake)
        res = await s.engine.fire_trigger("night_ac_setpoint")
        assert res is not None and res.ok is True  # ran; the condition inside the rule decided
        assert call_count(s.fake) == before
        assert s.fake.state_of(HVAC_ENT)["attributes"]["temperature"] == 21


async def test_evening_scene_is_scheduled_fifteen_minutes_before_sunset(fake_ha: FakeHA):
    rules = discover_rules(include_demo=True)
    async with build_stack(fake_ha, rules) as s:
        setting = START + timedelta(hours=6)  # 18:00 UTC
        await set_sun(s, "above_horizon", setting)
        await wait_until(lambda: any(j["rule"] == "evening_scene" for j in s.engine.scheduled_jobs()),
                         timeout=5, message="evening_scene scheduled")
        job = next(j for j in s.engine.scheduled_jobs() if j["rule"] == "evening_scene")
        assert job["kind"] == "sun" and job["next_run"] == setting - timedelta(minutes=15)


async def test_evening_scene_runs_the_home_scene_attributed_to_the_rule(fake_ha: FakeHA):
    rules = discover_rules(include_demo=True)
    async with build_stack(fake_ha, rules) as s:
        await set_sun(s, "above_horizon", START + timedelta(hours=6))
        s.clock.set(datetime(2026, 12, 2, 17, 45, tzinfo=timezone.utc))  # inside sunset-30 .. 23:00
        res = await s.engine.fire_trigger("evening_scene")
        assert res is not None and res.ok is True
        await s.settle()
        assert s.fake.state_of("light.ceiling_lights")["attributes"]["brightness"] == 204  # 80 %
        assert s.fake.state_of(HVAC_ENT)["attributes"]["temperature"] == 24
        assert s.fake.state_of(DECOR_ENT)["state"] == "on"
        hvac = events_for(s, HVAC_ENT)[-1]
        assert hvac["origin"] == "rule:evening_scene"
        acts = await s.db.recent_activity(50)
        assert any(a["kind"] == "scene" and a["source"] == "rule:evening_scene" for a in acts)
        assert any(a["kind"] == "automation" and a["source"] == "rule:evening_scene" and a["ok"] for a in acts)


async def test_evening_scene_is_skipped_outside_its_window(fake_ha: FakeHA):
    rules = discover_rules(include_demo=True)
    async with build_stack(fake_ha, rules) as s:
        await set_sun(s, "above_horizon", START + timedelta(hours=6))  # sunset 18:00, window 17:30-23:00
        before = call_count(s.fake)
        for when in (datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc), datetime(2026, 12, 2, 23, 30, tzinfo=timezone.utc)):
            s.clock.set(when)
            assert await s.engine.fire_trigger("evening_scene") is None
        assert s.rt("evening_scene").skipped_count == 2 and s.runs("evening_scene") == 0
        assert call_count(s.fake) == before


async def test_household_rules_exclude_examples_but_allow_custom_and_reload(tmp_path):
    import asyncio
    from pathlib import Path
    from app.main import create_app
    from app.settings import Settings

    home = Path(__file__).resolve().parents[2] / "config.home"
    folder = tmp_path / "rules"
    folder.mkdir()
    settings = Settings.load(_env_file=None, config_dir=home, db_path=str(tmp_path / "hub.db"),
                             automations_dir=folder, discovery_enabled=False, gemini_api_key="", feyree_url="")
    assert settings.automations_enabled and not settings.automations_demo_rules
    assert not discover_rules()
    app = create_app(settings, start_ha=False)
    async with asyncio.timeout(10), app.router.lifespan_context(app):
        s = app.state.services
        assert s.automations.list() == []
        assert {sc.id for sc in s.scenes} == {"all_off", "gaming", "gaming_room_off", "sleep"}
        assert all(s.mapper.get(act.device) for sc in s.scenes for act in sc.actions)
        (folder / "family.py").write_text('''from app.automations import on_state
@on_state("living_room.fan", to=True)
async def family(ctx):
    await ctx.scenes.run("sleep")
''')
        await s.automations.reload()
        assert [x["name"] for x in s.automations.list()] == ["family"]
        assert s.automations.get("family")["load_error"] is None
        assert not await s.automations.reload()
