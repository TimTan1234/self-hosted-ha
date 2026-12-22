"""Household media controls through the real action service and a local FakeHA."""
import asyncio

import pytest

from app.core.capabilities import MediaPlayerCapability
from app.core.state_store import EntityState
from app.main import create_app
from support import make_settings, wait_until
from test_scenes_crud import running


@pytest.mark.parametrize(("features", "actions"), [
    (0, set()), (1, {"pause", "play_pause"}), (16384, {"play", "play_pause"}),
    (4, {"set_volume"}), (16389, {"play", "pause", "play_pause", "set_volume"}),
])
def test_exposes_only_supported_actions(features, actions):
    raw = EntityState("media_player.one", "idle", {"supported_features": features})
    assert set(MediaPlayerCapability().actions_for(raw, {})) == actions


@pytest.mark.parametrize("level", [None, "30", True, -1, 1.03, float("nan"), float("inf")])
def test_bad_level_does_not_become_a_volume(level):
    raw = EntityState("media_player.one", "paused", {"volume_level": level, "media_title": []})
    state = MediaPlayerCapability().state(raw, {})
    assert state["volume"] is None and state["title"] is None


async def test_two_phones_pausing_cannot_toggle_back_to_playing(fake_ha, tmp_path):
    (tmp_path / "devices.yaml").write_text("""\
rooms:
  - {id: lounge, name: Lounge}
devices:
  lounge.tv: {entity: media_player.screen, room: lounge, type: media_player}
  lounge.speaker: {entity: media_player.speaker, room: lounge, type: media_player}
""", encoding="utf-8")
    (tmp_path / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    app = create_app(make_settings(tmp_path, fake_ha.http_url))
    async with asyncio.timeout(15):
        await fake_ha.set_state("media_player.screen", "playing", {
            "media_title": "雨声", "volume_level": 0.18, "supported_features": 16389,
        })
        await fake_ha.set_state("media_player.speaker", "idle", {"supported_features": 4})
        async with running(app) as http:
            tv = "/api/devices/lounge.tv/actions/"
            store = app.state.services.store
            state = lambda: store.device_state("lounge.tv")
            assert state()["title"] == "雨声" and state()["volume"] == 18
            fake_ha.clear_received()
            for verb, args in [("pause", {}), ("set_volume", {"volume": 101}), ("set_volume", {"volume": True})]:
                reply = await http.post("/api/devices/lounge.speaker/actions/" + verb, json=args)
                assert reply.status_code == 400
            assert not fake_ha.received_messages("call_service")
            results = await asyncio.gather(http.post(tv + "pause"), http.post(tv + "pause"))
            assert all(response.raise_for_status().json()["ok"] for response in results)
            await wait_until(lambda: state()["state"] == "paused")
            (await http.post(tv + "play")).raise_for_status()
            await wait_until(lambda: state()["playing"])
            for volume in (0, 100, 24):
                (await http.post(tv + "set_volume", json={"volume": volume})).raise_for_status()
                await wait_until(lambda: state()["volume"] == volume)
            (await http.post(tv + "play_pause")).raise_for_status()
            await wait_until(lambda: state()["state"] == "paused")
            calls = fake_ha.received_messages("call_service")
            assert [c["service"] for c in calls] == ["media_pause", "media_pause", "media_play",
                                                      "volume_set", "volume_set", "volume_set", "media_play_pause"]
            assert all(c["target"]["entity_id"] == "media_player.screen" for c in calls)
            assert [c["service_data"]["volume_level"] for c in calls[3:6]] == [0, 1, 0.24]


TV = "lounge.tv"
TV_ENTITY = "media_player.screen"
ACK_LIMIT = 0.02


def media_config(tmp_path):
    cfg = tmp_path / "config"
    cfg.mkdir()
    (cfg / "devices.yaml").write_text("""\
rooms:
  - {id: lounge, name: Lounge}
devices:
  lounge.tv: {entity: media_player.screen, room: lounge, type: media_player}
""", encoding="utf-8")
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    return cfg


async def set_tv(fake_ha, app, state, attrs):
    """Physical change to the TV; wait until the store has it before the scene runs."""
    await fake_ha.set_state(TV_ENTITY, state, attrs)
    store = app.state.services.store
    await wait_until(lambda: (raw := store.get_raw(TV_ENTITY)) is not None and raw.state == state)


def silent_ha(monkeypatch, app):
    """HA accepts the command but the TV never changes, so the result depends on the reading alone."""
    from app.core.ha_client import ServiceResult

    async def accepted(*args, **kwargs):
        return ServiceResult("ack")

    monkeypatch.setattr(app.state.services.client, "call_service", accepted)
    monkeypatch.setattr("app.core.actions.STATE_WAIT_S", ACK_LIMIT)


async def run_tv_scene(http, action, params=None):
    body = {"name": "电视", "icon": None,
            "actions": [{"device": TV, "action": action, "params": params or {}}]}
    sid = (await http.post("/api/scenes", json=body)).raise_for_status().json()["id"]
    return sid, await http.post(f"/api/scenes/{sid}/run")


@pytest.mark.parametrize(("state", "status", "error"), [
    ("idle", 200, None), ("off", 200, None), ("playing", 502, "unconfirmed"),
])
async def test_scene_pause_is_confirmed_once_the_player_stops(monkeypatch, fake_ha, tmp_path, state, status, error):
    app = create_app(make_settings(media_config(tmp_path), fake_ha.http_url))
    async with asyncio.timeout(15), running(app) as http:
        await set_tv(fake_ha, app, state, {"supported_features": 1})
        silent_ha(monkeypatch, app)
        _, reply = await run_tv_scene(http, "pause")
        assert reply.status_code == status
        assert reply.json()["results"][0].get("error") == error


@pytest.mark.parametrize(("attrs", "status", "error"), [
    ({"volume_level": 0.34}, 200, None),
    ({"volume_level": 0.60}, 502, "unconfirmed"),
    ({}, 200, None),
])
async def test_scene_set_volume_allows_two_points_and_unknown_readings(monkeypatch, fake_ha, tmp_path, attrs, status, error):
    app = create_app(make_settings(media_config(tmp_path), fake_ha.http_url))
    async with asyncio.timeout(15), running(app) as http:
        await set_tv(fake_ha, app, "playing", {"supported_features": 4, **attrs})
        silent_ha(monkeypatch, app)
        _, reply = await run_tv_scene(http, "set_volume", {"volume": 35})
        assert reply.status_code == status
        assert reply.json()["results"][0].get("error") == error


async def test_failed_set_volume_scene_is_reviewed_automatically_when_volume_arrives(monkeypatch, fake_ha, tmp_path):
    app = create_app(make_settings(media_config(tmp_path), fake_ha.http_url))
    async with asyncio.timeout(15), running(app) as http:
        await set_tv(fake_ha, app, "playing", {"supported_features": 4, "volume_level": 0.60})
        silent_ha(monkeypatch, app)
        await run_tv_scene(http, "set_volume", {"volume": 35})
        scenes = app.state.services.scene_service
        assert "reviewed" not in scenes.list()[0]["last_run"]
        await set_tv(fake_ha, app, "playing", {"supported_features": 4, "volume_level": 0.35})
        await wait_until(lambda: scenes.list()[0]["last_run"].get("reviewed") == [TV])


async def test_failed_set_volume_scene_stays_open_without_a_volume_reading(monkeypatch, fake_ha, tmp_path):
    app = create_app(make_settings(media_config(tmp_path), fake_ha.http_url))
    async with asyncio.timeout(15), running(app) as http:
        await set_tv(fake_ha, app, "playing", {"supported_features": 4, "volume_level": 0.60})
        silent_ha(monkeypatch, app)
        _, reply = await run_tv_scene(http, "set_volume", {"volume": 35})
        assert reply.status_code == 502
        scenes = app.state.services.scene_service
        await set_tv(fake_ha, app, "playing", {"supported_features": 4})
        await asyncio.sleep(0.1)  # the device event reaches the review listener before the volume arrives
        assert "reviewed" not in scenes.list()[0]["last_run"]
        await set_tv(fake_ha, app, "playing", {"supported_features": 4, "volume_level": 0.35})
        await wait_until(lambda: scenes.list()[0]["last_run"].get("reviewed") == [TV])


@pytest.mark.parametrize(("state", "status", "error"), [
    ("buffering", 200, None), ("idle", 502, "unconfirmed"),
])
async def test_scene_play_is_confirmed_by_buffering_not_by_idle(monkeypatch, fake_ha, tmp_path, state, status, error):
    app = create_app(make_settings(media_config(tmp_path), fake_ha.http_url))
    async with asyncio.timeout(15), running(app) as http:
        await set_tv(fake_ha, app, state, {"supported_features": 16384})
        silent_ha(monkeypatch, app)
        _, reply = await run_tv_scene(http, "play")
        assert reply.status_code == status
        assert reply.json()["results"][0].get("error") == error
