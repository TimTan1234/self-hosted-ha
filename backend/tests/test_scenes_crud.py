"""Scenes: DB-backed CRUD (app/core/scenes.py, routes /api/scenes), seeding from scenes.yaml, validation, the
ev_charger safety rule, WS ``scenes``, activity ``scene_edit``, scene runs, automation ``ctx.scenes.run`` and
the ``import-yaml`` CLI. REST goes through httpx ASGITransport with the lifespan entered by hand; WS goes
through a real uvicorn server. Every await has a timeout.

The helpers below (running, serve, recv_until, scene, act, ...) are also used by test_schedules.py.
"""

from __future__ import annotations

import asyncio
import json
import socket
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
import uvicorn
from websockets.asyncio.client import connect

from app.core.db import Database
from app.core.mapper import ConfigError
from app.main import create_app
from app.tools import scenes as scenes_cli
from fake_ha import FakeHA
from support import DEVICES_YAML, PHONE_TOKEN, make_settings, wait_until

TIMEOUT = 5.0
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}
KITCHEN = "kitchen.lights"
KITCHEN_ENT = "light.kitchen_lights"
CHARGER = "garage.charger"

FEYREE_DEVICE = """\
  garage.charger:
    entity: ev_charger.feyree
    name: Charger
    type: ev_charger
    source: feyree
"""
DEVICES = DEVICES_YAML + FEYREE_DEVICE

SEED_YAML = """\
scenes:
  - id: seed_on
    name: Seed on
    actions:
      - {device: kitchen.lights, action: turn_on}
  - id: seed_off
    name: Seed off
    actions:
      - {device: kitchen.lights, action: turn_off}
"""
CHANGED_YAML = """\
scenes:
  - id: yaml_v2
    name: From yaml v2
    actions:
      - {device: kitchen.lights, action: turn_off}
"""
FORBIDDEN_YAML = """\
scenes:
  - id: charge_now
    name: Charge now
    actions:
      - {device: garage.charger, action: start}
"""


def write_scene_config(root: Path, scenes_yaml: str = SEED_YAML) -> Path:
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "devices.yaml").write_text(DEVICES, encoding="utf-8")
    (cfg / "scenes.yaml").write_text(scenes_yaml, encoding="utf-8")
    return cfg


def scene(name: str = "Movie night", *, id: str | None = None, icon: str | None = None,  # noqa: A002
          actions: list[dict[str, Any]] | None = None, order: int | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {
        "name": name,
        "icon": icon,
        "actions": actions if actions is not None else [act()],
    }
    if id is not None:
        body["id"] = id
    if order is not None:
        body["order"] = order
    return body


def act(device: str = KITCHEN, action: str = "turn_on", **params: Any) -> dict[str, Any]:
    return {"device": device, "action": action, "params": params}


def ids(items: list[dict[str, Any]]) -> list[str]:
    return [item["id"] for item in items]


@asynccontextmanager
async def running(app):
    """Lifespan entered by hand (ASGITransport skips it); yields an httpx client once HA is synced."""
    async with app.router.lifespan_context(app):
        store = app.state.services.store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="HA sync")
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT, headers=AUTH) as http:
            yield http


@asynccontextmanager
async def serve(app):
    """Real uvicorn on an ephemeral port (for WS). Yields the port once HA is synced."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    server = uvicorn.Server(uvicorn.Config(app, lifespan="on", log_level="warning", access_log=False))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        await wait_until(lambda: server.started, timeout=TIMEOUT, message="uvicorn start")
        store = app.state.services.store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="HA sync")
        yield sock.getsockname()[1]
    finally:
        server.should_exit = True
        await asyncio.wait_for(task, 10)
        sock.close()


async def recv_until(ws, predicate, timeout: float = TIMEOUT) -> list[dict]:
    """Receive until a message matches ``predicate``; everything received, match last."""
    seen: list[dict] = []

    async def loop() -> None:
        while True:
            msg = json.loads(await ws.recv())
            seen.append(msg)
            if predicate(msg):
                return

    await asyncio.wait_for(loop(), timeout)
    return seen


@pytest.fixture
def scene_config(tmp_path: Path) -> Path:
    return write_scene_config(tmp_path)


@pytest.fixture
def db_path(tmp_path: Path) -> str:
    return str(tmp_path / "hub.db")


@pytest_asyncio.fixture(loop_scope="function")
async def api(fake_ha: FakeHA, scene_config: Path, db_path: str):
    app = create_app(make_settings(scene_config, fake_ha.http_url, db_path=db_path))
    async with running(app) as http:
        yield http


async def listed(http: httpx.AsyncClient) -> list[dict[str, Any]]:
    return (await http.get("/api/scenes")).json()


# ============================================================================ seeding from scenes.yaml
async def test_yaml_seeds_once_and_a_restart_keeps_the_db(fake_ha: FakeHA, scene_config: Path, db_path: str):
    async with running(create_app(make_settings(scene_config, fake_ha.http_url, db_path=db_path))) as http:
        assert ids(await listed(http)) == ["seed_on", "seed_off"]
        assert (await http.post("/api/scenes", json=scene(id="added"), headers=AUTH)).status_code == 201
        assert (await http.delete("/api/scenes/seed_off", headers=AUTH)).status_code == 204

    (scene_config / "scenes.yaml").write_text(CHANGED_YAML, encoding="utf-8")
    async with running(create_app(make_settings(scene_config, fake_ha.http_url, db_path=db_path))) as http:
        # changed yaml is not imported again; the DB keeps its edits (added kept, deleted stays deleted)
        assert ids(await listed(http)) == ["seed_on", "added"]


async def test_yaml_cannot_seed_a_charger_start(fake_ha: FakeHA, tmp_path: Path):
    cfg = write_scene_config(tmp_path / "forbidden", FORBIDDEN_YAML)
    try:
        app = create_app(make_settings(cfg, fake_ha.http_url, db_path=str(tmp_path / "hub.db")))
    except ConfigError:
        return  # refused at load: safe
    async with running(app) as http:
        for sc in await listed(http):
            assert not any(a["device"] == CHARGER and a["action"] in {"start", "stop", "schedule"} for a in sc["actions"]), sc


# ============================================================================ GET / POST / PUT / DELETE
async def test_get_is_ordered_by_position(api: httpx.AsyncClient):
    assert (await api.post("/api/scenes", json=scene("Third", id="third"), headers=AUTH)).status_code == 201
    items = await listed(api)
    assert ids(items) == ["seed_on", "seed_off", "third"]
    assert [s["order"] for s in items] == sorted(s["order"] for s in items)


async def test_post_with_id_is_201_and_returns_the_scene(api: httpx.AsyncClient):
    r = await api.post("/api/scenes", json=scene("Movie night", id="movie", icon="mdi:movie",
                                                 actions=[act(KITCHEN, "turn_on", brightness=30)]), headers=AUTH)
    assert r.status_code == 201
    got = r.json()
    assert (got["id"], got["name"], got["icon"]) == ("movie", "Movie night", "mdi:movie")
    assert got["actions"] == [{"device": KITCHEN, "action": "turn_on", "params": {"brightness": 30}}]
    assert isinstance(got["order"], int)


async def test_post_without_id_generates_a_slug_and_suffixes_duplicates(api: httpx.AsyncClient):
    first = await api.post("/api/scenes", json=scene("Movie Night!"), headers=AUTH)
    second = await api.post("/api/scenes", json=scene("movie night"), headers=AUTH)
    third = await api.post("/api/scenes", json=scene("!!!"), headers=AUTH)
    assert [first.status_code, second.status_code, third.status_code] == [201, 201, 201]
    assert (first.json()["id"], second.json()["id"], third.json()["id"]) == ("movie_night", "movie_night_2", "scene")


async def test_post_duplicate_id_is_409_and_changes_nothing(api: httpx.AsyncClient):
    r = await api.post("/api/scenes", json=scene("Other", id="seed_on"), headers=AUTH)
    assert r.status_code == 409
    assert [s["name"] for s in await listed(api)] == ["Seed on", "Seed off"]


@pytest.mark.parametrize("bad_id", ["Has Space", "UPPER", "dash-id", "x" * 41, "trailing\n"])
async def test_explicit_id_must_match_the_slug_rule(api: httpx.AsyncClient, bad_id: str):
    # README: id is `[a-z0-9_]{1,40}`; schedules enforce this, scenes do not yet
    r = await api.post("/api/scenes", json=scene(id=bad_id), headers=AUTH)
    assert r.status_code == 422
    assert len(await listed(api)) == 2


async def test_put_replaces_name_icon_and_actions_and_keeps_order(api: httpx.AsyncClient):
    assert (await api.post("/api/scenes", json=scene("P", id="p", icon="mdi:x"), headers=AUTH)).status_code == 201
    before = next(s for s in await listed(api) if s["id"] == "seed_on")
    r = await api.put("/api/scenes/seed_on", json=scene("Evening", actions=[act(KITCHEN, "turn_off")]), headers=AUTH)
    assert r.status_code == 200
    got = next(s for s in await listed(api) if s["id"] == "seed_on")
    assert got.pop("version") != before["version"]
    assert got == {"id": "seed_on", "name": "Evening", "icon": None,
                   "actions": [{"device": KITCHEN, "action": "turn_off", "params": {}}], "order": before["order"],
                   "auto": None, "auto_status": None}

    # full replace: an omitted icon is cleared
    assert (await api.put("/api/scenes/p", json=scene("P2", actions=[act()]), headers=AUTH)).status_code == 200
    assert next(s for s in await listed(api) if s["id"] == "p")["icon"] is None


async def test_put_unknown_scene_is_404(api: httpx.AsyncClient):
    assert (await api.put("/api/scenes/ghost", json=scene(), headers=AUTH)).status_code == 404


async def test_delete_is_204_then_404(api: httpx.AsyncClient):
    assert (await api.delete("/api/scenes/seed_off", headers=AUTH)).status_code == 204
    assert ids(await listed(api)) == ["seed_on"]
    assert (await api.delete("/api/scenes/seed_off", headers=AUTH)).status_code == 404


# ============================================================================ reorder
async def test_reorder_applies_the_new_order(api: httpx.AsyncClient):
    r = await api.post("/api/scenes/reorder", json={"ids": ["seed_off", "seed_on"]}, headers=AUTH)
    assert r.status_code == 200 and ids(r.json()) == ["seed_off", "seed_on"]
    assert ids(await listed(api)) == ["seed_off", "seed_on"]


@pytest.mark.parametrize("body_ids", [
    ["seed_on"],                            # missing one
    ["seed_on", "seed_on"],                 # duplicate, same length
    ["seed_on", "seed_off", "ghost"],       # unknown id
    ["seed_on", "seed_off", "seed_off"],    # duplicate, longer
])
async def test_reorder_rejects_missing_duplicate_or_unknown_ids(api: httpx.AsyncClient, body_ids: list[str]):
    r = await api.post("/api/scenes/reorder", json={"ids": body_ids}, headers=AUTH)
    assert r.status_code == 422
    assert ids(await listed(api)) == ["seed_on", "seed_off"]


# ============================================================================ validation (422, nothing saved)
BAD_SCENES: dict[str, dict[str, Any]] = {
    "blank name": scene("   "),
    "name 41 chars": scene("n" * 41),
    "no actions": scene(actions=[]),
    "51 actions": scene(actions=[act()] * 51),
    "unknown device": scene(actions=[act("kitchen.nope")]),
    "action not for type": scene(actions=[act(KITCHEN, "open")]),
    "one bad action among good": scene(actions=[act(), act(KITCHEN, "open")]),
    "brightness out of range": scene(actions=[act(KITCHEN, "turn_on", brightness=500)]),
    "brightness wrong type": scene(actions=[act(KITCHEN, "set_brightness", brightness="high")]),
    "required param missing": scene(actions=[act(KITCHEN, "set_brightness")]),
    "unknown param": scene(actions=[act(KITCHEN, "turn_on", colour="red")]),
}


@pytest.mark.parametrize("body", BAD_SCENES.values(), ids=BAD_SCENES.keys())
async def test_invalid_scene_is_422_and_saves_nothing(api: httpx.AsyncClient, body: dict[str, Any]):
    r = await api.post("/api/scenes", json=body, headers=AUTH)
    assert r.status_code == 422, r.text
    assert ids(await listed(api)) == ["seed_on", "seed_off"]


async def test_422_names_the_bad_action_index(api: httpx.AsyncClient):
    r = await api.post("/api/scenes", json=BAD_SCENES["one bad action among good"], headers=AUTH)
    assert r.status_code == 422 and "actions[1]" in r.text and "actions[0]" not in r.text


async def test_name_and_action_count_boundaries_are_accepted(api: httpx.AsyncClient):
    assert (await api.post("/api/scenes", json=scene("n" * 40, id="long_name"), headers=AUTH)).status_code == 201
    assert (await api.post("/api/scenes", json=scene(id="many", actions=[act()] * 50), headers=AUTH)).status_code == 201


@pytest.mark.parametrize("action", ["start", "stop", "schedule"])
async def test_charger_start_stop_schedule_are_refused_in_scenes(api: httpx.AsyncClient, action: str):
    params = {"delay_minutes": 30} if action == "schedule" else {}
    r = await api.post("/api/scenes", json=scene(id=f"ev_{action}", actions=[act(CHARGER, action, **params)]),
                       headers=AUTH)
    assert r.status_code == 422 and "safety" in r.text
    assert (await api.put("/api/scenes/seed_on", json=scene(actions=[act(CHARGER, action, **params)]),
                          headers=AUTH)).status_code == 422
    assert ids(await listed(api)) == ["seed_on", "seed_off"]


async def test_charger_set_current_is_allowed_and_range_checked(api: httpx.AsyncClient):
    ok = await api.post("/api/scenes", json=scene(id="ev_limit", actions=[act(CHARGER, "set_current", current_a=16)]),
                        headers=AUTH)
    assert ok.status_code == 201
    low = await api.post("/api/scenes", json=scene(id="ev_zero", actions=[act(CHARGER, "set_current", current_a=0)]),
                         headers=AUTH)
    assert low.status_code == 422


# ============================================================================ WS, activity, runs, rules
async def test_ws_scenes_message_follows_each_create_update_delete(fake_ha: FakeHA, scene_config: Path, db_path: str):
    app = create_app(make_settings(scene_config, fake_ha.http_url, db_path=db_path))
    async with serve(app) as port:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=TIMEOUT) as http:
            async with connect(f"ws://127.0.0.1:{port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
                await recv_until(ws, lambda m: m.get("type") == "snapshot")
                assert (await http.post("/api/scenes", json=scene(id="ws_one"), headers=AUTH)).status_code == 201
                await recv_until(ws, lambda m: m.get("type") == "scenes" and "ws_one" in ids(m["scenes"]))
                assert (await http.put("/api/scenes/ws_one", json=scene("Renamed"), headers=AUTH)).status_code == 200
                await recv_until(ws, lambda m: m.get("type") == "scenes"
                                 and any(s["id"] == "ws_one" and s["name"] == "Renamed" for s in m["scenes"]))
                assert (await http.delete("/api/scenes/ws_one", headers=AUTH)).status_code == 204
                await recv_until(ws, lambda m: m.get("type") == "scenes" and "ws_one" not in ids(m["scenes"]))


async def test_scene_edits_write_scene_edit_activity(api: httpx.AsyncClient):
    assert (await api.post("/api/scenes", json=scene("Tracked", id="tracked"), headers=AUTH)).status_code == 201
    assert (await api.put("/api/scenes/tracked", json=scene("Tracked 2"), headers=AUTH)).status_code == 200
    assert (await api.post("/api/scenes/reorder", json={"ids": ["tracked", "seed_on", "seed_off"]},
                           headers=AUTH)).status_code == 200
    assert (await api.delete("/api/scenes/tracked", headers=AUTH)).status_code == 204
    acts = (await api.get("/api/activity", params={"limit": 100}, headers=AUTH)).json()
    edits = [a for a in acts if a["kind"] == "scene_edit"]
    assert {a["action"] for a in edits} == {"create", "update", "reorder", "delete"}
    assert all(a["source"] == "user:phone" for a in edits)
    created = next(a for a in edits if a["action"] == "create")
    assert created["params"] == {"scene": "tracked", "name": "Tracked"} and "Tracked" in created["message"]


async def test_deleted_scene_keeps_its_name_in_run_and_edit_activity(api: httpx.AsyncClient):
    body = scene("BU测试", id="bu_test", actions=[act(KITCHEN, "turn_off")])
    assert (await api.post("/api/scenes", json=body, headers=AUTH)).status_code == 201
    assert (await api.post("/api/scenes/bu_test/run", headers=AUTH)).status_code == 200
    assert (await api.delete("/api/scenes/bu_test", headers=AUTH)).status_code == 204
    acts = (await api.get("/api/activity", params={"limit": 100}, headers=AUTH)).json()
    [run] = [a for a in acts if a["kind"] == "scene" and a["action"] == "bu_test"]
    assert run["params"]["name"] == "BU测试"
    [deleted] = [a for a in acts if a["kind"] == "scene_edit" and a["action"] == "delete"]
    assert deleted["params"] == {"scene": "bu_test", "name": "BU测试"}


async def test_run_of_an_edited_scene_calls_ha_with_the_new_actions(api: httpx.AsyncClient, fake_ha: FakeHA):
    r = await api.put("/api/scenes/seed_on", json=scene("Seed on", actions=[act(KITCHEN, "turn_off")]), headers=AUTH)
    assert r.status_code == 200
    fake_ha.clear_received()
    run = await api.post("/api/scenes/seed_on/run", headers=AUTH)
    assert run.status_code == 200 and run.json()["ok"] is True
    calls = fake_ha.received_messages("call_service")
    assert [(c["domain"], c["service"]) for c in calls] == [("light", "turn_off")]
    assert KITCHEN_ENT in json.dumps(calls[0])


LATE_RULE = """\
from app.automations import on_state


@on_state("kitchen.lights", to="off")
async def late_scene_rule(ctx):
    await ctx.scenes.run("made_later")
"""


async def test_rule_runs_a_scene_created_after_startup(fake_ha: FakeHA, scene_config: Path, db_path: str, tmp_path: Path):
    rules = tmp_path / "rules"
    rules.mkdir()
    (rules / "late.py").write_text(LATE_RULE, encoding="utf-8")
    app = create_app(make_settings(scene_config, fake_ha.http_url, db_path=db_path, automations_dir=rules))
    async with running(app) as http:
        r = await http.post("/api/scenes", json=scene(id="made_later", actions=[act(KITCHEN, "turn_off")]),
                            headers=AUTH)
        assert r.status_code == 201
        fake_ha.clear_received()
        run = await http.post("/api/automations/late_scene_rule/run", headers=AUTH)
        assert run.status_code == 200 and run.json()["ok"] is True, run.text
        calls = fake_ha.received_messages("call_service")
        assert [(c["domain"], c["service"]) for c in calls] == [("light", "turn_off")]


# ============================================================================ import-yaml CLI
def _db_scenes(db: str) -> list[dict[str, Any]]:
    async def read() -> list[dict[str, Any]]:
        database = Database(db)
        await database.connect(prune_activity=False)
        try:
            return await database.load_scenes()
        finally:
            await database.close()

    return asyncio.run(asyncio.wait_for(read(), TIMEOUT))


def _db_add(db: str, row: dict[str, Any]) -> None:
    async def add() -> None:
        database = Database(db)
        await database.connect(prune_activity=False)
        try:
            await database.save_scene(row)
        finally:
            await database.close()

    asyncio.run(asyncio.wait_for(add(), TIMEOUT))


def test_cli_import_yaml_adds_missing_ids_then_replace_drops_db_only_scenes(
    scene_config: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    db = str(tmp_path / "cli.db")
    monkeypatch.setenv("CONFIG_DIR", str(scene_config))

    def run_cli(*args: str) -> str:
        monkeypatch.setattr(sys, "argv", ["app.tools.scenes", "--db-path", db, "import-yaml", *args])
        scenes_cli.main()
        return capsys.readouterr().out.strip()

    assert run_cli() == "imported 2 scene(s)"
    assert ids(_db_scenes(db)) == ["seed_on", "seed_off"]

    # edits made through the DB survive a plain import; yaml adds only the missing id
    _db_add(db, {"id": "db_only", "name": "DB only", "icon": None, "actions": [], "order": 9})
    (scene_config / "scenes.yaml").write_text(SEED_YAML.replace("Seed on", "Changed") + """\
  - id: cli_new
    name: CLI new
    actions:
      - {device: kitchen.lights, action: turn_off}
""", encoding="utf-8")
    assert run_cli() == "imported 1 scene(s)"
    rows = {s["id"]: s for s in _db_scenes(db)}
    assert set(rows) == {"seed_on", "seed_off", "db_only", "cli_new"}
    assert rows["seed_on"]["name"] == "Seed on"

    # --replace drops every DB scene first, so db_only goes and yaml content wins
    assert run_cli("--replace") == "imported 3 scene(s) (replaced all)"
    replaced = _db_scenes(db)
    assert ids(replaced) == ["seed_on", "seed_off", "cli_new"]
    assert replaced[0]["name"] == "Changed"
