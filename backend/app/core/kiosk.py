"""Wall-tablet kiosk: per-room layout (shared by every tablet of the room) and wallpaper files."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import os
import secrets
import struct
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field, StrictBool, StrictInt, StrictStr

from app.automations.base import PRIMARY_KEYS
from app.core.capabilities import build_state
from app.core.db import Database, log_activity_bounded
from app.core.event_bus import EventBus
from app.core.mapper import DeviceMapper
from app.core.scene_auto import NUMERIC_KEYS
from app.core.scenes import Conflict, InvalidInput, NotFound

log = logging.getLogger(__name__)

CONTROLLABLE = ("switch", "light", "fan", "cover", "climate", "media_player", "ev_charger")
MAX_TILES, MAX_READINGS, MAX_SCENES, MAX_WALLPAPERS_PER_LAYOUT, MAX_WALLPAPERS = 12, 6, 6, 20, 50
DEFAULT_READINGS, DEFAULT_SCENES = 3, 4
READING_ORDER = ("temperature", "humidity", "pm25")
TYPES = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
MAX_DIMENSION = 8192
HEAD_BYTES = 512 * 1024  # header window for magic bytes and dimensions
MAX_UPLOADS = 2
UPLOAD_DEADLINE_S = 60.0
URL_TTL_S = 24 * 3600


class ReadingBody(BaseModel):
    device: StrictStr
    attr: StrictStr | None = None


class ScreensaverBody(BaseModel):
    mode: StrictStr = "clock"
    wallpapers: list[StrictStr] = Field(default_factory=list)
    interval_s: StrictInt = 60
    night_dim: StrictBool = True
    idle_s: StrictInt = 120


class KioskBody(BaseModel):
    tiles: list[StrictStr] = Field(default_factory=list)
    readings: list[ReadingBody] = Field(default_factory=list)
    scenes: list[StrictStr] = Field(default_factory=list)
    screensaver: ScreensaverBody = Field(default_factory=ScreensaverBody)


def sniff(data: bytes) -> str | None:
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def image_size(data: bytes, ctype: str) -> tuple[int, int] | None:
    """Width/height from the header bytes, or None when not trivially available."""
    try:
        if ctype == "image/png":
            return struct.unpack(">II", data[16:24])
        if ctype == "image/webp":
            kind = data[12:16]
            if kind == b"VP8X":
                return (int.from_bytes(data[24:27], "little") + 1, int.from_bytes(data[27:30], "little") + 1)
            if kind == b"VP8L":
                bits = int.from_bytes(data[21:25], "little")
                return ((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1)
            if kind == b"VP8 ":
                w, h = struct.unpack("<HH", data[26:30])
                return (w & 0x3FFF, h & 0x3FFF)
            return None
        i = 2  # jpeg: walk the segments to the first SOFn
        while i + 9 < len(data):
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                i += 2
                continue
            length = struct.unpack(">H", data[i + 2 : i + 4])[0]
            if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
                h, w = struct.unpack(">HH", data[i + 5 : i + 9])
                return (w, h)
            i += 2 + length
    except Exception:  # noqa: BLE001 - dimensions are optional
        pass
    return None


class KioskService:
    def __init__(
        self, db: Database, mapper: DeviceMapper, store: Any, bus: EventBus, scenes: list[Any],
        *, wallpaper_dir: Path | None, max_bytes: int, lock: asyncio.Lock | None = None,
    ) -> None:
        self.db, self.mapper, self.store, self.bus, self.scenes = db, mapper, store, bus, scenes
        self.max_bytes = max_bytes
        self._dir = wallpaper_dir
        self._lock = lock or asyncio.Lock()
        self._stored: dict[str, dict[str, Any]] = {}
        self._classes: dict[str, str] = {}  # entity -> last known device_class
        self._last: dict[str, dict[str, Any]] = {}  # last layout per room we showed / broadcast
        self._unsub: Any = None
        self._wp_ids: set[str] = set()
        self._secret = b""
        self._uploads = 0

    @property
    def wallpaper_dir(self) -> Path:
        if self._dir is None:  # in-memory DB: temp folder, lives with the process
            self._dir = Path(tempfile.mkdtemp(prefix="hub-wallpapers-"))
        return self._dir

    async def start(self) -> None:
        self._stored = await self.db.load_kiosk_layouts()
        secret = await self.db.get_meta("wallpaper_secret")
        if secret is None:
            secret = secrets.token_hex(32)
            await self.db.set_meta("wallpaper_secret", secret)
        self._secret = secret.encode()
        await asyncio.to_thread(self.wallpaper_dir.mkdir, parents=True, exist_ok=True)
        await self._reconcile()
        self._wp_ids = {w["id"] for w in await self.db.list_wallpapers()}
        self._last = {r["id"]: self._layout(r["id"], self._wp_ids) for r in self.mapper.rooms_list()}
        self._unsub = self.bus.subscribe("scenes", lambda _p: asyncio.get_running_loop().create_task(self._rebroadcast()))

    async def _reconcile(self) -> None:
        """Delete orphan files and *.part temp files; drop rows whose file is missing."""
        rows = await self.db.list_wallpapers()
        wanted = {self._path(r).name: r for r in rows if r["content_type"] in TYPES}
        present = await asyncio.to_thread(lambda: [p.name for p in self.wallpaper_dir.iterdir() if p.is_file()])
        for name in present:
            if name not in wanted:
                log.warning("removing orphan wallpaper file %s", name)
                await asyncio.to_thread((self.wallpaper_dir / name).unlink, True)
        for name, row in wanted.items():
            if name not in present:
                log.warning("wallpaper %s lost its file: dropping the row", row["id"])
                await self.db.delete_wallpaper(row["id"])

    def snapshot(self) -> dict[str, dict[str, Any]]:
        """{room: layout} for the WS snapshot."""
        return {r["id"]: self._layout(r["id"], self._wp_ids) for r in self.mapper.rooms_list()}

    # ---- signed urls -------------------------------------------------------------
    def _sig(self, wid: str, exp: int) -> str:
        return hmac.new(self._secret, f"{wid}.{exp}".encode(), hashlib.sha256).hexdigest()

    def url(self, wid: str) -> str:
        exp = -(-(int(time.time()) + URL_TTL_S) // 3600) * 3600  # +24h, rounded up to the hour: URLs stay cacheable
        return f"/api/wallpapers/{wid}?exp={exp}&sig={self._sig(wid, exp)}"

    def valid_sig(self, wid: str, exp: str | None, sig: str | None) -> bool:
        if not exp or not sig or not exp.isdigit() or int(exp) < time.time():
            return False
        return hmac.compare_digest(self._sig(wid, int(exp)), sig)

    async def stop(self) -> None:
        if self._unsub:
            self._unsub()
            self._unsub = None

    # ---- layout ------------------------------------------------------------------
    def _room_ids(self) -> set[str]:
        return {r["id"] for r in self.mapper.rooms_list()}

    def _reading_key(self, device: str, attr: str | None) -> str | None:
        """Effective state key of a reading (omitted attr == the primary value), or None when not allowed.
        Decided from device type / config only, never from live availability."""
        cfg = self.mapper.get(device)
        if cfg is None:
            return None
        key = attr or PRIMARY_KEYS.get(cfg.type, "on")
        if cfg.type == "binary_sensor":
            return key if key == "active" else None
        if key not in build_state(cfg.type, None, cfg.options):
            return None
        return key if key in NUMERIC_KEYS.get(cfg.type, ()) else None

    def _reading_ok(self, device: str, attr: str | None) -> bool:
        return self._reading_key(device, attr) is not None

    def _sensor_class(self, alias: str, cfg: Any) -> str | None:
        """device_class that survives unavailability: config, live attributes (remembered), last known, name hint."""
        cls = cfg.options.get("device_class")
        if cls:
            return cls
        raw = self.store.get_raw(cfg.entity) if self.store is not None else None
        live = raw.attributes.get("device_class") if raw is not None else None
        if live:
            self._classes[cfg.entity] = live
            return live
        if cfg.entity in self._classes:
            return self._classes[cfg.entity]
        text = f"{alias} {cfg.name or ''}".lower()
        return next((c for c in READING_ORDER if c in text), None)

    def _default(self, room: str) -> dict[str, Any]:
        tiles, sensors = [], []
        for alias in self.mapper.aliases:
            if self.mapper.room_of(alias) != room:
                continue
            cfg = self.mapper.get(alias)
            if cfg.type in CONTROLLABLE:
                tiles.append(alias)
            elif cfg.type == "sensor" and self._reading_ok(alias, None):
                cls = self._sensor_class(alias, cfg)
                sensors.append((READING_ORDER.index(cls) if cls in READING_ORDER else len(READING_ORDER), alias))
        sensors.sort(key=lambda p: p[0])  # stable: devices.yaml order inside a class
        scenes = [
            s.id for s in self.scenes if any(self.mapper.get(a.device) and self.mapper.room_of(a.device) == room for a in s.actions)
        ]
        return {
            "tiles": tiles[:MAX_TILES],
            "readings": [{"device": a, "attr": None} for _, a in sensors[:DEFAULT_READINGS]],
            "scenes": scenes[:DEFAULT_SCENES],
            "screensaver": ScreensaverBody().model_dump(),
            "customized": False,
        }

    def _layout(self, room: str, wallpaper_ids: set[str]) -> dict[str, Any]:
        raw = self._stored.get(room)
        if raw is None:
            lay = self._default(room)
        else:
            scene_ids = {s.id for s in self.scenes}
            ss = dict(raw["screensaver"])
            ss["wallpapers"] = [w for w in ss.get("wallpapers", []) if w in wallpaper_ids]
            lay = {
                "tiles": [a for a in raw["tiles"] if self.mapper.get(a) is not None],
                "readings": [r for r in raw["readings"] if self._reading_ok(r["device"], r.get("attr"))],
                "scenes": [s for s in raw["scenes"] if s in scene_ids],
                "screensaver": ss,
                "customized": True,
            }
        return {"room": room, **lay}

    def referencing_device(self, alias: str) -> list[str]:
        """Rooms whose saved layout shows the device (as tile or reading)."""
        return [
            room for room, lay in self._stored.items()
            if alias in lay.get("tiles", ()) or any(r.get("device") == alias for r in lay.get("readings", ()))
        ]

    async def get(self, room: str) -> dict[str, Any]:
        if room not in self._room_ids():
            raise NotFound(room)
        return self._layout(room, self._wp_ids)

    def _check(self, room: str, body: KioskBody, wallpaper_ids: set[str]) -> dict[str, Any]:
        errs: list[str] = []

        def dup(items: list[str], where: str) -> None:
            if len(set(items)) != len(items):
                errs.append(f"{where}: duplicates are not allowed")

        if len(body.tiles) > MAX_TILES:
            errs.append(f"tiles: at most {MAX_TILES}")
        dup(body.tiles, "tiles")
        for i, a in enumerate(body.tiles):
            if self.mapper.get(a) is None:
                errs.append(f"tiles[{i}]: unknown device '{a}'")
        if len(body.readings) > MAX_READINGS:
            errs.append(f"readings: at most {MAX_READINGS}")
        dup([f"{r.device}/{self._reading_key(r.device, r.attr) or r.attr}" for r in body.readings], "readings")
        for i, r in enumerate(body.readings):
            if self.mapper.get(r.device) is None:
                errs.append(f"readings[{i}]: unknown device '{r.device}'")
            elif not self._reading_ok(r.device, r.attr):
                errs.append(f"readings[{i}]: {r.device}{'.' + r.attr if r.attr else ''} is not a numeric (or binary_sensor) value")
        if len(body.scenes) > MAX_SCENES:
            errs.append(f"scenes: at most {MAX_SCENES}")
        dup(body.scenes, "scenes")
        scene_ids = {s.id for s in self.scenes}
        for i, s in enumerate(body.scenes):
            if s not in scene_ids:
                errs.append(f"scenes[{i}]: unknown scene '{s}'")
        ss = body.screensaver
        if ss.mode not in ("clock", "wallpaper"):
            errs.append("screensaver.mode: must be clock or wallpaper")
        if len(ss.wallpapers) > MAX_WALLPAPERS_PER_LAYOUT:
            errs.append(f"screensaver.wallpapers: at most {MAX_WALLPAPERS_PER_LAYOUT}")
        dup(ss.wallpapers, "screensaver.wallpapers")
        for i, w in enumerate(ss.wallpapers):
            if w not in wallpaper_ids:
                errs.append(f"screensaver.wallpapers[{i}]: unknown wallpaper '{w}'")
        if not 10 <= ss.interval_s <= 3600:
            errs.append("screensaver.interval_s: must be 10-3600")
        if not 30 <= ss.idle_s <= 3600:
            errs.append("screensaver.idle_s: must be 30-3600")
        if errs:
            raise InvalidInput("; ".join(errs))
        return {
            "tiles": body.tiles,
            "readings": [{"device": r.device, "attr": r.attr} for r in body.readings],
            "scenes": body.scenes,
            "screensaver": ss.model_dump(),
        }

    async def put(self, room: str, body: KioskBody, user: str) -> dict[str, Any]:
        if room not in self._room_ids():
            raise NotFound(room)
        async with self._lock:
            data = self._check(room, body, self._wp_ids)
            await self.db.save_kiosk_layout(room, data)
            self._stored[room] = data
            layout = self._layout(room, self._wp_ids)
            self._announce(room, layout)
        await self._log(user, "update", room)
        return layout

    async def reset(self, room: str, user: str) -> dict[str, Any]:
        if room not in self._room_ids():
            raise NotFound(room)
        async with self._lock:
            await self.db.delete_kiosk_layout(room)
            self._stored.pop(room, None)
            layout = self._layout(room, self._wp_ids)
            self._announce(room, layout)
        await self._log(user, "reset", room)
        return layout

    def _announce(self, room: str, layout: dict[str, Any]) -> None:
        self._last[room] = layout
        self.bus.publish("kiosk", {"room": room, "layout": layout})

    async def _rebroadcast(self) -> None:
        """A scene was added/removed: push every room whose (filtered or default) layout changed."""
        try:
            async with self._lock:
                for room in self._room_ids():
                    layout = self._layout(room, self._wp_ids)
                    if layout != self._last.get(room):
                        self._announce(room, layout)
        except Exception:  # noqa: BLE001
            log.exception("kiosk rebroadcast failed")

    async def _log(self, user: str, op: str, room: str | None, **params: Any) -> None:
        try:
            item = await log_activity_bounded(
                self.db, kind="kiosk_edit", source=f"user:{user}", action=op,
                params={"room": room, **params} if room else params or None,
                message=f"kiosk {op}" + (f" ({room})" if room else ""),
            )
            if item is not None:
                self.bus.publish("activity", {"item": item})
        except Exception:  # noqa: BLE001
            log.exception("could not write activity log")

    # ---- wallpapers --------------------------------------------------------------
    def _path(self, row: dict[str, Any]) -> Path:
        return self.wallpaper_dir / f"{row['id']}.{TYPES[row['content_type']]}"  # id is server-generated hex

    def _public(self, row: dict[str, Any]) -> dict[str, Any]:
        out = {k: row[k] for k in ("id", "name", "content_type", "size", "width", "height", "created_at")}
        return {**out, "url": self.url(row["id"])}

    async def list_wallpapers(self) -> list[dict[str, Any]]:
        return [self._public(r) for r in await self.db.list_wallpapers()]

    async def get_wallpaper(self, wid: str) -> dict[str, Any]:
        row = await self.db.get_wallpaper(wid)
        if row is None:
            raise NotFound(wid)
        return self._public(row)

    async def upload(self, chunks: Any, content_type: str, name: str | None, user: str) -> dict[str, Any]:
        """``chunks``: async iterator of the raw body, streamed into a temp file. Raises UploadError / Conflict."""
        ctype = (content_type or "").split(";")[0].strip().lower()
        if ctype not in TYPES:
            raise UploadError(415, "Content-Type must be image/jpeg, image/png or image/webp")
        if len(self._wp_ids) >= MAX_WALLPAPERS:
            raise Conflict(f"at most {MAX_WALLPAPERS} wallpapers")
        if self._uploads >= MAX_UPLOADS:
            raise UploadError(429, "too many uploads in progress")
        self._uploads += 1
        tmp = self.wallpaper_dir / f".{secrets.token_hex(8)}.part"
        try:
            head, size = await self._receive(chunks, tmp, ctype)
            dims = image_size(head, ctype)
            if dims is None:
                raise UploadError(415, "image dimensions could not be read from the header")
            if not (1 <= dims[0] <= MAX_DIMENSION and 1 <= dims[1] <= MAX_DIMENSION):
                raise UploadError(422, f"image must be at most {MAX_DIMENSION}x{MAX_DIMENSION} pixels (got {dims[0]}x{dims[1]})")
            wid = secrets.token_hex(8)
            label = (name or "").strip()
            label = label[:100] if label and label.isprintable() else wid
            row = {
                "id": wid, "name": label, "content_type": ctype, "size": size, "width": dims[0], "height": dims[1],
                "created_at": datetime.now(timezone.utc).isoformat(),
            }
            async with self._lock:
                if len(self._wp_ids) >= MAX_WALLPAPERS:  # re-checked: concurrent uploads
                    raise Conflict(f"at most {MAX_WALLPAPERS} wallpapers")
                path = self._path(row)
                await asyncio.to_thread(os.replace, tmp, path)
                try:
                    await self.db.add_wallpaper(row)
                except BaseException:
                    await asyncio.to_thread(path.unlink, True)
                    raise
                self._wp_ids.add(wid)
        finally:
            self._uploads -= 1
            await asyncio.shield(asyncio.to_thread(tmp.unlink, True))  # no-op after a successful rename
        await self._log(user, "wallpaper_add", None, wallpaper=wid)
        return self._public(row)

    async def _receive(self, chunks: Any, tmp: Path, ctype: str) -> tuple[bytes, int]:
        head = bytearray()
        size = 0
        f = await asyncio.to_thread(open, tmp, "wb")
        try:
            try:
                async with asyncio.timeout(UPLOAD_DEADLINE_S):
                    async for chunk in chunks:
                        size += len(chunk)
                        if size > self.max_bytes:
                            raise UploadError(413, f"wallpaper larger than {self.max_bytes} bytes")
                        if len(head) < HEAD_BYTES:
                            head += chunk[: HEAD_BYTES - len(head)]
                            if len(head) >= 12 and sniff(bytes(head)) != ctype:
                                raise UploadError(415, f"file content is not a valid {ctype}")
                        await asyncio.to_thread(f.write, chunk)
            except TimeoutError:
                raise UploadError(408, f"upload took longer than {UPLOAD_DEADLINE_S:g}s") from None
        finally:
            await asyncio.shield(asyncio.to_thread(f.close))
        if size == 0 or sniff(bytes(head)) != ctype:
            raise UploadError(415, f"file content is not a valid {ctype}")
        return bytes(head), size

    async def wallpaper_file(self, wid: str) -> tuple[dict[str, Any], Path]:
        row = await self.db.get_wallpaper(wid)
        if row is None:
            raise NotFound(wid)
        return row, self._path(row)

    async def delete_wallpaper(self, wid: str, user: str) -> None:
        async with self._lock:
            row = await self.db.get_wallpaper(wid)
            if row is None:
                raise NotFound(wid)
            updated: dict[str, dict[str, Any]] = {}
            for room, raw in self._stored.items():
                ws = raw["screensaver"].get("wallpapers", [])
                if wid in ws:
                    updated[room] = {**raw, "screensaver": {**raw["screensaver"], "wallpapers": [w for w in ws if w != wid]}}
            await self.db.delete_wallpaper_and_refs(wid, updated)  # one transaction
            try:
                await asyncio.to_thread(self._path(row).unlink, True)
            except OSError:
                log.exception("wallpaper %s: file removal failed; startup reconciliation removes it", wid)
            self._stored.update(updated)
            self._wp_ids.discard(wid)
            for room in updated:
                self._announce(room, self._layout(room, self._wp_ids))
        await self._log(user, "wallpaper_delete", None, wallpaper=wid)


class UploadError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
