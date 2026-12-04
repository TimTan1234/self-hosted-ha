"""SQLite persistence of the assistant (own tables, created on start; same connection as the hub DB)."""

from __future__ import annotations

import asyncio
import json
import sqlite3
import time
import uuid
from typing import Any

from app.core.db import Database

SCHEMA = """
CREATE TABLE IF NOT EXISTS assistant_conversations (
    id TEXT PRIMARY KEY, user TEXT NOT NULL, turns TEXT NOT NULL, created_at REAL NOT NULL, updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_pending (
    id TEXT PRIMARY KEY, user TEXT NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL, payload TEXT NOT NULL,
    created_at REAL NOT NULL, expires_at REAL NOT NULL, status TEXT NOT NULL, conversation_id TEXT, origin TEXT
);
CREATE TABLE IF NOT EXISTS assistant_stats (day TEXT PRIMARY KEY, stats TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS assistant_suggestions (
    id TEXT PRIMARY KEY, created_at REAL NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, reason TEXT NOT NULL,
    payload TEXT NOT NULL, status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_usage (day TEXT PRIMARY KEY, count INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS assistant_live_usage (day TEXT PRIMARY KEY, seconds INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS assistant_live_reservations (
    session_id TEXT PRIMARY KEY, day TEXT NOT NULL, seconds INTEGER NOT NULL, created_at REAL NOT NULL
);
"""

CONVERSATION_TTL_S = 7 * 86400
MAX_TURNS = 20
STATS_KEEP_DAYS = 90
SUGGESTION_KEEP_S = 30 * 86400
MAX_TURN_BYTES = 4096


def cut_bytes(text: str, limit: int = MAX_TURN_BYTES) -> str:
    b = text.encode()
    return text if len(b) <= limit else b[:limit].decode(errors="ignore")


class AssistantStore:
    def __init__(self, db: Database) -> None:
        self.db = db
        self._wl = asyncio.Lock()  # writes of one transaction never interleave with other assistant writes

    async def _run(self, sql: str, args: tuple[Any, ...] = ()) -> int:
        """Execute + commit; returns the number of changed rows (the claim primitive of the atomic updates below)."""
        async with self._wl:
            c = self.db._c()
            cur = await c.execute(sql, args)
            await c.commit()
            return cur.rowcount

    async def _all(self, sql: str, args: tuple[Any, ...] = ()) -> list[Any]:
        async with self.db._c().execute(sql, args) as cur:
            return list(await cur.fetchall())

    async def init(self) -> None:
        async with self._wl:
            c = self.db._c()
            await c.executescript(SCHEMA)
            cols = {r[1] for r in await c.execute_fetchall("PRAGMA table_info(assistant_pending)")}
            if "origin" not in cols:  # DB created before person-bound tokens; legacy rows fall back to ``ai:<user>``
                try:
                    await c.execute("ALTER TABLE assistant_pending ADD COLUMN origin TEXT")
                except sqlite3.OperationalError as exc:
                    if "duplicate column name" not in str(exc):
                        raise
            await c.commit()
        # a restart never replays what was mid-flight: its outcome is unknown
        await self._run("UPDATE assistant_pending SET status = 'interrupted' WHERE status = 'executing'")
        await self._run("UPDATE assistant_suggestions SET status = 'dismissed' WHERE status = 'accepting'")
        await self.prune()

    async def prune(self) -> None:
        await self._run("DELETE FROM assistant_conversations WHERE updated_at < ?", (time.time() - CONVERSATION_TTL_S,))
        await self._run("DELETE FROM assistant_pending WHERE status != 'pending' AND created_at < ?", (time.time() - 86400,))
        await self._run("DELETE FROM assistant_stats WHERE day < date('now', ?)", (f"-{STATS_KEEP_DAYS} days",))
        await self._run("DELETE FROM assistant_usage WHERE day < date('now', '-30 days')")
        await self._run("DELETE FROM assistant_live_usage WHERE day < date('now', '-30 days')")
        await self._run("DELETE FROM assistant_live_reservations WHERE created_at < ?", (time.time() - 30 * 86400,))
        await self._run("DELETE FROM assistant_suggestions WHERE status IN ('accepted','dismissed') AND created_at < ?",
                        (time.time() - SUGGESTION_KEEP_S,))

    # ---- conversations -------------------------------------------------------------
    async def get_conversation(self, cid: str) -> dict[str, Any] | None:
        rows = await self._all("SELECT * FROM assistant_conversations WHERE id = ?", (cid,))
        if not rows or rows[0]["updated_at"] < time.time() - CONVERSATION_TTL_S:
            return None
        r = rows[0]
        return {"id": r["id"], "user": r["user"], "turns": json.loads(r["turns"]),
                "created_at": r["created_at"], "updated_at": r["updated_at"]}

    async def save_conversation(self, cid: str, user: str, turns: list[dict[str, Any]]) -> None:
        now = time.time()
        await self._run(
            "INSERT INTO assistant_conversations (id, user, turns, created_at, updated_at) VALUES (?,?,?,?,?)"
            " ON CONFLICT(id) DO UPDATE SET turns = excluded.turns, updated_at = excluded.updated_at",
            (cid, user, json.dumps([{**t, "text": cut_bytes(str(t.get("text", "")))} for t in turns[-MAX_TURNS:]], ensure_ascii=False), now, now),
        )

    async def delete_conversation(self, cid: str) -> bool:
        found = bool(await self._all("SELECT 1 FROM assistant_conversations WHERE id = ?", (cid,)))
        await self._run("DELETE FROM assistant_conversations WHERE id = ?", (cid,))
        return found

    # ---- pending -------------------------------------------------------------------
    async def save_pending(self, p: dict[str, Any]) -> None:
        await self._run(
            "INSERT INTO assistant_pending (id, user, kind, summary, payload, created_at, expires_at, status, conversation_id, origin)"
            " VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status = excluded.status",
            (p["id"], p["user"], p["kind"], p["summary"], json.dumps(p["payload"], ensure_ascii=False),
             p["created_at"], p["expires_at"], p["status"], p.get("conversation_id"), p.get("origin")),
        )

    async def transition_pending(self, pid: str, to: str, *, expired: bool | None = None) -> bool:
        """Atomic ``pending -> to``. ``expired`` True/False additionally requires the TTL to be over / not over."""
        sql, args = "UPDATE assistant_pending SET status = ? WHERE id = ? AND status = 'pending'", [to, pid]
        if expired is not None:
            sql += " AND expires_at <= ?" if expired else " AND expires_at > ?"
            args.append(time.time())
        return await self._run(sql, tuple(args)) == 1

    async def load_pending(self) -> list[dict[str, Any]]:
        rows = await self._all("SELECT * FROM assistant_pending WHERE status = 'pending'")
        return [{**dict(r), "payload": json.loads(r["payload"])} for r in rows]

    # ---- stats / usage -------------------------------------------------------------
    async def save_stats(self, day: str, stats: dict[str, Any]) -> None:
        await self._run(
            "INSERT INTO assistant_stats (day, stats) VALUES (?,?) ON CONFLICT(day) DO UPDATE SET stats = excluded.stats",
            (day, json.dumps(stats, ensure_ascii=False)),
        )

    async def get_stats(self, day: str) -> dict[str, Any] | None:
        rows = await self._all("SELECT stats FROM assistant_stats WHERE day = ?", (day,))
        return json.loads(rows[0]["stats"]) if rows else None

    async def get_usage(self, day: str) -> int:
        rows = await self._all("SELECT count FROM assistant_usage WHERE day = ?", (day,))
        return int(rows[0]["count"]) if rows else 0

    async def reserve_usage(self, day: str, limit: int) -> bool:
        """Atomically take one request unit of ``day``; False when the limit is reached."""
        await self._run("INSERT INTO assistant_usage (day, count) VALUES (?, 0) ON CONFLICT(day) DO NOTHING", (day,))
        return await self._run("UPDATE assistant_usage SET count = count + 1 WHERE day = ? AND count < ?", (day, limit)) == 1

    async def reserve_live_seconds(self, day: str, limit: int, want: int, minimum: int, session_id: str | None = None) -> int:
        """Atomically take up to ``want`` live seconds of ``day`` for ``session_id`` (one transaction under the store lock);
        returns the granted amount, 0 when fewer than ``minimum`` seconds are left in the day. The grant is recorded by
        session id so ``settle_live_seconds`` can refund it even if the caller never saw the result."""
        sid = session_id or uuid.uuid4().hex
        async with self._wl:
            c = self.db._c()
            try:
                await c.execute("INSERT INTO assistant_live_usage (day, seconds) VALUES (?, 0) ON CONFLICT(day) DO NOTHING", (day,))
                async with c.execute("SELECT seconds FROM assistant_live_usage WHERE day = ?", (day,)) as cur:
                    used = int((await cur.fetchone())["seconds"])
                left = limit - used
                granted = min(want, left)
                if left < minimum or granted <= 0:
                    await c.commit()
                    return 0
                await c.execute("UPDATE assistant_live_usage SET seconds = seconds + ? WHERE day = ?", (granted, day))
                await c.execute("INSERT INTO assistant_live_reservations (session_id, day, seconds, created_at) VALUES (?,?,?,?)",
                                (sid, day, granted, time.time()))
                await c.commit()
                return granted
            except BaseException:
                await asyncio.shield(c.rollback())
                raise

    async def settle_live_seconds(self, session_id: str, used: int) -> None:
        """Refund the unused part of a session's reservation and forget it. Idempotent; unknown ids are a no-op."""
        async with self._wl:
            c = self.db._c()
            try:
                async with c.execute("SELECT day, seconds FROM assistant_live_reservations WHERE session_id = ?", (session_id,)) as cur:
                    row = await cur.fetchone()
                if row is None:
                    return
                refund = max(0, int(row["seconds"]) - max(0, used))
                await c.execute("DELETE FROM assistant_live_reservations WHERE session_id = ?", (session_id,))
                if refund:
                    await c.execute("UPDATE assistant_live_usage SET seconds = MAX(0, seconds - ?) WHERE day = ?", (refund, row["day"]))
                await c.commit()
            except BaseException:
                await asyncio.shield(c.rollback())
                raise

    async def refund_live_seconds(self, day: str, seconds: int) -> None:
        if seconds > 0:
            await self._run("UPDATE assistant_live_usage SET seconds = MAX(0, seconds - ?) WHERE day = ?", (seconds, day))

    async def append_turns(self, cid: str, user: str, turns: list[dict[str, Any]], replace: list[dict[str, Any]] | None = None) -> bool:
        """Atomically append ``turns`` to a conversation (created when missing), keeping the last MAX_TURNS. Concurrent
        writers never overwrite each other's turns; False when the conversation belongs to another user. ``replace`` is what the
        same writer appended earlier: its last occurrence is replaced in place (a progress note becoming the final answer)."""
        now = time.time()
        async with self._wl:
            c = self.db._c()
            try:
                async with c.execute("SELECT user, turns FROM assistant_conversations WHERE id = ?", (cid,)) as cur:
                    row = await cur.fetchone()
                if row is not None and row["user"] != user:
                    return False
                cut = [{**t, "text": cut_bytes(str(t.get("text", "")))} for t in turns]
                old = json.loads(row["turns"]) if row is not None else []
                if replace:
                    gone = [{**t, "text": cut_bytes(str(t.get("text", "")))} for t in replace]
                    for i in range(len(old) - len(gone), -1, -1):
                        if old[i:i + len(gone)] == gone:
                            old[i:i + len(gone)] = cut
                            cut = []
                            break
                merged = old + cut
                await c.execute(
                    "INSERT INTO assistant_conversations (id, user, turns, created_at, updated_at) VALUES (?,?,?,?,?)"
                    " ON CONFLICT(id) DO UPDATE SET turns = excluded.turns, updated_at = excluded.updated_at",
                    (cid, user, json.dumps(merged[-MAX_TURNS:], ensure_ascii=False), now, now))
                await c.commit()
                return True
            except BaseException:
                await asyncio.shield(c.rollback())
                raise

    async def get_live_seconds(self, day: str) -> int:
        rows = await self._all("SELECT seconds FROM assistant_live_usage WHERE day = ?", (day,))
        return int(rows[0]["seconds"]) if rows else 0

    # ---- suggestions ---------------------------------------------------------------
    async def replace_suggestions(self, items: list[dict[str, Any]]) -> None:
        """Replace the ``new`` rows in one transaction; ``accepting`` / accepted / dismissed rows are never touched."""
        async with self._wl:
            c = self.db._c()
            try:
                await c.execute("DELETE FROM assistant_suggestions WHERE status = 'new'")
                for s in items:
                    await c.execute(
                        "INSERT INTO assistant_suggestions (id, created_at, kind, title, reason, payload, status) VALUES (?,?,?,?,?,?,'new')",
                        (s["id"], s["created_at"], s["kind"], s["title"], s["reason"], json.dumps(s["payload"], ensure_ascii=False)),
                    )
                await c.commit()
            except BaseException:
                await c.rollback()
                raise

    async def list_suggestions(self, status: str = "new") -> list[dict[str, Any]]:
        rows = await self._all("SELECT * FROM assistant_suggestions WHERE status = ? ORDER BY created_at, rowid", (status,))
        return [{**dict(r), "payload": json.loads(r["payload"])} for r in rows]

    async def get_suggestion(self, sid: str) -> dict[str, Any] | None:
        rows = await self._all("SELECT * FROM assistant_suggestions WHERE id = ?", (sid,))
        return {**dict(rows[0]), "payload": json.loads(rows[0]["payload"])} if rows else None

    async def transition_suggestion(self, sid: str, frm: str, to: str) -> bool:
        """Atomic status change; False when the row is not (or no longer) in ``frm``."""
        return await self._run("UPDATE assistant_suggestions SET status = ? WHERE id = ? AND status = ?", (to, sid, frm)) == 1

    # ---- read-only views of the hub activity log ------------------------------------
    async def activity_since(
        self, since: float, *, alias: str | None = None, kind: str | None = None, source: str | None = None,
        limit: int = 100, where: str = "", args: tuple[Any, ...] = (), ascending: bool = False,
    ) -> list[dict[str, Any]]:
        sql, a = "SELECT ts, kind, source, alias, action, params, ok, message FROM activity WHERE ts >= ?", [since]
        for col, val in (("alias", alias), ("kind", kind)):
            if val:
                sql += f" AND {col} = ?"
                a.append(val)
        if source:
            sql += " AND source LIKE ?"
            a.append(source.replace("%", "") + "%")
        sql += where + f" ORDER BY ts {'ASC' if ascending else 'DESC'} LIMIT ?"
        rows = await self._all(sql, (*a, *args, limit))
        return [dict(r) for r in rows]
