"""The NAS can sleep past APScheduler's grace period without restarting the hub."""
import asyncio

from apscheduler.events import EVENT_JOB_MISSED, JobExecutionEvent

from app.main import create_app
from support import make_settings, wait_until
from test_scenes_crud import running, write_scene_config
from test_schedules import TZ, UNTIL_1AM, calls, clock_at, kl, sbody


async def test_sleep_retires_skipped_interval_and_reports_genuine_miss(fake_ha, tmp_path):
    app = create_app(make_settings(write_scene_config(tmp_path), fake_ha.http_url, timezone=TZ))
    service = app.state.services.schedules
    clock = service.clock = clock_at("2026-12-07 21:00")
    async with asyncio.timeout(10), running(app) as http:
        scheduler = service._scheduler
        scheduler.pause()  # events below are deterministic, independent of the test machine's date
        item = (await http.post("/api/schedules", json=sbody(
            id="night", days=[1, 2, 3], at="22:00", until=UNTIL_1AM,
        ))).raise_for_status().json()
        response = await http.put("/api/schedules/night/skip", json={
            "version": item["version"], "due": item["next_run"], "skip": True,
        })
        skipped = response.raise_for_status().json()
        assert "skip" in skipped

        def missed(phase, when):
            scheduler._dispatch_event(JobExecutionEvent(
                EVENT_JOB_MISSED, f"schedule:night:{phase}", "default", kl(when),
            ))

        clock.set(kl("2026-12-08 02:00"))
        # The two executor events can finish out of order.
        missed("until", "2026-12-08 01:00")
        missed("at", "2026-12-07 22:00")
        await wait_until(lambda: "skip" not in service.list()[0], timeout=2, message="skipped span retired")
        current, = service.list()
        assert "missed" not in current
        assert current["next_run"] == kl("2026-12-08 22:00").isoformat()

        clock.set(kl("2026-12-08 22:15"))
        missed("at", "2026-12-08 22:00")
        await wait_until(lambda: "missed" in service.list()[0], timeout=2, message="missed action surfaced")
        current, = service.list()
        assert current["missed"] == {"at": kl("2026-12-08 22:00").isoformat()}
        assert current["missed_targets"] == {"at": current["then"]}
        assert current["next_run"] == kl("2026-12-09 01:00").isoformat()
        assert not calls(fake_ha)
