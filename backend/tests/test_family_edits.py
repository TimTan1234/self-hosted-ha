"""A household edit or scope approved on an old phone must not silently win."""
import asyncio

from app.main import create_app
from support import make_settings
from test_scenes_crud import KITCHEN, KITCHEN_ENT, act, running, scene, write_scene_config


async def test_edits_delete_and_execution_are_bound_to_reviewed_version(fake_ha, tmp_path):
    cfg = write_scene_config(tmp_path)
    async with asyncio.timeout(12), running(create_app(make_settings(cfg, fake_ha.http_url))) as http:
        url = "/api/scenes/seed_on"
        old = (await http.get("/api/scenes")).json()[0]
        headers = {"If-Match": f'"{old["version"]}"'}
        new = (await http.put(url, headers=headers, json=scene("新名称"))).raise_for_status().json()
        assert new["version"] != old["version"]
        fake_ha.clear_received()
        for response in (await http.put(url, headers=headers, json=scene("过期")),
                         await http.delete(url, headers=headers),
                         await http.post(url + "/run", headers=headers, json={"rooms": {KITCHEN: "kitchen"}})):
            assert response.status_code == 412 and response.json()["detail"]["code"] == "stale"
        assert (await http.get("/api/scenes")).json()[0]["name"] == "新名称"
        headers = {"If-Match": new["version"]}
        (await http.put(f"/api/devices/{KITCHEN}/room", json={"room": "bedroom"})).raise_for_status()
        for rooms in ({}, {KITCHEN: "kitchen"}):
            assert (await http.post(url + "/run", headers=headers, json={"rooms": rooms})).status_code == 412
        assert not fake_ha.received_messages("call_service")
        (await http.post(url + "/run", headers=headers, json={"rooms": {KITCHEN: "bedroom"}})).raise_for_status()
        assert len(fake_ha.received_messages("call_service")) == 1


async def test_schedule_other_phone_saves_first(fake_ha, tmp_path):
    cfg = write_scene_config(tmp_path)
    async with asyncio.timeout(12), running(create_app(make_settings(cfg, fake_ha.http_url))) as http:
        url = "/api/schedules"
        body = {"id": "morning", "name": "晨间", "enabled": False, "days": [1], "at": "08:00", "then": act()}
        old = (await http.post(url, json=body)).raise_for_status().json()
        url += "/morning"
        headers = {"If-Match": old["version"]}
        new = (await http.put(url, headers=headers, json={**body, "at": "09:00"})).raise_for_status().json()
        assert new["version"] != old["version"]
        assert (await http.put(url, headers=headers, json=body)).status_code == 412
        assert (await http.delete(url, headers=headers)).status_code == 412
        assert (await http.get("/api/schedules")).json()[0]["at"] == "09:00"
        assert (await http.post(url + "/run", headers=headers)).status_code == 412
        assert not fake_ha.received_messages("call_service")


async def test_manual_schedule_cannot_follow_a_new_scene_or_room_without_approval(fake_ha, tmp_path):
    cfg = write_scene_config(tmp_path)
    async with asyncio.timeout(12), running(create_app(make_settings(cfg, fake_ha.http_url))) as http:
        old = (await http.get("/api/scenes")).json()[0]
        item = (await http.post("/api/schedules", json={
            "name": "夜间", "enabled": False, "days": [1], "at": "22:00", "then": {"scene": old["id"]},
        })).raise_for_status().json()
        url = f"/api/schedules/{item['id']}/run"
        headers = {"If-Match": item["version"]}
        scope = {"rooms": {KITCHEN: "kitchen"}, "scene_version": old["version"]}
        new = (await http.put("/api/scenes/" + old["id"], json=scene(
            actions=[act(KITCHEN, "turn_off")],
        ))).raise_for_status().json()
        assert (await http.post(url, json=scope, headers=headers)).status_code == 412
        scope["scene_version"] = new["version"]
        (await http.put(f"/api/devices/{KITCHEN}/room", json={"room": "bedroom"})).raise_for_status()
        assert (await http.post(url, json=scope, headers=headers)).status_code == 412
        assert not fake_ha.received_messages("call_service")
        scope["rooms"] = {KITCHEN: "bedroom"}
        (await http.post(url, json=scope, headers=headers)).raise_for_status()
        assert [c["service"] for c in fake_ha.received_messages("call_service")] == ["turn_off"]


async def test_failure_summary_persists_until_a_new_run_or_a_change_of_actions(fake_ha, tmp_path):
    settings = make_settings(write_scene_config(tmp_path), fake_ha.http_url, db_path=str(tmp_path / "hub.db"))
    url = "/api/scenes/seed_on"
    await fake_ha.set_state(KITCHEN_ENT, "off")  # keep the target unmet through the restart
    async with asyncio.timeout(12), running(create_app(settings)) as http:
        fake_ha.fail_call_service("internal error")
        assert (await http.post(url + "/run")).status_code == 502
        failed = (await http.get("/api/scenes")).json()[0]["last_run"]
        assert not failed["ok"] and failed["failures"][0]["alias"] == KITCHEN
        assert "internal error" not in str(failed)
    async with asyncio.timeout(12), running(create_app(settings)) as http:
        assert (await http.get("/api/scenes")).json()[0]["last_run"] == failed
        (await http.post(url + "/run")).raise_for_status()
        assert (await http.get("/api/scenes")).json()[0]["last_run"]["ok"]
        (await http.put(url, json=scene(actions=[act(KITCHEN, "turn_off")]))).raise_for_status()
        assert "last_run" not in (await http.get("/api/scenes")).json()[0]


async def test_review_tracks_actual_recovery_and_does_not_replay_or_reappear(fake_ha, tmp_path):
    from support import wait_until

    settings = make_settings(write_scene_config(tmp_path), fake_ha.http_url, db_path=str(tmp_path / "hub.db"))
    url = "/api/scenes/seed_on"
    await fake_ha.set_state(KITCHEN_ENT, "unavailable")
    app = create_app(settings)
    async with asyncio.timeout(12), running(app) as http:
        assert (await http.post(url + "/run")).status_code == 502
        last = (await http.get("/api/scenes")).json()[0]["last_run"]
        assert not last.get("reviewed")
        await fake_ha.set_state(KITCHEN_ENT, "off")
        await wait_until(lambda: app.state.services.store.device_state(KITCHEN)["available"])
        assert not (await http.get("/api/scenes")).json()[0]["last_run"].get("reviewed")
        await fake_ha.set_state(KITCHEN_ENT, "on")
        await wait_until(lambda: app.state.services.scene_service.list()[0]["last_run"].get("reviewed") == [KITCHEN])
        await fake_ha.set_state(KITCHEN_ENT, "off")
        assert not fake_ha.received_messages("call_service")
    async with asyncio.timeout(12), running(create_app(settings)) as http:
        recovered = (await http.get("/api/scenes")).json()[0]["last_run"]
        assert recovered == {**last, "reviewed": [KITCHEN]}
        fake_ha.fail_call_service()
        assert (await http.post(url + "/run")).status_code == 502
        new = (await http.get("/api/scenes")).json()[0]["last_run"]
        assert not new.get("reviewed")
        for run, alias in ((last, KITCHEN), (new, "other")):
            assert (await http.post(url + "/acknowledge", json={"run_id": run["id"], "alias": alias})).status_code == 409
        assert (await http.post(url + "/acknowledge", json={"run_id": new["id"], "alias": KITCHEN})).status_code == 204
        assert len(fake_ha.received_messages("call_service")) == 1
        history = (await http.get("/api/activity")).json()
        assert all(not entry["ok"] for entry in history if entry["kind"] == "scene")
