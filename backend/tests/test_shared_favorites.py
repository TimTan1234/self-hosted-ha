"""The shared favorites editor saves membership and order together on a single hub."""
import asyncio
import sqlite3

import pytest

from app.main import create_app
from support import make_settings
from test_scenes_crud import running

PATH = "/api/devices/favorites"
BED = "bedroom.bed_light"
KITCHEN = "kitchen.lights"
CEILING = "living_room.ceiling"


def shared(store):
    favorites = [d for d in store.device_states().values() if d["favorite"] and not d["parent"]]
    return [d["alias"] for d in sorted(favorites, key=lambda d: d["favorite_order"] or 0)]


async def test_one_of_two_simultaneous_edits_wins_and_survives_restart(config_dir, tmp_path, fake_ha):
    settings = make_settings(config_dir, fake_ha.http_url, db_path=str(tmp_path / "hub.db"))
    app = create_app(settings)
    async with asyncio.timeout(15), running(app) as http:
        store = app.state.services.store
        assert shared(store) == [BED]
        choices = [[KITCHEN, CEILING], [CEILING, KITCHEN]]
        attempts = await asyncio.gather(*(http.put(PATH, json={"previous": [BED], "aliases": a}) for a in choices))
        assert sorted(r.status_code for r in attempts) == [200, 409]
        winner = choices[next(i for i, r in enumerate(attempts) if r.status_code == 200)]
        assert shared(store) == winner
        for invalid in ([KITCHEN, KITCHEN], [BED, "not.here"]):
            assert (await http.put(PATH, json={"previous": winner, "aliases": invalid})).status_code == 409
            assert shared(store) == winner
    app = create_app(settings)
    async with asyncio.timeout(15), running(app) as http:
        assert shared(app.state.services.store) == winner
        result = await http.put(PATH, json={"previous": winner, "aliases": []})
        assert result.status_code == 200
        assert lost_pins(result.json()) == set(winner)
        assert not shared(app.state.services.store)
        assert not fake_ha.received_messages("call_service")


def lost_pins(states):
    return {d["alias"] for d in states if not d["favorite"] and d["favorite_order"] is None}


async def test_shared_edit_respects_groups_and_legacy_order_only_requests(config_dir, fake_ha):
    app = create_app(make_settings(config_dir, fake_ha.http_url))
    async with asyncio.timeout(15), running(app) as http:
        store = app.state.services.store
        app.state.services.mapper.set_parents({BED: CEILING})
        store.refresh_alias(BED)
        assert (await http.put(PATH, json={"previous": [], "aliases": [BED]})).status_code == 409
        assert (await http.put(PATH, json={"previous": [], "aliases": [KITCHEN]})).status_code == 200
        assert store.device_state(BED)["favorite"]
        response = await http.put(PATH + "/order", json={"aliases": [CEILING, CEILING, "missing"]})
        assert response.status_code == 200
        assert store.device_state(CEILING)["favorite_order"] == 0
        assert store.device_state(KITCHEN)["favorite"]  # legacy reorder cannot unpin


async def test_failed_shared_write_rolls_back_membership_and_positions(config_dir, fake_ha):
    app = create_app(make_settings(config_dir, fake_ha.http_url))
    async with asyncio.timeout(15), running(app) as http:
        services = app.state.services
        assert (await http.put(PATH, json={"previous": [BED], "aliases": [KITCHEN, BED]})).status_code == 200
        await services.db._c().execute(
            "CREATE TRIGGER interrupt_favorites BEFORE UPDATE ON device_favorites "
            "WHEN NEW.favorite = 0 BEGIN SELECT RAISE(ABORT, 'test failure'); END"
        )
        with pytest.raises(sqlite3.IntegrityError, match="test failure"):
            await http.put(PATH, json={"previous": [KITCHEN, BED], "aliases": [CEILING]})
        assert shared(services.store) == [KITCHEN, BED]
        assert await services.db.load_device_favorites() == {KITCHEN: True, BED: True}
        assert await services.db.load_device_favorite_order() == {KITCHEN: 0, BED: 1}
