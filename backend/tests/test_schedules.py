"""Weekly schedules (app/core/schedules.py, routes /api/schedules): validation, CRUD, next_run (Asia/Kuala_Lumpur,
midnight and week wrap), cron firing on ManualClock time, failure handling, restart, WS ``schedules`` and the
scene delete guard. ``ClockScheduler`` stands in for APScheduler so a test moves time with ``clock.set``; one
test checks the real APScheduler registers the jobs. FakeHA sits underneath. Every await has a timeout.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import sqlite3
from contextlib import asynccontextmanager, closing
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest
from apscheduler.jobstores.base import JobLookupError
from websockets.asyncio.client import connect

from app.automations.clock import ManualClock
from app.main import create_app
from fake_ha import FakeHA
from support import PHONE_TOKEN, make_settings, wait_until
from test_scenes_crud import (
    AUTH, KITCHEN, KITCHEN_ENT, TIMEOUT, recv_until, running, serve, write_scene_config,
)

TZ = "Asia/Kuala_Lumpur"
KL = ZoneInfo(TZ)


def kl(text: str) -> datetime:
    """'2026-12-07 08:00' in the configured timezone."""
    return datetime.strptime(text, "%Y-%m-%d %H:%M").replace(tzinfo=KL)


def kl_text(iso: str) -> str:
    """Stored ISO timestamp back to 'YYYY-MM-DD HH:MM' in the configured timezone."""
    return datetime.fromisoformat(iso).astimezone(KL).strftime("%Y-%m-%d %H:%M")


def dev(action: str = "turn_on", device: str = KITCHEN, **params: Any) -> dict[str, Any]:
    return {"device": device, "action": action, "params": params}


def scene_then(scene_id: str) -> dict[str, str]:
    return {"scene": scene_id}


def sbody(name: str = "Morning lights", *, id: str | None = None, days=(1,), at: str = "08:00",  # noqa: A002
          then: dict[str, Any] | None = None, until: dict[str, Any] | None = None,
          enabled: bool = True) -> dict[str, Any]:
    body: dict[str, Any] = {
        "name": name, "enabled": enabled, "days": list(days), "at": at,
        "then": then if then is not None else dev(),
    }
    if id is not None:
        body["id"] = id
    if until is not None:
        body["until"] = until
    return body


UNTIL_1AM = {"at": "01:00", "then": dev("turn_off")}


class ClockScheduler:
    """APScheduler stand-in on ManualClock time. A job fires when the clock reaches its next cron time and
    calls ``func(*args)`` as APScheduler does; coroutines run as tasks that ``settle`` waits for."""

    def __init__(self, clock: ManualClock) -> None:
        self.clock = clock
        self.running = False
        self.jobs: dict[str, dict[str, Any]] = {}
        self.tasks: set[asyncio.Task[Any]] = set()

    def start(self) -> None:
        self.running = True

    def shutdown(self, wait: bool = False) -> None:
        self.running = False
        for job in self.jobs.values():
            if job["handle"] is not None:
                job["handle"].cancel()
        self.jobs.clear()

    def add_job(self, func, trigger, args=None, id=None, replace_existing=False, **_: Any) -> None:  # noqa: A002
        if id in self.jobs:
            self.remove_job(id)
        self.jobs[id] = {"func": func, "trigger": trigger, "args": list(args or []), "handle": None}
        self._arm(id, None)

    def remove_job(self, job_id: str) -> None:
        job = self.jobs.pop(job_id, None)
        if job is None:
            raise JobLookupError(job_id)
        if job["handle"] is not None:
            job["handle"].cancel()

    def _arm(self, job_id: str, previous: datetime | None) -> None:
        job = self.jobs[job_id]
        now = self.clock.now()
        when = job["trigger"].get_next_fire_time(previous, now)
        job["handle"] = None if when is None else self.clock.call_later(
            (when - now).total_seconds(), lambda: self._fire(job_id, when)
        )

    def _fire(self, job_id: str, when: datetime) -> None:
        job = self.jobs.get(job_id)
        if job is None or not self.running:
            return
        self._arm(job_id, when)
        result = job["func"](*job["args"])
        if inspect.isawaitable(result):
            task = asyncio.ensure_future(result)
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)

    async def settle(self) -> None:
        """Wait (bounded) until every fired run has finished."""
        if self.tasks:
            await asyncio.wait_for(asyncio.gather(*list(self.tasks)), TIMEOUT)


def install_clock(app, clock: ManualClock) -> ClockScheduler:
    """Test seam: the service reads ``clock`` for next_run and ``_scheduler`` for cron jobs (set before lifespan)."""
    svc = app.state.services.schedules
    svc.clock = clock
    svc._scheduler = ClockScheduler(clock)
    return svc._scheduler


@dataclass
class Sched:
    http: httpx.AsyncClient
    fake: FakeHA
    clock: ManualClock
    sched: ClockScheduler
    store: Any


@pytest.fixture
def sched_config(tmp_path: Path) -> Path:
    return write_scene_config(tmp_path)  # devices incl. a feyree charger; scenes seed_on / seed_off


@pytest.fixture
def db_path(tmp_path: Path) -> str:
    return str(tmp_path / "hub.db")


def clock_at(when: str) -> ManualClock:
    return ManualClock(kl(when), tz=TZ)


@asynccontextmanager
async def scheduling(fake: FakeHA, config_dir: Path, db: str, clock: ManualClock):
    """App with ManualClock + ClockScheduler, lifespan entered, REST client yielded."""
    app = create_app(make_settings(config_dir, fake.http_url, db_path=db, timezone=TZ))
    sched = install_clock(app, clock)
    async with running(app) as http:
        yield Sched(http=http, fake=fake, clock=clock, sched=sched, store=app.state.services.store)


async def create(s: Sched, body: dict[str, Any]) -> dict[str, Any]:
    r = await s.http.post("/api/schedules", json=body, headers=AUTH)
    assert r.status_code == 201, r.text
    return r.json()


async def one(s: Sched, sid: str) -> dict[str, Any]:
    return next(x for x in (await s.http.get("/api/schedules")).json() if x["id"] == sid)


async def goto(s: Sched, when: datetime) -> None:
    """Move the clock to ``when`` (exact, so last_run is that time) and wait for the runs it triggers."""
    s.clock.set(when)
    await s.sched.settle()


def calls(fake: FakeHA) -> list[tuple[str, str]]:
    return [(c["domain"], c["service"]) for c in fake.received_messages("call_service")]


async def activity(http: httpx.AsyncClient) -> list[dict[str, Any]]:
    return (await http.get("/api/activity", params={"limit": 200}, headers=AUTH)).json()


# ============================================================================ validation (422, nothing saved)
BAD_SCHEDULES: dict[str, dict[str, Any]] = {
    "no days": sbody(days=[]),
    "day 0": sbody(days=[0]),
    "day 8": sbody(days=[8]),
    "duplicate day": sbody(days=[1, 1]),
    "at without leading zero": sbody(at="7:00"),
    "at hour 24": sbody(at="24:00"),
    "at minute 60": sbody(at="08:60"),
    "at with trailing newline": sbody(at="08:00\n"),  # regex `$` accepts a final newline (see report)
    "blank name": sbody(name="   "),
    "until equal to at": sbody(until={"at": "08:00", "then": dev("turn_off")}),
    "until bad format": sbody(until={"at": "8pm", "then": dev("turn_off")}),
    "until unknown scene": sbody(until={"at": "09:00", "then": scene_then("ghost")}),
    "unknown scene": sbody(then=scene_then("ghost")),
    "scene and device together": sbody(then={"scene": "seed_on", "device": KITCHEN, "action": "turn_on"}),
    "neither scene nor device": sbody(then={}),
    "unknown device": sbody(then=dev(device="kitchen.nope")),
    "action not for type": sbody(then=dev("open")),
    "unknown param": sbody(then=dev("turn_on", colour="red")),
    "charger start": sbody(then=dev("start", device="garage.charger")),
    "charger stop": sbody(then=dev("stop", device="garage.charger")),
    "charger schedule": sbody(then=dev("schedule", device="garage.charger", delay_minutes=30)),
    "charger start in until": sbody(until={"at": "09:00", "then": dev("start", device="garage.charger")}),
}


@pytest.mark.parametrize("body", BAD_SCHEDULES.values(), ids=BAD_SCHEDULES.keys())
async def test_invalid_schedule_is_422_and_saves_nothing(fake_ha: FakeHA, sched_config: Path, db_path: str,
                                                         body: dict[str, Any]):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        r = await s.http.post("/api/schedules", json=body, headers=AUTH)
        assert r.status_code == 422, r.text
        assert (await s.http.get("/api/schedules")).json() == []


async def test_charger_set_current_is_allowed_in_a_schedule(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        body = sbody(then=dev("set_current", device="garage.charger", current_a=16))
        assert (await create(s, body))["then"] == {"device": "garage.charger", "action": "set_current",
                                                   "params": {"current_a": 16}}


# ============================================================================ CRUD
async def test_create_returns_the_view_with_next_run(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        got = await create(s, sbody(id="morning", days=(5, 1, 3)))
        assert got["days"] == [1, 3, 5]  # stored sorted
        assert got["id"] == "morning" and got["enabled"] is True and got["until"] is None
        assert (got["last_run"], got["last_result"], got["last_error"]) == (None, None, None)
        assert kl_text(got["next_run"]) == "2026-12-07 08:00"


async def test_pause_changes_only_the_shared_flag_and_preserves_cross_midnight_targets(fake_ha, sched_config, db_path):
    url = "/api/schedules/overnight"
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="overnight"))
        newest = sbody(name="楼下", at="22:00", then=scene_then("seed_on"), until=UNTIL_1AM)
        edited = (await s.http.put(url, json=newest)).raise_for_status().json()
        assert kl_text(edited["next_phases"]["until"]) == "2026-12-08 01:00"
        assert kl_text(edited["next_phases"]["at"]) == "2026-12-07 22:00"
        paused = (await s.http.put(url + "/enabled", json={"enabled": False})).raise_for_status().json()
        assert paused["next_run"] is None and not paused["enabled"] and not s.sched.jobs
        for field in ("name", "then", "until", "days", "at"):
            assert paused[field] == newest[field]
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-08 03:00")) as s:
        assert not (await one(s, "overnight"))["enabled"]
        updated = (await s.http.put(url + "/enabled", json={"enabled": True})).raise_for_status().json()
        assert kl_text(updated["next_run"]) == "2026-12-14 22:00" and not updated.get("missed")
        assert not fake_ha.received_messages("call_service")


async def test_create_without_id_slugs_the_name_and_duplicate_id_is_409(fake_ha: FakeHA, sched_config: Path,
                                                                        db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        assert (await create(s, sbody("Morning Lights!")))["id"] == "morning_lights"
        assert (await s.http.post("/api/schedules", json=sbody(id="morning_lights"), headers=AUTH)).status_code == 409
        r = await s.http.post("/api/schedules", json=sbody(id="Bad Id"), headers=AUTH)
        assert r.status_code == 422


async def test_put_replaces_the_schedule_and_keeps_run_history(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="edit_me"))
        await goto(s, kl("2026-12-07 08:00"))
        r = await s.http.put("/api/schedules/edit_me", json=sbody("Evening", days=(2,), at="19:00"), headers=AUTH)
        assert r.status_code == 200
        got = await one(s, "edit_me")
        assert (got["name"], got["days"], got["at"]) == ("Evening", [2], "19:00")
        assert got["last_result"] == "ok"  # run history is not reset by an edit
        assert (await s.http.put("/api/schedules/ghost", json=sbody(), headers=AUTH)).status_code == 404


# ============================================================================ next_run
NEXT_RUN = [
    # (now, days, at, until, expected next run)
    ("2026-12-03 10:00", (1, 3), "08:00", None, "2026-12-07 08:00"),           # Thu -> next Mon
    ("2026-12-06 09:00", (6,), "08:00", None, "2026-12-12 08:00"),             # Sun -> next Sat (week wrap)
    ("2026-12-06 12:00", (7,), "23:00", UNTIL_1AM, "2026-12-06 23:00"),        # Sun 23:00 comes first
    ("2026-12-06 23:30", (7,), "23:00", UNTIL_1AM, "2026-12-07 01:00"),        # Sun until spills into Mon
    ("2026-12-07 01:30", (7,), "23:00", UNTIL_1AM, "2026-12-13 23:00"),        # past the spill: next Sun
    ("2026-12-03 23:30", tuple(range(1, 8)), "22:00", UNTIL_1AM, "2026-12-04 01:00"),  # until crosses midnight
    ("2026-12-03 10:00", tuple(range(1, 8)), "08:00", {"at": "18:00", "then": dev("turn_off")}, "2026-12-03 18:00"),
    ("2026-12-03 19:00", tuple(range(1, 8)), "08:00", {"at": "18:00", "then": dev("turn_off")}, "2026-12-04 08:00"),
]


@pytest.mark.parametrize("now, days, at, until, expected", NEXT_RUN)
async def test_next_run_follows_weekdays_midnight_and_week_wrap(fake_ha: FakeHA, sched_config: Path, db_path: str,
                                                                now: str, days, at: str, until, expected: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at(now)) as s:
        got = await create(s, sbody(id="nr", days=days, at=at, until=until))
        assert kl_text(got["next_run"]) == expected


async def test_disabled_schedule_has_no_next_run(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        got = await create(s, sbody(id="off", enabled=False))
        assert got["next_run"] is None


# ============================================================================ cron firing
async def test_cron_runs_the_device_action_at_the_set_time(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="morning", days=(1,), at="08:00"))
        fake_ha.clear_received()
        await goto(s, kl("2026-12-07 08:00"))
        assert calls(fake_ha) == [("light", "turn_on")]
        assert KITCHEN_ENT in json.dumps(fake_ha.received_messages("call_service")[0])

        s.clock.set(kl("2026-12-07 08:01"))  # next_run is "now" while the clock sits on a fire instant
        got = await one(s, "morning")
        assert datetime.fromisoformat(got["last_run"]) == kl("2026-12-07 08:00")
        assert (got["last_result"], got["last_error"]) == ("ok", None)
        assert kl_text(got["next_run"]) == "2026-12-14 08:00"

        acts = await activity(s.http)
        assert any(a["kind"] == "schedule" and a["source"] == "schedule:morning" and a["ok"] is True
                   and a["alias"] == KITCHEN for a in acts)
        assert any(a["kind"] == "action" and a["source"] == "schedule:morning" for a in acts)


async def test_scene_at_and_until_run_at_their_own_times(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="day", days=(1,), at="08:00", then=scene_then("seed_on"),
                              until={"at": "18:00", "then": scene_then("seed_off")}))
        fake_ha.clear_received()
        await goto(s, kl("2026-12-07 08:00"))
        assert calls(fake_ha) == [("light", "turn_on")]
        await goto(s, kl("2026-12-07 18:00"))
        assert calls(fake_ha) == [("light", "turn_on"), ("light", "turn_off")]
        got = await one(s, "day")
        assert datetime.fromisoformat(got["last_run"]) == kl("2026-12-07 18:00")
        acts = await activity(s.http)
        assert any(a["kind"] == "schedule" and a["action"] == "scene:seed_off"
                   and "until ok" in a["message"] for a in acts)


async def test_until_after_midnight_fires_on_the_next_morning(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-06 22:00")) as s:
        await create(s, sbody(id="late", days=(7,), at="23:00", then=dev("turn_on"), until=UNTIL_1AM))
        fake_ha.clear_received()
        await goto(s, kl("2026-12-06 23:00"))
        assert calls(fake_ha) == [("light", "turn_on")]
        await goto(s, kl("2026-12-07 01:00"))
        assert calls(fake_ha) == [("light", "turn_on"), ("light", "turn_off")]
        assert datetime.fromisoformat((await one(s, "late"))["last_run"]) == kl("2026-12-07 01:00")


async def test_failing_target_records_error_and_later_schedules_still_run(fake_ha: FakeHA, sched_config: Path,
                                                                          db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="early", days=(1,), at="08:00"))
        await create(s, sbody(id="later", days=(1,), at="08:30", then=scene_then("seed_off")))
        fake_ha.fail_call_service("bulb is unplugged", times=1)

        await goto(s, kl("2026-12-07 08:00"))
        early = await one(s, "early")
        assert early["last_result"] == "error" and "bulb is unplugged" in early["last_error"]

        await goto(s, kl("2026-12-07 08:30"))
        later = await one(s, "later")
        assert (later["last_result"], later["last_error"]) == ("ok", None)

        await goto(s, kl("2026-12-14 08:00"))  # the failed schedule runs again next week
        early = await one(s, "early")
        assert (early["last_result"], early["last_error"]) == ("ok", None)


async def test_ha_down_is_recorded_and_the_next_run_recovers(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="down", days=(1,), at="08:00"))
        await fake_ha.drop_all_connections()
        fake_ha.set_accepting_connections(False)
        await wait_until(lambda: not s.store.ha_connected, timeout=TIMEOUT, message="HA disconnected")

        await goto(s, kl("2026-12-07 08:00"))
        got = await one(s, "down")
        assert got["last_result"] == "error" and got["last_error"]

        fake_ha.set_accepting_connections(True)
        await wait_until(lambda: s.store.ha_connected, timeout=TIMEOUT, message="HA reconnected")
        await goto(s, kl("2026-12-14 08:00"))
        got = await one(s, "down")
        assert (got["last_result"], got["last_error"]) == ("ok", None)


async def test_disabled_schedule_has_no_job_and_never_fires(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="sleepy", enabled=False))
        assert "schedule:sleepy:at" not in s.sched.jobs
        fake_ha.clear_received()
        await goto(s, kl("2026-12-07 08:00"))
        assert calls(fake_ha) == []
        assert (await one(s, "sleepy"))["last_run"] is None


async def test_put_enabled_arms_the_job(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="wake", enabled=False))
        r = await s.http.put("/api/schedules/wake", json=sbody(enabled=True), headers=AUTH)
        assert r.status_code == 200 and kl_text(r.json()["next_run"]) == "2026-12-07 08:00"
        assert "schedule:wake:at" in s.sched.jobs
        fake_ha.clear_received()
        await goto(s, kl("2026-12-07 08:00"))
        assert calls(fake_ha) == [("light", "turn_on")]


async def test_edit_moves_the_job_at_once(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="moved", days=(1,), at="08:00"))
        r = await s.http.put("/api/schedules/moved", json=sbody(days=(1,), at="09:00"), headers=AUTH)
        assert r.status_code == 200 and kl_text(r.json()["next_run"]) == "2026-12-07 09:00"
        fake_ha.clear_received()
        await goto(s, kl("2026-12-07 08:00"))  # old time: nothing
        assert calls(fake_ha) == []
        await goto(s, kl("2026-12-07 09:00"))
        assert calls(fake_ha) == [("light", "turn_on")]


async def test_delete_removes_jobs_and_the_run_never_happens(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="gone", days=(1,), at="08:00", until=UNTIL_1AM))
        assert {"schedule:gone:at", "schedule:gone:until"} <= set(s.sched.jobs)
        assert (await s.http.delete("/api/schedules/gone", headers=AUTH)).status_code == 204
        assert not any(k.startswith("schedule:gone:") for k in s.sched.jobs)
        assert (await s.http.get("/api/schedules")).json() == []
        fake_ha.clear_received()
        await goto(s, kl("2026-12-07 08:00"))
        assert calls(fake_ha) == []
        assert (await s.http.delete("/api/schedules/gone", headers=AUTH)).status_code == 404


# ============================================================================ manual run and scene guard
async def test_manual_run_is_200_on_success_and_502_on_failure(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="manual", at="09:00"))
        r = await s.http.post("/api/schedules/manual/run", headers=AUTH)
        assert r.status_code == 200
        assert r.json() == {"ok": True, "schedule": "manual", "phase": "at", "error": None}
        acts = await activity(s.http)
        assert any(a["kind"] == "schedule" and a["source"] == "user:phone" for a in acts)

        fake_ha.fail_call_service("bulb is unplugged", times=1)
        r = await s.http.post("/api/schedules/manual/run", headers=AUTH)
        assert r.status_code == 502 and r.json()["ok"] is False and r.json()["error"]
        assert (await one(s, "manual"))["last_result"] == "error"

        assert (await s.http.post("/api/schedules/ghost/run", headers=AUTH)).status_code == 404


async def test_scene_delete_is_409_while_a_schedule_uses_it(fake_ha: FakeHA, sched_config: Path, db_path: str):
    async with scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 07:59")) as s:
        await create(s, sbody(id="uses_seed", then=scene_then("seed_on")))
        await create(s, sbody(id="until_user", then=dev(), until={"at": "18:00", "then": scene_then("seed_off")}))

        r = await s.http.delete("/api/scenes/seed_on", headers=AUTH)
        assert r.status_code == 409 and r.json()["detail"]["schedules"] == ["uses_seed"]
        r = await s.http.delete("/api/scenes/seed_off", headers=AUTH)
        assert r.status_code == 409 and r.json()["detail"]["schedules"] == ["until_user"]

        for sid in ("uses_seed", "until_user"):
            assert (await s.http.delete(f"/api/schedules/{sid}", headers=AUTH)).status_code == 204
        assert (await s.http.delete("/api/scenes/seed_on", headers=AUTH)).status_code == 204


# ============================================================================ restart and downtime
async def test_schedules_and_last_run_survive_a_restart(fake_ha: FakeHA, sched_config: Path, db_path: str):
    clock = clock_at("2026-12-07 07:59")
    async with scheduling(fake_ha, sched_config, db_path, clock) as s:
        await create(s, sbody(id="keep", days=(1,), at="08:00"))
        await goto(s, kl("2026-12-07 08:00"))

    clock.set(kl("2026-12-07 08:01"))
    async with scheduling(fake_ha, sched_config, db_path, clock) as s:
        got = await one(s, "keep")
        assert datetime.fromisoformat(got["last_run"]) == kl("2026-12-07 08:00")
        assert (got["last_result"], got["last_error"]) == ("ok", None)
        assert "schedule:keep:at" in s.sched.jobs  # jobs rebuilt from the DB
        assert kl_text(got["next_run"]) == "2026-12-14 08:00"
        fake_ha.clear_received()
        await goto(s, kl("2026-12-14 08:00"))
        assert calls(fake_ha) == [("light", "turn_on")]


async def test_runs_missed_while_the_backend_was_down_are_not_replayed(fake_ha: FakeHA, sched_config: Path,
                                                                      db_path: str):
    clock = clock_at("2026-12-07 07:59")
    async with scheduling(fake_ha, sched_config, db_path, clock) as s:
        await create(s, sbody(id="missed", days=(1,), at="08:00"))
    clock.set(kl("2026-12-07 09:00"))  # backend down from 07:59 to 09:00; the 08:00 run is missed
    fake_ha.clear_received()
    async with scheduling(fake_ha, sched_config, db_path, clock) as s:
        got = await one(s, "missed")
        assert got["last_run"] is None and got["last_result"] is None
        assert calls(fake_ha) == []
        assert kl_text(got["next_run"]) == "2026-12-14 08:00"


async def test_ws_schedules_broadcast_after_create_fire_and_delete(fake_ha: FakeHA, sched_config: Path, db_path: str):
    clock = clock_at("2026-12-07 07:59")
    app = create_app(make_settings(sched_config, fake_ha.http_url, db_path=db_path, timezone=TZ))
    sched = install_clock(app, clock)
    async with serve(app) as port:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=TIMEOUT) as http:
            async with connect(f"ws://127.0.0.1:{port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
                await recv_until(ws, lambda m: m.get("type") == "snapshot")
                assert (await http.post("/api/schedules", json=sbody(id="ws_sched"), headers=AUTH)).status_code == 201
                await recv_until(ws, lambda m: m.get("type") == "schedules" and "ws_sched" in [x["id"] for x in m["schedules"]])

                clock.set(kl("2026-12-07 08:00"))
                await sched.settle()
                await recv_until(ws, lambda m: m.get("type") == "schedules" and any(
                    x["id"] == "ws_sched" and x["last_run"] for x in m["schedules"]))

                assert (await http.delete("/api/schedules/ws_sched", headers=AUTH)).status_code == 204
                await recv_until(ws, lambda m: m.get("type") == "schedules" and "ws_sched" not in [x["id"] for x in m["schedules"]])


async def test_real_apscheduler_registers_at_and_until_jobs(fake_ha: FakeHA, sched_config: Path, db_path: str):
    app = create_app(make_settings(sched_config, fake_ha.http_url, db_path=db_path, timezone=TZ))
    async with running(app) as http:
        jobs = app.state.services.schedules._scheduler  # real AsyncIOScheduler (no injection in this test)
        body = sbody(id="real", until={"at": "09:00", "then": dev("turn_off")})
        assert (await http.post("/api/schedules", json=body, headers=AUTH)).status_code == 201
        assert jobs.get_job("schedule:real:at") is not None
        assert jobs.get_job("schedule:real:until") is not None
        assert (await http.put("/api/schedules/real", json=sbody(enabled=False), headers=AUTH)).status_code == 200
        assert jobs.get_job("schedule:real:at") is None and jobs.get_job("schedule:real:until") is None


async def test_upgrade_and_legacy_edit_do_not_invent_missed_runs(fake_ha, sched_config, db_path):
    # The schema and queries here deliberately use only pre-checkpoint fields.
    with closing(sqlite3.connect(db_path)) as db, db:
        db.execute("""CREATE TABLE schedules (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
            days TEXT NOT NULL, at TEXT NOT NULL, then_json TEXT NOT NULL, until_json TEXT,
            last_run TEXT, last_result TEXT, last_error TEXT)""")
        db.execute("""INSERT INTO schedules (id, name, days, at, then_json, last_result)
                      VALUES ('legacy', 'Breakfast', '[1]', '08:00', ?, 'ok')""", (json.dumps(dev()),))

    async with asyncio.timeout(15), scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 09:00")) as s:
        sch = await one(s, "legacy")
        assert (sch["name"], sch["last_result"], sch["then"]) == ("Breakfast", "ok", dev())
        assert not sch.get("missed")
    with closing(sqlite3.connect(db_path)) as db, db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert db.execute("SELECT at, last_result FROM schedules WHERE id = 'legacy'").fetchone() == ("08:00", "ok")
        db.execute("UPDATE schedules SET at = '09:30' WHERE id = 'legacy'")
    async with asyncio.timeout(15), scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 10:00")) as s:
        sch = await one(s, "legacy")
        assert not sch.get("missed")
        assert kl_text(sch["next_run"]) == "2026-12-14 09:30"
        assert calls(fake_ha) == []


async def test_missed_end_keeps_original_device_after_edit_and_restart(fake_ha, sched_config, db_path):
    async with asyncio.timeout(15), scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-07 20:00")) as s:
        await create(s, sbody(id="reading", at="22:00", until=UNTIL_1AM))
        await goto(s, kl("2026-12-07 22:00"))
        assert calls(fake_ha) == [("light", "turn_on")]
    fake_ha.clear_received()
    due = kl("2026-12-08 01:00").isoformat()
    async with asyncio.timeout(15), scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-08 01:10")) as s:
        assert (await one(s, "reading"))["missed"] == {"until": due}
        r = await s.http.put("/api/schedules/reading", json=sbody("Changed", then=scene_then("seed_on")))
        assert r.status_code == 200
        assert r.json()["until"] is None
        assert r.json()["missed_targets"] == {"until": dev("turn_off")}
    async with asyncio.timeout(15), scheduling(fake_ha, sched_config, db_path, clock_at("2026-12-08 01:15")) as s:
        sch = await one(s, "reading")
        assert sch["missed_targets"] == {"until": dev("turn_off")}
        r = await s.http.post("/api/schedules/reading/acknowledge", json={"phase": "until", "due": due})
        assert r.status_code == 200 and not r.json().get("missed_targets")
        assert calls(fake_ha) == []


async def test_missed_overnight_end_survives_two_restarts_and_ack_is_not_a_replay(fake_ha, sched_config, db_path):
    async with asyncio.timeout(20):
        clock = clock_at("2026-12-07 22:50")
        async with scheduling(fake_ha, sched_config, db_path, clock) as s:
            await create(s, sbody(id="night", days=(1,), at="23:00", until=UNTIL_1AM))
            await create(s, sbody(id="disabled", enabled=False, days=(1,), at="23:45"))
            await goto(s, kl("2026-12-07 23:00"))
            assert calls(fake_ha) == [("light", "turn_on")]
        fake_ha.clear_received()
        clock.set(kl("2026-12-08 01:10"))
        expected = {"until": kl("2026-12-08 01:00").isoformat()}
        async with scheduling(fake_ha, sched_config, db_path, clock) as s:
            assert (await one(s, "night"))["missed"] == expected
            assert not (await one(s, "disabled")).get("missed")
        clock.advance(300)
        async with scheduling(fake_ha, sched_config, db_path, clock) as s:
            assert (await one(s, "night"))["missed"] == expected
            path = "/api/schedules/night/acknowledge"
            assert (await s.http.post(path, json={"phase": "until", "due": "old"})).status_code == 409
            r = await s.http.post(path, json={"phase": "until", "due": expected["until"]})
            assert r.status_code == 200 and not r.json().get("missed")
        async with scheduling(fake_ha, sched_config, db_path, clock) as s:
            assert not (await one(s, "night")).get("missed")
            assert calls(fake_ha) == []


async def test_warm_start_after_manual_run_does_not_hide_missed_start(fake_ha, sched_config, db_path):
    async with asyncio.timeout(15):
        clock = clock_at("2026-12-07 07:30")
        async with scheduling(fake_ha, sched_config, db_path, clock) as s:
            await create(s, sbody(id="morning"))
            assert (await s.http.post("/api/schedules/morning/run")).status_code == 200
        clock.set(kl("2026-12-07 09:00"))
        async with scheduling(fake_ha, sched_config, db_path, clock) as s:
            assert (await one(s, "morning"))["missed"] == {"at": kl("2026-12-07 08:00").isoformat()}


async def test_two_people_overriding_scheduled_brightness_never_report_superseded_as_success(
    fake_ha, sched_config, db_path, monkeypatch,
):
    app = create_app(make_settings(sched_config, fake_ha.http_url, db_path=db_path))
    s = app.state.services
    sent = asyncio.Event()
    release = asyncio.Event()
    service = s.client.call_service

    async def delayed(*args, **kwargs):
        if not sent.is_set():
            sent.set()
            await asyncio.wait_for(release.wait(), 3)
        return await service(*args, **kwargs)

    monkeypatch.setattr(s.client, "call_service", delayed)
    async with asyncio.timeout(15), running(app) as http:
        scene = {"name": "Dim", "id": "dim", "actions": [dev("set_brightness", brightness=30)]}
        (await http.post("/api/scenes", json=scene)).raise_for_status()
        (await http.post("/api/schedules", json=sbody(id="dim", then=scene_then("dim")))).raise_for_status()
        first = asyncio.create_task(s.actions.execute(KITCHEN, "set_brightness", {"brightness": 10}, source="user:a"))
        await sent.wait()
        scheduled = asyncio.create_task(s.schedules.fire("dim"))
        await wait_until(lambda: s.actions._lanes[KITCHEN].queued is not None)
        last = asyncio.create_task(s.actions.execute(KITCHEN, "set_brightness", {"brightness": 80}, source="user:b"))
        result = await scheduled
        assert not result["ok"] and "替代" in result["error"] and KITCHEN in result["error"]
        release.set()
        assert all(r.ok for r in await asyncio.gather(first, last))
        assert len(calls(fake_ha)) == 2
        assert s.store.device_state(KITCHEN)["brightness"] == 80
        history = await s.db.recent_activity()
        actions = [a for a in history if a["kind"] == "action"]
        assert len(actions) == 3
        assert [(a["source"], a["error"]) for a in actions if not a["ok"]] == [("schedule:dim", "superseded")]
        rows = [a for a in history if a["kind"] in ("scene", "schedule")]
        assert len(rows) == 2 and all(not a["ok"] and "替代" in a["message"] for a in rows)


async def test_receipt_without_matching_state_is_unconfirmed_not_retried(fake_ha, sched_config, db_path, monkeypatch):
    from app.core.ha_client import ServiceResult

    app = create_app(make_settings(sched_config, fake_ha.http_url, db_path=db_path))
    s = app.state.services
    async with asyncio.timeout(10), running(app):
        sent = []
        async def accepted(*args, **kwargs):
            sent.append(args)
            return ServiceResult("ack")

        monkeypatch.setattr(s.client, "call_service", accepted)
        monkeypatch.setattr("app.core.actions.STATE_WAIT_S", 0.02)
        action = "turn_off" if s.store.device_state(KITCHEN)["on"] else "turn_on"
        result = await s.actions.execute(KITCHEN, action, source="schedule:test")
        assert result.error == "unconfirmed" and not result.ok
        assert len(sent) == 1
        assert (await s.db.recent_activity())[0]["error"] == "unconfirmed"


async def test_partial_scene_skips_offline_device_once(fake_ha, sched_config, db_path):
    app = create_app(make_settings(sched_config, fake_ha.http_url, db_path=db_path))
    async with asyncio.timeout(10), running(app) as client:
        other = "hall.decor"
        body = {"id": "partial", "name": "Night", "actions": [dev(), dev("turn_off", device=other)]}
        (await client.post("/api/scenes", json=body)).raise_for_status()
        await fake_ha.set_state("switch.decorative_lights", "unavailable")
        await wait_until(lambda: not app.state.services.store.device_state(other)["available"])
        r = await client.post("/api/scenes/partial/run")
        assert r.status_code == 502
        good, bad = r.json()["results"]
        assert good["ok"] and not bad["ok"] and bad["alias"] == other and "离线" in bad["message"]
        assert calls(fake_ha) == [("light", "turn_on")]
