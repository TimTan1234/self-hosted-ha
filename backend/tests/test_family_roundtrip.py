"""Run a household evening on loopback only, then restore into a different database."""
import asyncio
import json
import shutil
import tarfile
from contextlib import AsyncExitStack

import pytest
import yaml
from websockets.asyncio.client import connect

from app.main import create_app
from support import make_settings, wait_until
from test_phase5 import ADMIN, REPO, run_backup, serve
from test_scenes_crud import recv_until, running
from test_schedules import TZ, calls, clock_at, install_clock, kl, sbody

FAN = "living_room.fan"
ABSENT = "gaming_room.bulb_1"


async def sample_home(root, fake):
    config = root / "config"
    config.mkdir()
    devices = yaml.safe_load((REPO / "config.home/devices.yaml").read_text(encoding="utf-8"))
    # Keep the household layout and capabilities. Only synthetic IDs are given to FakeHA and backed up.
    for i, (alias, entry) in enumerate(devices["devices"].items()):
        kind = entry["type"]
        entry["entity"] = f"{kind}.sample_{i}"
        state = "on" if kind in ("light", "fan", "switch") else "off"
        await fake.set_state(entry["entity"], state, {"friendly_name": alias})
    (config / "devices.yaml").write_text(yaml.safe_dump(devices, allow_unicode=True), encoding="utf-8")
    (config / "settings.yaml").write_text("{}\n", encoding="utf-8")
    shutil.copy(REPO / "config.home/scenes.yaml", config)
    return devices["devices"]


def hub(root, fake, clock, ai):
    app = create_app(make_settings(
        root / "config", fake.http_url, db_path=str(root / "data/hub.db"), timezone=TZ,
        feyree_url="", automations_enabled=False, discovery_enabled=False, wakeword_uri="",
        gemini_api_key="local-stub" if ai else "", gemini_base_url="http://127.0.0.1:1",
        gemini_live_url="ws://127.0.0.1:1",
    ))
    install_clock(app, clock)
    return app


async def all_see(sockets, kind, predicate):
    async def receive(ws):
        messages = await recv_until(ws, lambda m: m["type"] == kind and predicate(m))
        return messages[-1]
    return await asyncio.gather(*(receive(ws) for ws in sockets))


@pytest.mark.parametrize("ai", [True, False], ids=["local-stub", "no-ai"])
async def test_two_phones_and_wall_share_one_schedule_and_restore_without_replay(tmp_path, fake_ha, ai):
    devices = await sample_home(tmp_path, fake_ha)
    clock = clock_at("2026-12-07 21:30")
    app = hub(tmp_path, fake_ha, clock, ai)
    async with asyncio.timeout(40), serve(app) as live, AsyncExitStack() as stack:
        http = live.http
        assert (await http.get("/api/assistant/status", headers=ADMIN)).json()["enabled"] is ai
        clients, sockets = [], []
        for name, person in [("Phone A", "阿明"), ("Phone B", "阿芳"), ("Wall", None)]:
            token = (await http.post("/api/tokens", headers=ADMIN, json={
                "name": name, "person": person,
            })).raise_for_status().json()["token"]
            clients.append({"Authorization": f"Bearer {token}"})
            ws = await stack.enter_async_context(connect(f"{live.ws}?token={token}", proxy=None))
            sockets.append(ws)
            snapshot = json.loads(await ws.recv())
            assert snapshot["type"] == "snapshot" and len(snapshot["devices"]) == len(devices)
        a, b, wall = clients

        # One fan and two simultaneous requests. Exactly one decision is shared by all three screens.
        attempts = await asyncio.gather(*(http.put(
            f"/api/countdowns/{FAN}", headers=headers, json={"minutes": 30, "expected": None},
        ) for headers in (a, b)))
        assert sorted(r.status_code for r in attempts) == [200, 409]
        timer = next(r.json() for r in attempts if r.status_code == 200)
        assert timer["due"] == kl("2026-12-07 22:00").isoformat()
        await all_see(sockets, "countdowns", lambda m: m["countdowns"] == [timer])

        schedule = (await http.post("/api/schedules", headers=a, json=sbody(
            id="morning", days=[2, 3], at="07:00", then={"device": FAN, "action": "turn_on"},
        ))).raise_for_status().json()
        skipped = (await http.put("/api/schedules/morning/skip", headers=b, json={
            "skip": True, "due": schedule["next_run"], "version": schedule["version"],
        })).raise_for_status().json()
        assert skipped["skip"]["at"] == kl("2026-12-08 07:00").isoformat()
        await all_see(sockets, "schedules", lambda m: m["schedules"] == [skipped])

        await fake_ha.set_state(devices[ABSENT]["entity"], "unavailable")
        await all_see(sockets, "device_update", lambda m: m["alias"] == ABSENT and not m["state"]["available"])
        scene = next(s for s in snapshot["scenes"] if s["id"] == "sleep")
        scope = {act["device"]: devices[act["device"]]["room"] for act in scene["actions"]}
        assert len(scope) == 11 and len(set(scope.values())) == 3
        result = await http.post("/api/scenes/sleep/run", json={"rooms": scope},
                                 headers={**wall, "If-Match": scene["version"]})
        assert result.status_code == 502
        assert [r["alias"] for r in result.json()["results"] if not r["ok"]] == [ABSENT]
        seen = await all_see(sockets, "scenes", lambda m: any(s["id"] == "sleep" and s.get("last_run") for s in m["scenes"]))
        last = next(s["last_run"] for s in seen[0]["scenes"] if s["id"] == "sleep")
        assert not last["ok"] and calls(fake_ha) == [("light", "turn_off")] * 10
        assert {msg["target"]["entity_id"] for msg in fake_ha.received_messages("call_service")} == {
            devices[name]["entity"] for name in scope if name != ABSENT
        }

        (tmp_path / "ha").mkdir()
        result = await asyncio.to_thread(run_backup, {
            "config": tmp_path / "config", "db": tmp_path / "data/hub.db", "ha": tmp_path / "ha",
        }, tmp_path / "archives")
        assert result.returncode == 0, result.stderr

    restored = tmp_path / "restored"
    with tarfile.open(next((tmp_path / "archives").glob("*.tar.gz"))) as tar:
        tar.extractall(restored, filter="data")
    clock = clock_at("2026-12-07 21:59")
    app = hub(restored, fake_ha, clock, False)
    async with asyncio.timeout(15), running(app) as http:
        assert (await http.get("/api/me", headers=a)).json()["person"] == "阿明"
        assert (await http.get("/api/me", headers=wall)).json()["person"] is None
        assert (await http.get("/api/countdowns", headers=b)).json() == [timer]
        assert (await http.get("/api/schedules")).json() == [skipped]
        sleep = next(s for s in (await http.get("/api/scenes")).json() if s["id"] == "sleep")
        assert sleep["last_run"] == last
        assert len(calls(fake_ha)) == 10
        clock.advance(60)
        service = app.state.services.schedules
        await wait_until(lambda: not service.countdowns.list(), message="restored timer")
        clock.set(kl("2026-12-08 07:00"))
        await service._scheduler.settle()
        assert not service.list()[0].get("skip")
        assert calls(fake_ha) == [("light", "turn_off")] * 10 + [("fan", "turn_off")]
