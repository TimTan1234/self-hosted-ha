"""SQLite persistence for activity, automation state and device tokens."""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import aiosqlite

log = logging.getLogger(__name__)

SCHEMA = """
CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    kind TEXT NOT NULL DEFAULT 'action',
    source TEXT NOT NULL,
    alias TEXT,
    action TEXT,
    params TEXT,
    ok INTEGER NOT NULL DEFAULT 1,
    error TEXT,
    message TEXT,
    context_id TEXT,
    latency_ms REAL
);
CREATE INDEX IF NOT EXISTS idx_activity_ts ON activity(ts);
CREATE INDEX IF NOT EXISTS idx_activity_kind ON activity(kind, id DESC);
CREATE INDEX IF NOT EXISTS idx_device_actions ON activity(alias, id DESC) WHERE kind='action';
CREATE TABLE IF NOT EXISTS automation_state (
    name TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS device_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    token_hash BLOB NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS device_names (
    alias TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
);
CREATE TABLE IF NOT EXISTS scenes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT,
    actions TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    auto TEXT
);
CREATE TABLE IF NOT EXISTS countdowns (
    alias TEXT PRIMARY KEY,
    item TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS schedules (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    days TEXT NOT NULL,
    at TEXT NOT NULL,
    then_json TEXT NOT NULL,
    until_json TEXT,
    checkpoint TEXT,
    last_run TEXT,
    last_result TEXT,
    last_error TEXT
);
CREATE TABLE IF NOT EXISTS device_display (
    alias TEXT PRIMARY KEY,
    display_as TEXT NOT NULL,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS device_favorites (
    alias TEXT PRIMARY KEY,
    favorite INTEGER NOT NULL,
    position INTEGER,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS filter_reminders (
    alias TEXT PRIMARY KEY,
    entity TEXT NOT NULL,
    threshold INTEGER NOT NULL CHECK (threshold BETWEEN 0 AND 100)
);
CREATE TABLE IF NOT EXISTS kiosk_layouts (
    room TEXT PRIMARY KEY,
    layout TEXT NOT NULL,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS wallpapers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    width INTEGER,
    height INTEGER,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS device_rooms (
    alias TEXT PRIMARY KEY,
    room TEXT NOT NULL,
    updated_at TEXT
);
CREATE TABLE IF NOT EXISTS discovered_devices (
    alias TEXT PRIMARY KEY,
    entity TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    name TEXT,
    room TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS discovery_ignored (
    entity TEXT PRIMARY KEY,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS discovery_seen (
    entity TEXT PRIMARY KEY,
    first_seen TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS device_group_main (
    device_id TEXT PRIMARY KEY,
    entity TEXT NOT NULL
);
"""

KEEP_ROWS = 20000
ACTIVITY_PRUNE_EVERY = 1000
ACTIVITY_WRITE_TIMEOUT_S = 5.0  # a stuck DB write must never block an action or rule run


async def log_activity_bounded(db: Any, **fields: Any) -> dict[str, Any] | None:
    """``db.log_activity`` bounded by a timeout; returns None (and warns) when it takes too long."""
    try:
        return await asyncio.wait_for(db.log_activity(**fields), ACTIVITY_WRITE_TIMEOUT_S)
    except asyncio.TimeoutError:
        log.warning("activity log write timed out after %.0fs; skipped", ACTIVITY_WRITE_TIMEOUT_S)
        return None
TOKEN_FIELDS = "id, name, person, created_at, last_used_at, revoked"


def _token_metadata(row: aiosqlite.Row) -> dict[str, Any]:
    return {**dict(row), "revoked": bool(row["revoked"])}


class Database:
    def __init__(self, path: str | Path = "data/hub.db") -> None:
        self.path = str(path)
        self._conn: aiosqlite.Connection | None = None
        self._write_lock = asyncio.Lock()
        self._last_token_touch: dict[int, float] = {}
        self._activity_writes = 0

    @asynccontextmanager
    async def transaction(self) -> AsyncIterator[aiosqlite.Connection]:
        """Serialize all SQLite writes across core and assistant stores on the shared connection."""
        async with self._write_lock:
            c = self._c()
            await c.execute("BEGIN IMMEDIATE")
            try:
                yield c
                await c.commit()
            except BaseException:
                if c.in_transaction:
                    await asyncio.shield(c.rollback())
                raise

    async def prune_activity(self, keep_rows: int = KEEP_ROWS) -> None:
        async with self.transaction() as c:
            await c.execute(
                "DELETE FROM activity WHERE id <= (SELECT COALESCE(MAX(id), 0) FROM activity) - ?", (keep_rows,)
            )

    async def connect(self, *, prune_activity: bool = True) -> None:
        if self._conn is not None:
            return
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        conn = await aiosqlite.connect(self.path)
        conn.row_factory = aiosqlite.Row
        if self.path != ":memory:":
            await conn.execute("PRAGMA journal_mode=WAL")
        try:
            await conn.executescript(SCHEMA)
            await self._migrate(conn)
            if prune_activity:
                await conn.execute(
                    "DELETE FROM activity WHERE id <= (SELECT COALESCE(MAX(id), 0) FROM activity) - ?", (KEEP_ROWS,)
                )
            await conn.commit()
        except BaseException:
            await conn.close()
            raise
        self._conn = conn

    @staticmethod
    async def _migrate(conn: aiosqlite.Connection) -> None:
        """Add columns of newer versions. One write transaction, so a backend and the CLI starting together cannot both
        see the column missing; a lost race ("duplicate column name") is harmless."""
        await conn.execute("BEGIN IMMEDIATE")
        try:
            for table, column, ddl in (
                ("scenes", "auto", "TEXT"),
                ("schedules", "checkpoint", "TEXT"),
                ("device_tokens", "person", "TEXT"),
                ("device_favorites", "position", "INTEGER"),
            ):
                cols = {row[1] for row in await conn.execute_fetchall(f"PRAGMA table_info({table})")}
                if column not in cols:  # DB created before scene auto-run / person-bound tokens (existing rows: NULL)
                    try:
                        await conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
                    except sqlite3.OperationalError as exc:
                        if "duplicate column name" not in str(exc):
                            raise
            await conn.commit()
        except BaseException:
            await conn.rollback()
            raise

    async def close(self) -> None:
        if self._conn is not None:
            await self._conn.close()
            self._conn = None

    def _c(self) -> aiosqlite.Connection:
        if self._conn is None:
            raise RuntimeError("database not connected")
        return self._conn

    async def create_device_token(self, name: str, token_hash: bytes, person: str | None = None) -> dict[str, Any]:
        async with self.transaction() as c:
            rows = await c.execute_fetchall(
                "INSERT INTO device_tokens (name, person, token_hash, created_at) VALUES (?, ?, ?, ?)"
                f" RETURNING {TOKEN_FIELDS}",
                (name, person, token_hash, datetime.now(timezone.utc).isoformat()),
            )
        return _token_metadata(rows[0])

    async def list_device_tokens(self) -> list[dict[str, Any]]:
        async with self._c().execute(f"SELECT {TOKEN_FIELDS} FROM device_tokens ORDER BY id") as cur:
            return [_token_metadata(row) for row in await cur.fetchall()]

    async def active_device_token_hashes(self) -> list[tuple[int, bytes]]:
        async with self._c().execute("SELECT id, token_hash FROM device_tokens WHERE revoked = 0") as cur:
            return [(row["id"], row["token_hash"]) for row in await cur.fetchall()]

    async def device_token_active(self, token_id: int) -> bool:
        async with self._c().execute("SELECT 1 FROM device_tokens WHERE id = ? AND revoked = 0", (token_id,)) as cur:
            return await cur.fetchone() is not None

    async def lookup_and_touch_device_token(
        self, token_hash: bytes, *, touch_interval_s: float = 60.0
    ) -> tuple[int, str, str | None] | None:
        """Look up an active token by hash and write ``last_used_at`` immediately on first use or every 60s."""
        import hmac

        async with self._c().execute(
            "SELECT id, name, person, token_hash FROM device_tokens WHERE token_hash = ? AND revoked = 0",
            (token_hash,),
        ) as cur:
            row = await cur.fetchone()
        if row is None or not hmac.compare_digest(row["token_hash"], token_hash):
            return None
        token_id = int(row["id"])
        now = time.monotonic()
        last_touch = self._last_token_touch.get(token_id)
        if last_touch is None or now - last_touch >= touch_interval_s:
            used = await self.use_device_token(token_id)
            if used is None:
                self._last_token_touch.pop(token_id, None)
                return None
            self._last_token_touch[token_id] = now
            return token_id, used[0], used[1]
        return token_id, row["name"], row["person"]

    async def use_device_token(self, token_id: int) -> tuple[str, str | None] | None:
        """Mark a token used; returns ``(name, person)`` or None when revoked / unknown."""
        async with self.transaction() as c:
            rows = await c.execute_fetchall(
                "UPDATE device_tokens SET last_used_at = ? WHERE id = ? AND revoked = 0 RETURNING name, person",
                (datetime.now(timezone.utc).isoformat(), token_id),
            )
        return (rows[0]["name"], rows[0]["person"]) if rows else None

    async def set_device_token_person(self, token_id: int, person: str | None) -> dict[str, Any] | None:
        async with self.transaction() as c:
            rows = await c.execute_fetchall(
                f"UPDATE device_tokens SET person = ? WHERE id = ? RETURNING {TOKEN_FIELDS}", (person, token_id)
            )
        return _token_metadata(rows[0]) if rows else None

    async def revoke_device_token(self, token_id: int) -> bool:
        async with self.transaction() as c:
            async with c.execute(
                "UPDATE device_tokens SET revoked = 1 WHERE id = ?", (token_id,)
            ) as cur:
                found = cur.rowcount > 0
        self._last_token_touch.pop(token_id, None)
        return found

    async def rule_durations(self) -> list[dict[str, Any]]:
        async with self._c().execute(
            "SELECT substr(source, 6) AS rule, COUNT(*) AS count,"
            " ROUND(AVG(latency_ms), 1) AS average_ms, MAX(latency_ms) AS max_ms"
            " FROM activity WHERE kind = 'automation' AND latency_ms IS NOT NULL"
            " GROUP BY source ORDER BY source"
        ) as cur:
            return [dict(row) for row in await cur.fetchall()]

    async def log_activity(
        self,
        *,
        source: str,
        kind: str = "action",
        alias: str | None = None,
        action: str | None = None,
        params: dict[str, Any] | None = None,
        ok: bool = True,
        error: str | None = None,
        message: str | None = None,
        context_id: str | None = None,
        latency_ms: float | None = None,
    ) -> dict[str, Any]:
        ts = time.time()
        async with self.transaction() as c:
            cur = await c.execute(
                "INSERT INTO activity (ts, kind, source, alias, action, params, ok, error, message, context_id, latency_ms)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (
                    ts,
                    kind,
                    source,
                    alias,
                    action,
                    json.dumps(params, ensure_ascii=False) if params else None,
                    1 if ok else 0,
                    error,
                    message,
                    context_id,
                    latency_ms,
                ),
            )
            self._activity_writes += 1
            if self._activity_writes >= ACTIVITY_PRUNE_EVERY:
                self._activity_writes = 0
                await c.execute(
                    "DELETE FROM activity WHERE id <= (SELECT COALESCE(MAX(id), 0) FROM activity) - ?", (KEEP_ROWS,)
                )
        return {
            "id": cur.lastrowid,
            "ts": datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(),
            "kind": kind,
            "source": source,
            "alias": alias,
            "action": action,
            "params": params or {},
            "ok": ok,
            "error": error,
            "message": message,
            "context_id": context_id,
            "latency_ms": latency_ms,
        }

    async def load_automation_states(self) -> dict[str, bool]:
        async with self._c().execute("SELECT name, enabled FROM automation_state") as cur:
            return {r["name"]: bool(r["enabled"]) for r in await cur.fetchall()}

    async def set_automation_enabled(self, name: str, enabled: bool) -> None:
        async with self.transaction() as c:
            await c.execute(
                "INSERT INTO automation_state (name, enabled) VALUES (?, ?)"
                " ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled",
                (name, 1 if enabled else 0),
            )

    async def load_device_names(self) -> dict[str, str]:
        async with self._c().execute("SELECT alias, name FROM device_names") as cur:
            return {r["alias"]: r["name"] for r in await cur.fetchall()}

    async def set_device_name(self, alias: str, name: str | None) -> None:
        async with self.transaction() as c:
            if name is None:
                await c.execute("DELETE FROM device_names WHERE alias = ?", (alias,))
            else:
                await c.execute(
                    "INSERT INTO device_names (alias, name, updated_at) VALUES (?, ?, ?)"
                    " ON CONFLICT(alias) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
                    (alias, name, datetime.now(timezone.utc).isoformat()),
                )

    # ---- meta / scenes / schedules --------------------------------------------------
    async def get_meta(self, key: str) -> str | None:
        async with self._c().execute("SELECT value FROM meta WHERE key = ?", (key,)) as cur:
            row = await cur.fetchone()
        return row["value"] if row else None

    async def set_meta(self, key: str, value: str) -> None:
        async with self.transaction() as c:
            await c.execute(
                "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )

    async def load_scenes(self) -> list[dict[str, Any]]:
        async with self._c().execute("SELECT * FROM scenes ORDER BY position, rowid") as cur:
            return [
                {"id": r["id"], "name": r["name"], "icon": r["icon"], "actions": json.loads(r["actions"]), "order": r["position"],
                 "auto": json.loads(r["auto"]) if r["auto"] else None}
                for r in await cur.fetchall()
            ]

    async def save_scene(self, scene: dict[str, Any]) -> None:
        async with self.transaction() as c:
            await self._upsert_scene(c, scene)

    async def _upsert_scene(self, c: aiosqlite.Connection, scene: dict[str, Any]) -> None:
        await c.execute(
            "INSERT INTO scenes (id, name, icon, actions, position, auto) VALUES (?,?,?,?,?,?)"
            " ON CONFLICT(id) DO UPDATE SET name = excluded.name, icon = excluded.icon,"
            " actions = excluded.actions, position = excluded.position, auto = excluded.auto",
            (
                scene["id"], scene["name"], scene["icon"], json.dumps(scene["actions"], ensure_ascii=False),
                scene["order"], json.dumps(scene["auto"], ensure_ascii=False) if scene.get("auto") else None,
            ),
        )

    async def save_scenes(self, scenes: list[dict[str, Any]], *, replace: bool = False) -> None:
        """Upsert several scenes in one transaction; ``replace`` drops all others first."""
        async with self.transaction() as c:
            if replace:
                await c.execute("DELETE FROM scenes")
            for scene in scenes:
                await self._upsert_scene(c, scene)

    async def delete_scene(self, scene_id: str) -> None:
        async with self.transaction() as c:
            await c.execute("DELETE FROM scenes WHERE id = ?", (scene_id,))

    async def set_scene_positions(self, ids: list[str]) -> None:
        async with self.transaction() as c:
            for pos, scene_id in enumerate(ids):
                await c.execute("UPDATE scenes SET position = ? WHERE id = ?", (pos, scene_id))

    async def load_countdowns(self) -> dict[str, dict[str, Any]]:
        async with self._c().execute("SELECT alias, item FROM countdowns") as cur:
            return {row["alias"]: json.loads(row["item"]) for row in await cur.fetchall()}

    async def store_countdown(self, alias: str, item: dict[str, Any] | None) -> None:
        async with self.transaction() as c:
            if item is None:
                await c.execute("DELETE FROM countdowns WHERE alias=?", (alias,))
            else:
                await c.execute(
                    "INSERT INTO countdowns(alias, item) VALUES(?, ?) ON CONFLICT(alias) DO UPDATE SET item=excluded.item",
                    (alias, json.dumps(item, ensure_ascii=False)),
                )

    async def load_schedules(self) -> list[dict[str, Any]]:
        async with self._c().execute("SELECT * FROM schedules ORDER BY rowid") as cur:
            return [
                {
                    "id": r["id"],
                    "name": r["name"],
                    "enabled": bool(r["enabled"]),
                    "days": json.loads(r["days"]),
                    "at": r["at"],
                    "then": json.loads(r["then_json"]),
                    "until": json.loads(r["until_json"]) if r["until_json"] else None,
                    "_checkpoint": json.loads(r["checkpoint"]) if r["checkpoint"] else {},
                    "last_run": r["last_run"],
                    "last_result": r["last_result"],
                    "last_error": r["last_error"],
                }
                for r in await cur.fetchall()
            ]

    async def save_schedule(self, sch: dict[str, Any]) -> None:
        async with self.transaction() as c:
            await c.execute(
                "INSERT INTO schedules (id, name, enabled, days, at, then_json, until_json, last_run, last_result, last_error, checkpoint)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name = excluded.name,"
                " enabled = excluded.enabled, days = excluded.days, at = excluded.at, then_json = excluded.then_json,"
                " until_json = excluded.until_json, last_run = excluded.last_run, last_result = excluded.last_result,"
                " last_error = excluded.last_error, checkpoint = excluded.checkpoint",
                (
                    sch["id"], sch["name"], 1 if sch["enabled"] else 0, json.dumps(sch["days"]), sch["at"],
                    json.dumps(sch["then"], ensure_ascii=False),
                    json.dumps(sch["until"], ensure_ascii=False) if sch["until"] else None,
                    sch["last_run"], sch["last_result"], sch["last_error"], json.dumps(sch.get("_checkpoint", {})),
                ),
            )

    async def record_schedule_state(self, sch: dict[str, Any]) -> None:
        async with self.transaction() as c:
            await c.execute(
                "UPDATE schedules SET last_run = ?, last_result = ?, last_error = ?, checkpoint = ? WHERE id = ?",
                (sch["last_run"], sch["last_result"], sch["last_error"], json.dumps(sch["_checkpoint"]), sch["id"]),
            )

    async def delete_schedule(self, schedule_id: str) -> None:
        async with self.transaction() as c:
            await c.execute("DELETE FROM schedules WHERE id = ?", (schedule_id,))

    async def load_device_display(self) -> dict[str, str]:
        async with self._c().execute("SELECT alias, display_as FROM device_display") as cur:
            return {r["alias"]: r["display_as"] for r in await cur.fetchall()}

    async def set_device_display(self, alias: str, display_as: str | None) -> None:
        async with self.transaction() as c:
            if display_as is None:
                await c.execute("DELETE FROM device_display WHERE alias = ?", (alias,))
            else:
                await c.execute(
                    "INSERT INTO device_display (alias, display_as, updated_at) VALUES (?, ?, ?)"
                    " ON CONFLICT(alias) DO UPDATE SET display_as = excluded.display_as, updated_at = excluded.updated_at",
                    (alias, display_as, datetime.now(timezone.utc).isoformat()),
                )

    async def load_filter_reminders(self) -> dict[str, tuple[str, int]]:
        async with self._c().execute("SELECT alias, entity, threshold FROM filter_reminders") as cur:
            return {r["alias"]: (r["entity"], r["threshold"]) for r in await cur.fetchall()}

    async def set_filter_reminder(self, alias: str, entity: str, threshold: int | None) -> None:
        async with self.transaction() as c:
            if threshold is None:
                await c.execute("DELETE FROM filter_reminders WHERE alias = ?", (alias,))
            else:
                await c.execute(
                    "INSERT INTO filter_reminders (alias, entity, threshold) VALUES (?, ?, ?)"
                    " ON CONFLICT(alias) DO UPDATE SET entity = excluded.entity, threshold = excluded.threshold",
                    (alias, entity, threshold),
                )

    async def load_device_favorites(self) -> dict[str, bool]:
        async with self._c().execute("SELECT alias, favorite FROM device_favorites") as cur:
            return {r["alias"]: bool(r["favorite"]) for r in await cur.fetchall()}

    async def load_device_favorite_order(self) -> dict[str, int]:
        async with self._c().execute(
            "SELECT alias, position FROM device_favorites WHERE position IS NOT NULL"
        ) as cur:
            return {r["alias"]: int(r["position"]) for r in await cur.fetchall()}

    async def set_device_favorite(self, alias: str, favorite: bool | None) -> None:
        async with self.transaction() as c:
            if favorite is None:
                await c.execute("DELETE FROM device_favorites WHERE alias = ?", (alias,))
            else:
                await c.execute(
                    "INSERT INTO device_favorites (alias, favorite, position, updated_at) VALUES (?, ?, NULL, ?)"
                    " ON CONFLICT(alias) DO UPDATE SET favorite = excluded.favorite,"
                    " position = CASE WHEN excluded.favorite = 0 THEN NULL ELSE device_favorites.position END,"
                    " updated_at = excluded.updated_at",
                    (alias, 1 if favorite else 0, datetime.now(timezone.utc).isoformat()),
                )

    async def set_device_favorite_order(self, aliases: list[str], removed: list[str] | None = None) -> None:
        # One SQLite statement inside the write lock: consistent ordering even under concurrency.
        async with self.transaction() as c:
            await c.execute(
                """
                WITH edits(alias, favorite, position) AS (
                    SELECT value, 1, key FROM json_each(?)
                    UNION ALL SELECT value, 0, NULL FROM json_each(?)
                )
                INSERT INTO device_favorites (alias, favorite, position, updated_at)
                SELECT alias, favorite, position, ? FROM edits
                UNION ALL
                SELECT alias, favorite, NULL, updated_at FROM device_favorites
                WHERE position IS NOT NULL AND alias NOT IN (SELECT alias FROM edits)
                ON CONFLICT(alias) DO UPDATE SET favorite = excluded.favorite,
                    position = excluded.position, updated_at = excluded.updated_at
                """,
                (json.dumps(aliases), json.dumps(removed or []), datetime.now(timezone.utc).isoformat()),
            )

    async def load_kiosk_layouts(self) -> dict[str, dict[str, Any]]:
        async with self._c().execute("SELECT room, layout FROM kiosk_layouts") as cur:
            return {r["room"]: json.loads(r["layout"]) for r in await cur.fetchall()}

    async def save_kiosk_layout(self, room: str, layout: dict[str, Any]) -> None:
        async with self.transaction() as c:
            await c.execute(
                "INSERT INTO kiosk_layouts (room, layout, updated_at) VALUES (?,?,?)"
                " ON CONFLICT(room) DO UPDATE SET layout = excluded.layout, updated_at = excluded.updated_at",
                (room, json.dumps(layout, ensure_ascii=False), datetime.now(timezone.utc).isoformat()),
            )

    async def delete_kiosk_layout(self, room: str) -> None:
        async with self.transaction() as c:
            await c.execute("DELETE FROM kiosk_layouts WHERE room = ?", (room,))

    async def list_wallpapers(self) -> list[dict[str, Any]]:
        async with self._c().execute("SELECT * FROM wallpapers ORDER BY created_at, rowid") as cur:
            return [dict(r) for r in await cur.fetchall()]

    async def get_wallpaper(self, wid: str) -> dict[str, Any] | None:
        async with self._c().execute("SELECT * FROM wallpapers WHERE id = ?", (wid,)) as cur:
            row = await cur.fetchone()
        return dict(row) if row else None

    async def add_wallpaper(self, row: dict[str, Any]) -> None:
        async with self.transaction() as c:
            await c.execute(
                "INSERT INTO wallpapers (id, name, content_type, size, width, height, created_at) VALUES (?,?,?,?,?,?,?)",
                (row["id"], row["name"], row["content_type"], row["size"], row["width"], row["height"], row["created_at"]),
            )

    async def delete_wallpaper(self, wid: str) -> None:
        async with self.transaction() as c:
            await c.execute("DELETE FROM wallpapers WHERE id = ?", (wid,))

    async def delete_wallpaper_and_refs(self, wid: str, layouts: dict[str, dict[str, Any]]) -> None:
        """Delete the row and rewrite the given kiosk layouts in one transaction."""
        async with self.transaction() as c:
            for room, layout in layouts.items():
                await c.execute(
                    "UPDATE kiosk_layouts SET layout = ?, updated_at = ? WHERE room = ?",
                    (json.dumps(layout, ensure_ascii=False), datetime.now(timezone.utc).isoformat(), room),
                )
            await c.execute("DELETE FROM wallpapers WHERE id = ?", (wid,))

    async def load_device_rooms(self) -> dict[str, str]:
        async with self._c().execute("SELECT alias, room FROM device_rooms") as cur:
            return {r["alias"]: r["room"] for r in await cur.fetchall()}

    async def set_device_room(self, alias: str, room: str | None) -> None:
        async with self.transaction() as c:
            if room is None:
                await c.execute("DELETE FROM device_rooms WHERE alias = ?", (alias,))
            else:
                await c.execute(
                    "INSERT INTO device_rooms (alias, room, updated_at) VALUES (?, ?, ?)"
                    " ON CONFLICT(alias) DO UPDATE SET room = excluded.room, updated_at = excluded.updated_at",
                    (alias, room, datetime.now(timezone.utc).isoformat()),
                )

    async def load_discovered_devices(self) -> list[dict[str, Any]]:
        async with self._c().execute(
            "SELECT alias, entity, type, name, room FROM discovered_devices ORDER BY created_at, rowid"
        ) as cur:
            return [dict(r) for r in await cur.fetchall()]

    async def add_discovered_device(self, alias: str, entity: str, type_: str, name: str | None, room: str | None) -> None:
        """Insert a row; a stale row holding the same alias or entity (one that was skipped at startup) is replaced."""
        async with self.transaction() as c:
            await c.execute("DELETE FROM discovered_devices WHERE alias = ? OR entity = ?", (alias, entity))
            await c.execute(
                "INSERT INTO discovered_devices (alias, entity, type, name, room, created_at) VALUES (?,?,?,?,?,?)",
                (alias, entity, type_, name, room, datetime.now(timezone.utc).isoformat()),
            )

    async def delete_discovered_device(self, alias: str) -> None:
        """Delete the row and the device's name/display/room overrides in one transaction."""
        async with self.transaction() as c:
            for table in ("discovered_devices", "device_names", "device_display", "device_rooms",
                          "device_favorites", "filter_reminders"):
                await c.execute(f"DELETE FROM {table} WHERE alias = ?", (alias,))

    async def load_discovery_ignored(self) -> list[str]:
        async with self._c().execute("SELECT entity FROM discovery_ignored ORDER BY entity") as cur:
            return [r["entity"] for r in await cur.fetchall()]

    async def set_discovery_ignored(self, entity: str, ignored: bool) -> None:
        async with self.transaction() as c:
            if ignored:
                await c.execute(
                    "INSERT OR IGNORE INTO discovery_ignored (entity, created_at) VALUES (?, ?)",
                    (entity, datetime.now(timezone.utc).isoformat()),
                )
            else:
                await c.execute("DELETE FROM discovery_ignored WHERE entity = ?", (entity,))

    async def load_group_main(self) -> dict[str, str]:
        async with self._c().execute("SELECT device_id, entity FROM device_group_main") as cur:
            return {r["device_id"]: r["entity"] for r in await cur.fetchall()}

    async def set_group_main(self, device_id: str, entity: str) -> None:
        async with self.transaction() as c:
            await c.execute("INSERT OR REPLACE INTO device_group_main (device_id, entity) VALUES (?, ?)", (device_id, entity))

    async def delete_group_main(self, entity: str) -> None:
        async with self.transaction() as c:
            await c.execute("DELETE FROM device_group_main WHERE entity = ?", (entity,))

    async def load_discovery_seen(self) -> dict[str, str]:
        async with self._c().execute("SELECT entity, first_seen FROM discovery_seen") as cur:
            return {r["entity"]: r["first_seen"] for r in await cur.fetchall()}

    async def add_discovery_seen(self, seen: dict[str, str]) -> None:
        async with self.transaction() as c:
            await c.executemany(
                "INSERT OR IGNORE INTO discovery_seen (entity, first_seen) VALUES (?, ?)", list(seen.items())
            )

    async def latest_scene_runs(self) -> list[dict[str, Any]]:
        """Latest execution per scene, independent of the size of the UI's activity feed."""
        query = """
            SELECT id, ts, action, ok, params FROM activity
            WHERE id IN (
                SELECT MAX(id) FROM activity WHERE kind IN ('scene', 'scene_auto') GROUP BY action
            ) AND params IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM activity AS edit WHERE edit.kind='scene_edit' AND edit.action IN ('create','delete')
                AND edit.id > activity.id AND json_extract(edit.params, '$.scene') = activity.action
            )
        """
        async with self._c().execute(query) as cur:
            return [{**dict(row), "ok": bool(row["ok"]), "params": json.loads(row["params"]),
                     "ts": datetime.fromtimestamp(row["ts"], tz=timezone.utc).isoformat()}
                    for row in await cur.fetchall()]

    async def recent_activity(self, limit: int = 50, *, device: str | None = None) -> list[dict[str, Any]]:
        limit = max(1, min(int(limit), 1000))
        query = "SELECT * FROM activity"
        args: tuple[Any, ...] = (limit,)
        if device is not None:
            query += " WHERE kind='action' AND alias=?"
            args = (device, limit)
        async with self._c().execute(query + " ORDER BY id DESC LIMIT ?", args) as cur:
            rows = await cur.fetchall()
        return [
            {
                "id": r["id"],
                "ts": datetime.fromtimestamp(r["ts"], tz=timezone.utc).isoformat(),
                "kind": r["kind"],
                "source": r["source"],
                "alias": r["alias"],
                "action": r["action"],
                "params": json.loads(r["params"]) if r["params"] else {},
                "ok": bool(r["ok"]),
                "error": r["error"],
                "message": r["message"],
                "context_id": r["context_id"],
                "latency_ms": r["latency_ms"],
            }
            for r in rows
        ]
