"""Kiosk layouts (``/api/kiosk/{room}``), wallpapers (``/api/wallpapers``), WS ``kiosk`` and activity ``kiosk_edit``
(app/core/kiosk.py, app/api/kiosk_routes.py). REST goes through httpx ASGITransport with the lifespan entered by hand;
WS and the scene-change tests use a real uvicorn server. Helpers come from test_scenes_crud. Every await has a timeout.
"""

from __future__ import annotations

import asyncio
import re
import struct
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
from websockets.asyncio.client import connect

from app.core.db import Database
from app.main import create_app
from fake_ha import FakeHA
from support import PHONE_TOKEN, make_settings
from test_scenes_crud import act, recv_until, running, scene, serve

TIMEOUT = 5.0
AUTH = {"Authorization": f"Bearer {PHONE_TOKEN}"}
SPARES = 8
KITCHEN_LIGHTS = "kitchen.lights"
TEMP, HUMID, PM25, POWER, MOTION = "kitchen.temp", "kitchen.humidity", "kitchen.air_quality", "kitchen.power", "kitchen.motion"
# Controllable kitchen devices in devices.yaml order: 13 in total, so the default layout caps at 12.
KITCHEN_TILES = ["kitchen.lights", "kitchen.window", "kitchen.ceiling_fan", "kitchen.ac", "kitchen.decor"] + [
    f"kitchen.spare_{i}" for i in range(SPARES)
]
DEFAULT_SCREENSAVER = {"mode": "clock", "wallpapers": [], "interval_s": 60, "night_dim": True, "idle_s": 120}
# alias, HA entity, type, room. The pm25 sensor is listed first on purpose: defaults sort by class, not by file order.
DEVICES: list[tuple[str, str, str, str]] = [
    ("kitchen.air_quality", "sensor.air_quality", "sensor", "kitchen"),
    ("kitchen.power", "sensor.power_meter", "sensor", "kitchen"),
    ("kitchen.temp", "sensor.outside_temperature", "sensor", "kitchen"),
    ("kitchen.humidity", "sensor.outside_humidity", "sensor", "kitchen"),
    ("kitchen.lights", "light.kitchen_lights", "light", "kitchen"),
    ("kitchen.window", "cover.kitchen_window", "cover", "kitchen"),
    ("kitchen.ceiling_fan", "fan.ceiling_fan", "fan", "kitchen"),
    ("kitchen.ac", "climate.hvac", "climate", "kitchen"),
    ("kitchen.decor", "switch.decorative_lights", "switch", "kitchen"),
    ("kitchen.motion", "binary_sensor.movement_backyard", "binary_sensor", "kitchen"),
    ("bedroom.bed_light", "light.bed_light", "light", "bedroom"),
    *[(f"kitchen.spare_{i}", f"light.spare_{i}", "light", "kitchen") for i in range(SPARES)],  # no HA state
]
ROOMS = """\
rooms:
  - {id: kitchen, name: Kitchen, order: 1}
  - {id: bedroom, name: Bedroom, order: 2}
  - {id: empty, name: Empty room, order: 3}
devices:
"""


def devices_yaml(drop: tuple[str, ...] = ()) -> str:
    out = ROOMS
    for alias, entity, typ, room in DEVICES:
        if alias not in drop:
            out += f"  {alias}:\n    entity: {entity}\n    room: {room}\n    type: {typ}\n"
    return out


# ============================================================================ fixtures and helpers
@dataclass
class Env:
    http: httpx.AsyncClient
    root: Path
    app: Any = None
    ws: Any = None
    port: int = 0

    @property
    def wallpapers(self) -> Path:
        return self.root / "wallpapers"


async def seed(fake_ha: FakeHA) -> None:
    await fake_ha.set_state("sensor.air_quality", "18", {"device_class": "pm25", "unit_of_measurement": "ug/m3"})


def make_app(fake_ha: FakeHA, root: Path, *, drop: tuple[str, ...] = (), **overrides: Any) -> Any:
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    (cfg / "devices.yaml").write_text(devices_yaml(drop), encoding="utf-8")
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    return create_app(make_settings(cfg, fake_ha.http_url, db_path=str(root / "hub.db"), **overrides))


@asynccontextmanager
async def start(fake_ha: FakeHA, root: Path, *, drop: tuple[str, ...] = (), **overrides: Any) -> AsyncIterator[Env]:
    await seed(fake_ha)
    app = make_app(fake_ha, root, drop=drop, **overrides)
    async with running(app) as http:
        yield Env(http=http, root=root, app=app)


@asynccontextmanager
async def live(fake_ha: FakeHA, root: Path) -> AsyncIterator[Env]:
    await seed(fake_ha)
    app = make_app(fake_ha, root)
    async with serve(app) as port:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=TIMEOUT, headers=AUTH) as http:
            async with connect(f"ws://127.0.0.1:{port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
                await recv_until(ws, lambda m: m.get("type") == "snapshot")
                yield Env(http=http, root=root, app=app, ws=ws, port=port)


@asynccontextmanager
async def anon(env: Env) -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=env.app), base_url="http://test",
                                 timeout=TIMEOUT) as http:
        yield http


@pytest_asyncio.fixture(loop_scope="function")
async def env(fake_ha: FakeHA, tmp_path: Path):
    async with start(fake_ha, tmp_path) as e:
        yield e


def kiosk_for(room: str) -> Callable[[dict[str, Any]], bool]:
    return lambda m: m.get("type") == "kiosk" and m.get("room") == room


async def get_layout(http: httpx.AsyncClient, room: str) -> dict[str, Any]:
    r = await http.get(f"/api/kiosk/{room}")
    assert r.status_code == 200, r.text
    return r.json()


async def create_scene(http: httpx.AsyncClient, sid: str, device: str = KITCHEN_LIGHTS) -> None:
    r = await http.post("/api/scenes", json=scene(sid, id=sid, actions=[act(device, "turn_on")]))
    assert r.status_code == 201, r.text


def png(width: int = 5, height: int = 7) -> bytes:
    """PNG signature + IHDR (CRC not checked by the server)."""
    ihdr = struct.pack(">II", width, height) + bytes([8, 2, 0, 0, 0])
    return b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + ihdr + b"\x00" * 4


def jpeg(width: int = 4, height: int = 3) -> bytes:
    """SOI + SOF0 (1 component) + EOI."""
    sof = bytes([0xFF, 0xC0]) + struct.pack(">HBHHB", 11, 8, height, width, 1) + bytes([1, 0x11, 0])
    return b"\xff\xd8" + sof + b"\xff\xd9"


def webp(width: int = 10, height: int = 20) -> bytes:
    """RIFF/WEBP with a VP8X chunk carrying the canvas size."""
    vp8x = struct.pack("<I", 0) + (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")
    chunk = b"VP8X" + struct.pack("<I", 10) + vp8x
    return b"RIFF" + struct.pack("<I", 4 + len(chunk)) + b"WEBP" + chunk


async def upload(http: httpx.AsyncClient, data: bytes, ctype: str | None = "image/png", **kw: Any) -> httpx.Response:
    return await http.post("/api/wallpapers", content=data, headers={"Content-Type": ctype} if ctype else {}, **kw)


async def upload_id(http: httpx.AsyncClient, data: bytes | None = None, ctype: str = "image/png") -> str:
    r = await upload(http, data if data is not None else png(), ctype)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def chunks(data: bytes, size: int) -> AsyncIterator[bytes]:
    for i in range(0, len(data), size):
        yield data[i : i + size]


async def db_delete_wallpaper(db: Path, wid: str) -> None:
    """Remove a wallpaper row behind the service's back (no layout cleanup)."""

    async def run() -> None:
        database = Database(str(db))
        await database.connect(prune_activity=False)
        try:
            await database.delete_wallpaper(wid)
        finally:
            await database.close()

    await asyncio.wait_for(run(), TIMEOUT)


def files_in(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.iterdir()) if folder.exists() else []


# ============================================================================ layout: defaults
async def test_default_layout_is_computed_from_the_room(env: Env):
    lay = await get_layout(env.http, "kitchen")
    assert set(lay) == {"room", "tiles", "readings", "scenes", "screensaver", "customized"}
    assert lay["room"] == "kitchen" and lay["customized"] is False
    assert lay["tiles"] == KITCHEN_TILES[:12]  # controllable only, max 12; sensors and motion excluded
    # temperature, humidity, pm25 in that order; the power sensor (other class) is cut by the max of 3
    assert lay["readings"] == [{"device": TEMP, "attr": None}, {"device": HUMID, "attr": None},
                               {"device": PM25, "attr": None}]
    assert lay["scenes"] == []
    assert lay["screensaver"] == DEFAULT_SCREENSAVER


async def test_empty_room_default_is_blank(env: Env):
    lay = await get_layout(env.http, "empty")
    assert (lay["tiles"], lay["readings"], lay["scenes"], lay["customized"]) == ([], [], [], False)


async def test_default_scenes_are_the_first_four_that_act_on_the_room(env: Env):
    await create_scene(env.http, "bed_on", device="bedroom.bed_light")  # not a kitchen device: excluded
    for sid in ["k1", "k2", "k3", "k4", "k5"]:
        await create_scene(env.http, sid)
    assert (await get_layout(env.http, "kitchen"))["scenes"] == ["k1", "k2", "k3", "k4"]


async def test_default_follows_device_room_override_live(env: Env):
    assert (await env.http.put("/api/devices/kitchen.decor/room", json={"room": "bedroom"})).status_code == 200
    assert (await env.http.put(f"/api/devices/{TEMP}/room", json={"room": "bedroom"})).status_code == 200
    kitchen = await get_layout(env.http, "kitchen")
    bedroom = await get_layout(env.http, "bedroom")
    assert "kitchen.decor" not in kitchen["tiles"] and "kitchen.decor" in bedroom["tiles"]
    assert [r["device"] for r in kitchen["readings"]] == [HUMID, PM25, POWER]  # power now fills the third slot
    assert TEMP in [r["device"] for r in bedroom["readings"]]


async def test_unknown_room_is_404(env: Env):
    assert (await env.http.get("/api/kiosk/ghost")).status_code == 404
    assert (await env.http.put("/api/kiosk/ghost", json={})).status_code == 404
    assert (await env.http.delete("/api/kiosk/ghost")).status_code == 404


async def test_kiosk_endpoints_require_auth(env: Env):
    async with anon(env) as http:
        assert (await http.get("/api/kiosk/kitchen")).status_code == 401
        assert (await http.put("/api/kiosk/kitchen", json={})).status_code == 401
        assert (await http.delete("/api/kiosk/kitchen")).status_code == 401
        assert (await http.get("/api/kiosk/kitchen", headers={"Authorization": "Bearer nope"})).status_code == 401
    assert (await get_layout(env.http, "kitchen"))["customized"] is False


# ============================================================================ layout: PUT / DELETE / validation
async def test_put_replaces_the_layout_and_get_returns_it(env: Env):
    await create_scene(env.http, "k1")
    payload = {
        "tiles": ["kitchen.decor", "bedroom.bed_light"],
        "readings": [{"device": TEMP}, {"device": MOTION}],
        "scenes": ["k1"],
        "screensaver": {"mode": "wallpaper", "wallpapers": [], "interval_s": 30, "night_dim": False, "idle_s": 300},
    }
    r = await env.http.put("/api/kiosk/kitchen", json=payload)
    assert r.status_code == 200, r.text
    expected = {
        "room": "kitchen", "tiles": ["kitchen.decor", "bedroom.bed_light"],
        "readings": [{"device": TEMP, "attr": None}, {"device": MOTION, "attr": None}],
        "scenes": ["k1"], "screensaver": payload["screensaver"], "customized": True,
    }
    assert r.json() == expected
    assert await get_layout(env.http, "kitchen") == expected

    # full replace: an empty body clears every field
    r = await env.http.put("/api/kiosk/kitchen", json={})
    assert r.status_code == 200
    assert (r.json()["tiles"], r.json()["readings"], r.json()["scenes"]) == ([], [], [])
    assert r.json()["screensaver"] == DEFAULT_SCREENSAVER and r.json()["customized"] is True


async def test_devices_from_other_rooms_and_binary_sensor_readings_are_allowed(env: Env):
    r = await env.http.put("/api/kiosk/kitchen", json={"tiles": ["bedroom.bed_light"], "readings": [{"device": MOTION}]})
    assert r.status_code == 200
    assert r.json()["tiles"] == ["bedroom.bed_light"]
    assert r.json()["readings"] == [{"device": MOTION, "attr": None}]


async def test_limit_and_range_boundaries_are_accepted(env: Env):
    r = await env.http.put("/api/kiosk/kitchen", json={
        "tiles": KITCHEN_TILES[:12],
        "screensaver": {"interval_s": 10, "idle_s": 30},
    })
    assert r.status_code == 200 and len(r.json()["tiles"]) == 12
    r = await env.http.put("/api/kiosk/kitchen", json={"screensaver": {"interval_s": 3600, "idle_s": 3600}})
    assert r.status_code == 200


BAD_LAYOUTS: dict[str, tuple[dict[str, Any], str]] = {
    "unknown tile": ({"tiles": ["nope.device"]}, "unknown device"),
    "unknown reading device": ({"readings": [{"device": "nope.device"}]}, "unknown device"),
    "unknown scene": ({"scenes": ["ghost"]}, "unknown scene"),
    "unknown wallpaper": ({"screensaver": {"wallpapers": ["ghost"]}}, "unknown wallpaper"),
    "duplicate tile": ({"tiles": ["kitchen.lights", "kitchen.lights"]}, "duplicates"),
    "duplicate reading": ({"readings": [{"device": TEMP}, {"device": TEMP}]}, "duplicates"),
    "duplicate scene": ({"scenes": ["k1", "k1"]}, "duplicates"),
    "duplicate wallpaper": ({"screensaver": {"wallpapers": ["w", "w"]}}, "duplicates"),
    "13 tiles": ({"tiles": KITCHEN_TILES}, "tiles: at most 12"),
    "7 readings": ({"readings": [{"device": TEMP}] * 7}, "readings: at most 6"),
    "7 scenes": ({"scenes": ["k1"] * 7}, "scenes: at most 6"),
    "21 wallpapers": ({"screensaver": {"wallpapers": [f"w{i}" for i in range(21)]}},
                      "screensaver.wallpapers: at most 20"),
    "switch as reading": ({"readings": [{"device": "kitchen.decor"}]}, "not a numeric"),
    "light attr not numeric": ({"readings": [{"device": KITCHEN_LIGHTS, "attr": "on"}]}, "not a numeric"),
    "bad mode": ({"screensaver": {"mode": "video"}}, "clock or wallpaper"),
    "interval below 10": ({"screensaver": {"interval_s": 9}}, "interval_s"),
    "interval above 3600": ({"screensaver": {"interval_s": 3601}}, "interval_s"),
    "idle below 30": ({"screensaver": {"idle_s": 29}}, "idle_s"),
    "idle above 3600": ({"screensaver": {"idle_s": 3601}}, "idle_s"),
    "interval as string": ({"screensaver": {"interval_s": "60"}}, "interval_s"),
}


@pytest.mark.parametrize("payload, needle", list(BAD_LAYOUTS.values()), ids=list(BAD_LAYOUTS))
async def test_invalid_layout_is_422_and_saves_nothing(env: Env, payload: dict[str, Any], needle: str):
    r = await env.http.put("/api/kiosk/kitchen", json=payload)
    assert r.status_code == 422, r.text
    assert needle in r.text
    assert (await get_layout(env.http, "kitchen"))["customized"] is False


async def test_put_body_over_64_kb_is_413_and_saves_nothing(env: Env):
    padded = b'{"tiles": []}' + b" " * (64 * 1024)  # valid JSON, but over the cap
    r = await env.http.put("/api/kiosk/kitchen", content=padded, headers={"Content-Type": "application/json"})
    assert r.status_code == 413, r.text
    assert (await get_layout(env.http, "kitchen"))["customized"] is False


async def test_delete_resets_to_the_default(env: Env):
    assert (await env.http.put("/api/kiosk/kitchen", json={"tiles": ["kitchen.decor"]})).status_code == 200
    r = await env.http.delete("/api/kiosk/kitchen")
    assert r.status_code == 200
    assert r.json() == await get_layout(env.http, "kitchen")
    assert r.json()["customized"] is False and r.json()["tiles"] == KITCHEN_TILES[:12]


async def test_layout_and_wallpapers_survive_restart(fake_ha: FakeHA, tmp_path: Path):
    async with start(fake_ha, tmp_path) as first:
        wid = await upload_id(first.http)
        r = await first.http.put("/api/kiosk/kitchen", json={
            "tiles": ["kitchen.decor"], "screensaver": {"mode": "wallpaper", "wallpapers": [wid]},
        })
        assert r.status_code == 200
        before = r.json()
    async with start(fake_ha, tmp_path) as second:
        assert await get_layout(second.http, "kitchen") == before
        assert [w["id"] for w in (await second.http.get("/api/wallpapers")).json()] == [wid]
        assert (await second.http.get(f"/api/wallpapers/{wid}")).status_code == 200

    async with start(fake_ha, tmp_path) as third:
        assert (await third.http.delete("/api/kiosk/kitchen")).status_code == 200
    async with start(fake_ha, tmp_path) as fourth:
        assert (await get_layout(fourth.http, "kitchen"))["customized"] is False  # reset is persisted too


async def test_stale_device_scene_and_wallpaper_refs_are_filtered_on_read(fake_ha: FakeHA, tmp_path: Path):
    async with start(fake_ha, tmp_path) as first:
        await create_scene(first.http, "k1")
        await create_scene(first.http, "k2")
        wid = await upload_id(first.http)
        r = await first.http.put("/api/kiosk/kitchen", json={
            "tiles": ["kitchen.decor", KITCHEN_LIGHTS],
            "readings": [{"device": TEMP}, {"device": MOTION}],
            "scenes": ["k1", "k2"],
            "screensaver": {"mode": "wallpaper", "wallpapers": [wid]},
        })
        assert r.status_code == 200, r.text
        assert (await first.http.delete("/api/scenes/k1", headers=AUTH)).status_code == 204
    await db_delete_wallpaper(tmp_path / "hub.db", wid)

    # restart without kitchen.decor in devices.yaml
    async with start(fake_ha, tmp_path, drop=("kitchen.decor",)) as second:
        lay = await get_layout(second.http, "kitchen")
        assert lay["customized"] is True
        assert lay["tiles"] == [KITCHEN_LIGHTS]
        assert [r["device"] for r in lay["readings"]] == [TEMP, MOTION]
        assert lay["scenes"] == ["k2"]
        assert lay["screensaver"]["wallpapers"] == []
        assert lay["screensaver"]["mode"] == "wallpaper"


# ============================================================================ WS and activity
async def test_ws_kiosk_message_after_put_and_delete(fake_ha: FakeHA, tmp_path: Path):
    async with live(fake_ha, tmp_path) as lv:
        r = await lv.http.put("/api/kiosk/kitchen", json={"tiles": ["kitchen.decor"]})
        assert r.status_code == 200
        msg = (await recv_until(lv.ws, kiosk_for("kitchen")))[-1]
        assert msg["layout"] == r.json()

        assert (await lv.http.delete("/api/kiosk/kitchen")).status_code == 200
        msg = (await recv_until(lv.ws, kiosk_for("kitchen")))[-1]
        assert msg["layout"]["customized"] is False and msg["layout"]["tiles"] == KITCHEN_TILES[:12]


async def test_ws_snapshot_on_reconnect_carries_kiosk_layouts(fake_ha: FakeHA, tmp_path: Path):
    async with live(fake_ha, tmp_path) as lv:
        assert (await lv.http.put("/api/kiosk/kitchen", json={"tiles": ["kitchen.decor"]})).status_code == 200
        async with connect(f"ws://127.0.0.1:{lv.port}/ws?token={PHONE_TOKEN}", open_timeout=TIMEOUT) as ws:
            snap = (await recv_until(ws, lambda m: m.get("type") == "snapshot"))[-1]
    assert snap["kiosk_layouts"]["kitchen"]["tiles"] == ["kitchen.decor"]
    assert snap["kiosk_layouts"]["kitchen"]["customized"] is True


async def test_ws_kiosk_message_when_a_scene_changes_the_room(fake_ha: FakeHA, tmp_path: Path):
    async with live(fake_ha, tmp_path) as lv:
        r = await lv.http.post("/api/scenes", json=scene("Kitchen on", id="k1", actions=[act(KITCHEN_LIGHTS, "turn_on")]))
        assert r.status_code == 201
        msg = (await recv_until(lv.ws, kiosk_for("kitchen")))[-1]
        assert msg["layout"]["scenes"] == ["k1"] and msg["layout"]["customized"] is False

        # a customized layout follows the deletion of a referenced scene too
        assert (await lv.http.put("/api/kiosk/kitchen", json={"scenes": ["k1"]})).status_code == 200
        await recv_until(lv.ws, kiosk_for("kitchen"))
        assert (await lv.http.delete("/api/scenes/k1", headers=AUTH)).status_code == 204
        msg = (await recv_until(lv.ws, kiosk_for("kitchen")))[-1]
        assert msg["layout"]["scenes"] == [] and msg["layout"]["customized"] is True


async def test_ws_kiosk_message_when_a_referenced_wallpaper_is_deleted(fake_ha: FakeHA, tmp_path: Path):
    async with live(fake_ha, tmp_path) as lv:
        wid = await upload_id(lv.http)
        r = await lv.http.put("/api/kiosk/kitchen", json={"screensaver": {"mode": "wallpaper", "wallpapers": [wid]}})
        assert r.status_code == 200
        await recv_until(lv.ws, kiosk_for("kitchen"))
        assert (await lv.http.delete(f"/api/wallpapers/{wid}")).status_code == 204
        msg = (await recv_until(lv.ws, kiosk_for("kitchen")))[-1]
        assert msg["layout"]["screensaver"]["wallpapers"] == [] and msg["layout"]["screensaver"]["mode"] == "wallpaper"


async def test_layout_edits_write_kiosk_edit_activity(env: Env):
    assert (await env.http.put("/api/kiosk/kitchen", json={"tiles": ["kitchen.decor"]})).status_code == 200
    wid = await upload_id(env.http)
    assert (await env.http.delete(f"/api/wallpapers/{wid}")).status_code == 204
    assert (await env.http.delete("/api/kiosk/kitchen")).status_code == 200

    acts = (await env.http.get("/api/activity", params={"limit": 100})).json()
    edits = [a for a in acts if a["kind"] == "kiosk_edit"]
    assert {a["action"] for a in edits} == {"update", "reset", "wallpaper_add", "wallpaper_delete"}
    assert all(a["source"] == "user:phone" for a in edits)
    update = next(a for a in edits if a["action"] == "update")
    assert update["params"] == {"room": "kitchen"} and "kitchen" in update["message"]
    added = next(a for a in edits if a["action"] == "wallpaper_add")
    assert added["params"] == {"wallpaper": wid}


# ============================================================================ wallpapers: upload
@pytest.mark.parametrize("data, ctype, ext, size", [
    (jpeg(4, 3), "image/jpeg", "jpg", (4, 3)),
    (png(5, 7), "image/png", "png", (5, 7)),
    (webp(10, 20), "image/webp", "webp", (10, 20)),
], ids=["jpeg", "png", "webp"])
async def test_valid_upload_is_201_with_metadata_and_file(env: Env, data: bytes, ctype: str, ext: str, size: tuple[int, int]):
    r = await upload(env.http, data, ctype, params={"name": "Lake view"})
    assert r.status_code == 201, r.text
    row = r.json()
    assert set(row) == {"id", "name", "content_type", "size", "width", "height", "created_at", "url"}
    assert re.fullmatch(r"[0-9a-f]{16}", row["id"])
    assert (row["name"], row["content_type"], row["size"]) == ("Lake view", ctype, len(data))
    assert (row["width"], row["height"]) == size
    assert (env.wallpapers / f"{row['id']}.{ext}").read_bytes() == data
    assert [w["id"] for w in (await env.http.get("/api/wallpapers")).json()] == [row["id"]]
    assert row["url"].startswith(f"/api/wallpapers/{row['id']}?exp=") and "&sig=" in row["url"]
    assert (await env.http.get(f"/api/wallpapers/{row['id']}/info")).json()["url"] == row["url"]
    async with anon(env) as http:  # the signed url alone serves the image (no Authorization)
        served = await http.get(row["url"])
        assert served.status_code == 200 and served.content == data


async def test_upload_without_name_uses_the_id_as_name(env: Env):
    row = (await upload(env.http, png())).json()
    assert row["name"] == row["id"]


async def test_upload_needs_auth(env: Env):
    async with anon(env) as http:
        assert (await upload(http, png())).status_code == 401
    assert (await env.http.get("/api/wallpapers")).json() == []


@pytest.mark.parametrize("data, ctype", [
    (png(), "image/jpeg"),                                   # magic bytes do not match the declared type
    (jpeg(), "image/png"),
    (png(), "image/svg+xml"),                                # type not allowed at all
    (b"<svg xmlns='http://www.w3.org/2000/svg'/>", "image/svg+xml"),
    (b"<html><body>x</body></html>", "text/html"),
    (png(), None),                                           # no Content-Type
    (b"", "image/png"),                                      # empty body
], ids=["png-as-jpeg", "jpeg-as-png", "png-bytes-svg", "svg-bytes", "html", "missing-type", "empty"])
async def test_wrong_type_or_magic_is_415_and_nothing_saved(env: Env, data: bytes, ctype: str | None):
    r = await upload(env.http, data, ctype)
    assert r.status_code == 415, r.text
    assert (await env.http.get("/api/wallpapers")).json() == []
    assert files_in(env.wallpapers) == []


async def test_over_limit_with_content_length_is_413_and_nothing_saved(fake_ha: FakeHA, tmp_path: Path):
    async with start(fake_ha, tmp_path, wallpaper_max_bytes=1024) as env:
        too_big = png() + b"\x00" * 2000
        r = await upload(env.http, too_big)
        assert r.status_code == 413, r.text
        assert "content-length" in {k.lower() for k in r.request.headers}
        assert (await env.http.get("/api/wallpapers")).json() == []
        assert files_in(env.wallpapers) == []


async def test_over_limit_streamed_without_content_length_is_413_and_no_partial_file(fake_ha: FakeHA, tmp_path: Path):
    async with start(fake_ha, tmp_path, wallpaper_max_bytes=1024) as env:
        too_big = png() + b"\x00" * 2000
        r = await env.http.post("/api/wallpapers", content=chunks(too_big, 300), headers={"Content-Type": "image/png"})
        assert r.status_code == 413, r.text
        assert "content-length" not in {k.lower() for k in r.request.headers}
        assert r.request.headers.get("transfer-encoding") == "chunked"
        assert (await env.http.get("/api/wallpapers")).json() == []
        assert files_in(env.wallpapers) == []  # no .part or final file left behind


async def test_size_limit_is_inclusive(fake_ha: FakeHA, tmp_path: Path):
    async with start(fake_ha, tmp_path, wallpaper_max_bytes=1024) as env:
        exact = png() + bytes(1024 - len(png()))
        assert len(exact) == 1024
        r = await env.http.post("/api/wallpapers", content=chunks(exact, 200), headers={"Content-Type": "image/png"})
        assert r.status_code == 201, r.text
        assert r.json()["size"] == 1024


async def test_header_dimensions_above_8192_are_422_and_nothing_saved(env: Env):
    r = await upload(env.http, png(9000, 10))
    assert r.status_code == 422, r.text
    assert (await env.http.get("/api/wallpapers")).json() == []
    assert files_in(env.wallpapers) == []


async def test_fifty_wallpapers_then_409(env: Env):
    for _ in range(50):
        assert (await upload(env.http, png())).status_code == 201
    r = await upload(env.http, png())
    assert r.status_code == 409, r.text
    assert len((await env.http.get("/api/wallpapers")).json()) == 50


async def test_client_name_never_reaches_the_file_path(env: Env):
    r = await upload(env.http, png(), params={"name": "../../etc/passwd"})
    assert r.status_code == 201, r.text
    row = r.json()
    assert row["name"] == "../../etc/passwd"
    assert files_in(env.wallpapers) == [f"{row['id']}.png"]
    assert not (env.root / "etc").exists() and not (env.root.parent / "etc").exists()

    # non-printable name falls back to the id
    r = await upload(env.http, png(), params={"name": "bad\x00name"})
    assert r.status_code == 201 and r.json()["name"] == r.json()["id"]


# ============================================================================ wallpapers: serve, delete, ids
async def test_get_serves_exact_bytes_headers_and_304(env: Env):
    for data, ctype in [(png(), "image/png"), (jpeg(), "image/jpeg"), (webp(), "image/webp")]:
        wid = await upload_id(env.http, data, ctype)
        r = await env.http.get(f"/api/wallpapers/{wid}")
        assert r.status_code == 200
        assert r.content == data
        assert r.headers["content-type"] == ctype
        assert r.headers["x-content-type-options"] == "nosniff"
        assert r.headers["etag"] == f'"{wid}"'
        # README (wallpaper section) says "private, no-cache"; the older max-age line in the same README disagrees
        assert r.headers["cache-control"] == "private, no-cache" and r.headers["vary"] == "Authorization"

        cached = await env.http.get(f"/api/wallpapers/{wid}", headers={"If-None-Match": f'"{wid}"'})
        assert cached.status_code == 304 and cached.content == b""
        weak = await env.http.get(f"/api/wallpapers/{wid}", headers={"If-None-Match": f'W/"x", "{wid}"'})
        assert weak.status_code == 304
        star = await env.http.get(f"/api/wallpapers/{wid}", headers={"If-None-Match": "*"})
        assert star.status_code == 304
        other = await env.http.get(f"/api/wallpapers/{wid}", headers={"If-None-Match": '"other"'})
        assert other.status_code == 200 and other.content == data


async def test_image_auth_is_signed_url_or_bearer_and_never_query_token(env: Env):
    wid = await upload_id(env.http)
    url = (await env.http.get(f"/api/wallpapers/{wid}/info")).json()["url"]
    async with anon(env) as http:
        assert (await http.get(url)).status_code == 200
        assert (await http.get(f"/api/wallpapers/{wid}")).status_code == 401
        assert (await http.get(f"/api/wallpapers/{wid}?token={PHONE_TOKEN}")).status_code == 401  # not accepted here
        assert (await http.get(f"/api/wallpapers/{wid}?token=wrong-token")).status_code == 401
        assert (await http.get(url.replace("sig=", "sig=00"))).status_code == 401  # tampered signature
        assert (await http.get(url.split("?")[0])).status_code == 401  # url without exp/sig
        assert (await http.get(f"/api/wallpapers/{wid}", headers={"Authorization": f"Bearer {PHONE_TOKEN}"})).status_code == 200


async def test_delete_removes_file_and_layout_reference(env: Env):
    wid = await upload_id(env.http)
    r = await env.http.put("/api/kiosk/kitchen", json={"screensaver": {"mode": "wallpaper", "wallpapers": [wid]}})
    assert r.status_code == 200

    r = await env.http.delete(f"/api/wallpapers/{wid}")
    assert r.status_code == 204 and r.content == b""
    assert files_in(env.wallpapers) == []
    assert (await env.http.get(f"/api/wallpapers/{wid}")).status_code == 404
    lay = await get_layout(env.http, "kitchen")
    assert lay["screensaver"]["wallpapers"] == [] and lay["screensaver"]["mode"] == "wallpaper"
    assert (await env.http.delete(f"/api/wallpapers/{wid}")).status_code == 404


async def test_unknown_wallpaper_is_404(env: Env):
    assert (await env.http.get("/api/wallpapers/0123456789abcdef")).status_code == 404
    assert (await env.http.delete("/api/wallpapers/0123456789abcdef")).status_code == 404


@pytest.mark.parametrize("wid", ["%2e%2e", "%2E%2E", "..%2F..%2Fhub.db", "%2e%2e%2fhub.db"])
async def test_traversal_ids_are_404_and_touch_nothing(env: Env, wid: str):
    assert (await env.http.get(f"/api/wallpapers/{wid}")).status_code == 404
    assert (await env.http.delete(f"/api/wallpapers/{wid}")).status_code == 404
    assert (env.root / "hub.db").exists()
    assert (await get_layout(env.http, "kitchen"))["room"] == "kitchen"
