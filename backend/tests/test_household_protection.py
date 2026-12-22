"""Verify protected switches and device session revocation only against FakeHA."""

import asyncio
import json

import pytest
from websockets.asyncio.client import connect

from app.assistant.tools import AssistantTools
from app.core.mapper import SceneActionConfig, SceneConfig
from app.core.schedules import ScheduleBody
from app.core.scenes import InvalidInput
from test_phase5 import ADMIN, issue, make_app, running, serve, ws_refused_status

ALIAS = "hall.decor"
BASE = f"/api/devices/{ALIAS}"


@pytest.fixture
def protected(config_dir):
    path = config_dir / "devices.yaml"
    content = path.read_text().replace("  hall.decor:", "  hall.decor:\n    protect_power: true")
    path.write_text(content + "\n  hall.same:\n    entity: switch.decorative_lights\n    type: switch\n")
    return config_dir


async def test_protected_switch_requires_one_use_confirmation_for_same_session(fake_ha, protected, tmp_path):
    async with asyncio.timeout(15), running(fake_ha, protected, tmp_path / "hub.db") as env:
        services = env.app.state.services
        http = env.http
        assert all(env.store.device_state(a)["protect_power"] for a in (ALIAS, "hall.same"))
        for alias in (ALIAS, "hall.same"):
            for action in ("turn_off", "toggle"):
                r = await http.post(f"/api/devices/{alias}/actions/{action}", json={"confirmed": True}, headers=ADMIN)
                assert r.status_code == 409 and r.json()["error"] == "power_confirmation_required"
        for source in ("rule:night", "ai:tablet", "auto:sleep", "schedule:off"):
            result = await services.actions.execute(ALIAS, "turn_off", source=source)
            assert not result.ok and result.error == "power_confirmation_required"
        ticket_url = BASE + "/power-off-confirmation"
        url = BASE + "/actions/turn_off"
        r = await http.post(ticket_url, headers=ADMIN)
        assert r.headers["cache-control"] == "no-store"
        ticket = r.json()["ticket"]
        headers = {**ADMIN, "X-Power-Confirmation": ticket}
        other = await issue(http)
        wrong = {**headers, "Authorization": f"Bearer {other['token']}"}
        assert (await http.post(url, headers=wrong)).status_code == 409
        assert (await http.post(url.replace(ALIAS, "hall.same"), headers=headers)).status_code == 409
        assert (await http.post(BASE + "/actions/toggle", headers=headers)).status_code == 400
        assert fake_ha.received_messages("call_service") == []
        codes = [r.status_code for r in await asyncio.gather(*(http.post(url, headers=headers) for _ in range(2)))]
        assert sorted(codes) == [200, 409]
        assert len(fake_ha.received_messages("call_service")) == 1
        assert (await http.post(BASE + "/actions/turn_on", headers=ADMIN)).status_code == 200


async def test_power_confirmation_isolated_for_static_tokens_with_the_same_name(fake_ha, protected, tmp_path):
    async with asyncio.timeout(15), running(
        fake_ha, protected, tmp_path / "hub.db", api_tokens="phone:first,phone:second",
    ) as env:
        phone = {"Authorization": "Bearer first"}
        ticket = (await env.http.post(BASE + "/power-off-confirmation", headers=phone)).json()["ticket"]
        confirm = {"X-Power-Confirmation": ticket}
        url = BASE + "/actions/turn_off"
        wrong = await env.http.post(url, headers={**confirm, "Authorization": "Bearer second"})
        assert wrong.status_code == 409
        assert not fake_ha.received_messages("call_service")
        assert (await env.http.post(url, headers={**confirm, **phone})).status_code == 200
        assert len(fake_ha.received_messages("call_service")) == 1


async def test_protected_scene_and_schedule_refuse_new_and_legacy_actions(fake_ha, protected, tmp_path):
    async with asyncio.timeout(15), running(fake_ha, protected, tmp_path / "hub.db") as env:
        s = env.app.state.services
        off = {"device": ALIAS, "action": "turn_off"}
        edit = {"name": "Unsafe", "actions": [off]}
        r = await env.http.post("/api/scenes", headers=ADMIN, json=edit)
        assert r.status_code == 422 and "断电保护" in r.text
        old = SceneConfig(id="legacy", name="Legacy", actions=[SceneActionConfig(**off)])
        s.scenes.append(old)
        body = {"name": "At night", "days": [1], "at": "23:30",
                "then": {**off, "action": "turn_on"}, "until": {"at": "00:30", "then": off}}
        for target in (off, {"scene": "legacy"}):
            body["until"]["then"] = target
            with pytest.raises(InvalidInput):
                await s.schedules.create(ScheduleBody(**body))
        assert not (await s.actions.run_scene(old))[0].ok
        assert await s.schedules._run_target({**off, "params": {}}, "schedule:old")
        assistant = AssistantTools(s, None, "test", "conversation", voice=False)
        for display in ("plug", "light"):
            s.mapper.set_display_override(ALIAS, display)
            assert "error" in await assistant.t_control_device(ALIAS, "turn_off")
        assert not assistant.pending_items
        assert fake_ha.received_messages("call_service") == []


async def test_revoke_disconnects_only_matching_sessions_and_blocks_ws_power_off(fake_ha, protected, tmp_path):
    app = make_app(fake_ha, protected, tmp_path / "hub.db")
    async with asyncio.timeout(20), serve(app) as live:
        lost, kept = await issue(live.http), await issue(live.http)
        url = live.ws + "?token=" + lost["token"]
        async with connect(url) as a, connect(url) as b, connect(live.ws + "?token=" + kept["token"]) as c:
            for ws in (a, b, c):
                assert json.loads(await ws.recv())["type"] == "snapshot"
            await a.send(json.dumps({"type": "action", "request_id": "one", "alias": ALIAS, "action": "turn_off"}))
            while (reply := json.loads(await a.recv()))["type"] != "action_result":
                pass
            assert reply["error"] == "power_confirmation_required"
            assert fake_ha.received_messages("call_service") == []
            assert (await live.http.delete(f"/api/tokens/{lost['id']}", headers=ADMIN)).status_code == 204
            await asyncio.wait_for(asyncio.gather(a.wait_closed(), b.wait_closed()), 3)
            assert a.close_code == b.close_code == 4401
            assert await ws_refused_status(url) == 403
            await c.send('{"type":"ping"}')
            while json.loads(await c.recv())["type"] != "pong":
                pass
    assert not app.state.services.auth._sockets


async def test_legacy_schedule_with_protected_end_is_reviewed_before_start(fake_ha, protected, tmp_path):
    rules = tmp_path / "rules"
    rules.mkdir()
    (rules / "old.py").write_text('''from app.automations import on_time
@on_time(at="01:00")
async def old_rule(ctx):
    await ctx.devices["hall.decor"].turn_off()
''')
    async with asyncio.timeout(15), running(fake_ha, protected, tmp_path / "hub.db", automations_dir=rules) as env:
        s = env.app.state.services
        off = {"device": ALIAS, "action": "turn_off", "params": {}}
        s.scenes.append(SceneConfig(id="legacy", name="Legacy", actions=[SceneActionConfig(**off)]))
        s.schedules._items["old"] = {"id": "old", "name": "Old", "enabled": True, "days": [1], "at": "23:00",
            "then": {**off, "action": "turn_on"}, "until": {"at": "01:00", "then": {"scene": "legacy"}}}
        review = (await env.http.get("/api/power-conflicts", headers=ADMIN)).raise_for_status().json()
        assert any("Legacy" in msg for msg in review)
        assert any("结束" in msg and "Old" in msg for msg in review)
        assert any("old_rule" in msg for msg in review)
        assert not (await s.schedules.fire("old"))["ok"]
        url = "/api/schedules/old/enabled"
        paused = (await env.http.put(url, headers=ADMIN, json={"enabled": False})).raise_for_status().json()
        assert not paused["enabled"] and paused["blocked_by_power"] and not paused["next_run"]
        assert (await env.http.put(url, headers=ADMIN, json={"enabled": True})).status_code == 422
        assert not (await s.automations.run_manual("old_rule")).ok
        assert fake_ha.received_messages("call_service") == []
