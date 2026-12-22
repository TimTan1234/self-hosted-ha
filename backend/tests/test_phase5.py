"""Phase 5: device tokens, Tailscale identity, /api/metrics, /health shape, device-token CLI, scripts/backup.py.

REST runs in-process (httpx ASGI transport, which also lets a test choose the peer address). WebSocket and
log checks run the app under real uvicorn on 127.0.0.1 (``--no-proxy-headers`` as in the README).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import runpy
import socket
import sqlite3
import stat
import subprocess
import sys
import tarfile
import time
from contextlib import asynccontextmanager, closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
import uvicorn
from websockets.asyncio.client import connect
from websockets.exceptions import InvalidStatus

from app.main import create_app
from app.settings import Settings
from fake_ha import FakeHA
from support import PHONE_TOKEN, make_settings, wait_until

TIMEOUT = 5.0
BACKEND = Path(__file__).resolve().parents[1]
REPO = BACKEND.parent
REPO_CONFIG = REPO / "config"
BACKUP_SCRIPT = REPO / "scripts" / "backup.py"
VENV_PYTHON = BACKEND / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")

ADMIN = {"Authorization": f"Bearer {PHONE_TOKEN}"}  # static API_TOKENS entry: administrator
TS_LOGIN = {"Tailscale-User-Login": "alice@example.test"}
DEVICE_KEYS = {"id", "name", "person", "created_at", "last_used_at", "revoked"}
METRICS_KEYS = {"ha_disconnects", "calls_total", "calls_failed", "call_failure_rate", "rule_durations"}
HEALTH_KEYS = {
    "status", "ha_connected", "ha_auth_failed", "ha_version", "last_ha_event", "ha_reconnects",
    "ha_disconnects", "ha_last_error", "calls_total", "calls_failed", "devices", "uptime_s",
}


@dataclass
class Env:
    app: Any
    http: httpx.AsyncClient
    store: Any


@dataclass
class Live:
    http: httpx.AsyncClient
    ws: str  # ws://127.0.0.1:PORT/ws


@asynccontextmanager
async def running(fake: FakeHA, config: Path, db: Path, *, peer=("127.0.0.1", 50000), **overrides):
    """App lifespan entered by hand; REST via ASGI transport with the given peer address."""
    app = create_app(make_settings(config, fake.http_url, db_path=str(db), **overrides))
    async with app.router.lifespan_context(app):
        store = app.state.services.store
        await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="initial HA sync")
        transport = httpx.ASGITransport(app=app, client=peer)
        async with httpx.AsyncClient(transport=transport, base_url="http://test", timeout=TIMEOUT) as http:
            yield Env(app=app, http=http, store=store)


@asynccontextmanager
async def serve(app):
    """App under real uvicorn on 127.0.0.1 (lifespan on, proxy headers off as the README requires)."""
    store = app.state.services.store
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen(128)
    port = sock.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app, lifespan="on", log_level="info", access_log=True, proxy_headers=False))
    task = asyncio.create_task(server.serve(sockets=[sock]))
    try:
        await wait_until(lambda: server.started, timeout=TIMEOUT, message="uvicorn start")
        await wait_until(lambda: store.synced and store.ha_connected, timeout=TIMEOUT, message="initial HA sync")
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}", timeout=TIMEOUT) as http:
            yield Live(http=http, ws=f"ws://127.0.0.1:{port}/ws")
    finally:
        server.should_exit = True
        await asyncio.wait_for(task, TIMEOUT)
        sock.close()


def make_app(fake: FakeHA, config: Path, db: Path, **overrides):
    return create_app(make_settings(config, fake.http_url, db_path=str(db), **overrides))


async def poll(get, ready, message: str):
    """Call ``get`` until ``ready(value)`` is truthy; fail after TIMEOUT seconds."""

    async def loop():
        while True:
            value = await get()
            if ready(value):
                return value
            await asyncio.sleep(0.05)

    try:
        return await asyncio.wait_for(loop(), TIMEOUT)
    except asyncio.TimeoutError as exc:
        raise AssertionError(f"timed out waiting for {message}") from exc


async def ws_first_message(url: str, headers: dict[str, str] | None = None) -> dict[str, Any]:
    async with connect(url, additional_headers=headers or {}, open_timeout=TIMEOUT) as ws:
        return json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))


async def ws_refused_status(url: str, headers: dict[str, str] | None = None) -> int:
    with pytest.raises(InvalidStatus) as info:
        async with connect(url, additional_headers=headers or {}, open_timeout=TIMEOUT):
            pass
    return info.value.response.status_code


async def admin_list(http: httpx.AsyncClient) -> list[dict[str, Any]]:
    return (await http.get("/api/tokens", headers=ADMIN)).json()


async def issue(http: httpx.AsyncClient, name: str = "Phone") -> dict[str, Any]:
    r = await http.post("/api/tokens", json={"name": name}, headers=ADMIN)
    assert r.status_code == 201, r.text
    return r.json()


def stored_digests(db: Path) -> list[bytes]:
    with closing(sqlite3.connect(db)) as conn:
        return [row[0] for row in conn.execute("SELECT token_hash FROM device_tokens")]


# ---------------------------------------------------------------------------- device tokens

async def test_pairing_returns_secret_once_and_list_shows_metadata_only(fake_ha, config_dir, tmp_path):
    db = tmp_path / "hub.db"
    async with running(fake_ha, config_dir, db) as env:
        r = await env.http.post("/api/tokens", json={"name": "Kitchen tablet"}, headers=ADMIN)
        assert r.status_code == 201
        assert r.headers["cache-control"] == "no-store"
        issued = r.json()
        token = issued["token"]
        assert set(issued) == DEVICE_KEYS | {"token"}
        assert issued["name"] == "Kitchen tablet" and issued["revoked"] is False and issued["last_used_at"] is None
        assert len(token) >= 40

        listing = await env.http.get("/api/tokens", headers=ADMIN)
        assert token not in listing.text
        assert "token_hash" not in listing.text
        rows = listing.json()
        assert len(rows) == 1 and set(rows[0]) == DEVICE_KEYS and rows[0]["id"] == issued["id"]

    # only the SHA-256 digest is stored, in the table and in the WAL/DB files on disk
    assert stored_digests(db) == [hashlib.sha256(token.encode()).digest()]
    for path in (db, Path(f"{db}-wal")):
        if path.exists():
            assert token.encode() not in path.read_bytes(), path.name


async def test_device_token_rest_access_last_use_and_revocation(fake_ha, config_dir, tmp_path):
    async with running(fake_ha, config_dir, tmp_path / "hub.db") as env:
        issued = await issue(env.http)
        dev = {"Authorization": f"Bearer {issued['token']}"}
        token_id = issued["id"]

        assert (await env.http.get("/api/devices", headers=dev)).status_code == 200
        assert (await admin_list(env.http))[0]["last_used_at"] is not None

        # non-admin device token: management and metrics are 403
        assert (await env.http.get("/api/tokens", headers=dev)).status_code == 403
        assert (await env.http.post("/api/tokens", json={"name": "x"}, headers=dev)).status_code == 403
        assert (await env.http.delete(f"/api/tokens/{token_id}", headers=dev)).status_code == 403
        assert (await env.http.get("/api/metrics", headers=dev)).status_code == 403

        # garbage and missing credentials are 401
        assert (await env.http.get("/api/devices", headers={"Authorization": "Bearer nope"})).status_code == 401
        assert (await env.http.get("/api/devices")).status_code == 401

        # revoke: 204, repeat 204, unknown 404, then REST 401
        assert (await env.http.delete(f"/api/tokens/{token_id}", headers=ADMIN)).status_code == 204
        assert (await env.http.delete(f"/api/tokens/{token_id}", headers=ADMIN)).status_code == 204
        assert (await env.http.delete("/api/tokens/999", headers=ADMIN)).status_code == 404
        assert (await env.http.get("/api/devices", headers=dev)).status_code == 401
        assert (await admin_list(env.http))[0]["revoked"] is True

        # static admin token still works on every admin and REST route
        assert (await env.http.get("/api/devices", headers=ADMIN)).status_code == 200
        assert (await env.http.get("/api/tokens", headers=ADMIN)).status_code == 200
        assert (await env.http.get("/api/metrics", headers=ADMIN)).status_code == 200


async def test_device_token_websocket_handshake_and_revocation(fake_ha, config_dir, tmp_path):
    async with serve(make_app(fake_ha, config_dir, tmp_path / "hub.db")) as live:
        issued = await issue(live.http)
        token = issued["token"]

        assert (await ws_first_message(live.ws, {"Authorization": f"Bearer {token}"}))["type"] == "snapshot"
        assert (await ws_first_message(f"{live.ws}?token={token}"))["type"] == "snapshot"
        assert (await admin_list(live.http))[0]["last_used_at"] is not None

        r = await live.http.delete(f"/api/tokens/{issued['id']}", headers=ADMIN)
        assert r.status_code == 204
        assert await ws_refused_status(live.ws, {"Authorization": f"Bearer {token}"}) == 403
        assert await ws_refused_status(f"{live.ws}?token={token}") == 403
        assert (await ws_first_message(live.ws, {"Authorization": f"Bearer {PHONE_TOKEN}"}))["type"] == "snapshot"


async def test_token_values_never_reach_logs(fake_ha, config_dir, tmp_path):
    async with serve(make_app(fake_ha, config_dir, tmp_path / "hub.db")) as live:
        # capture only after uvicorn configured its loggers (its config resets their handlers)
        with captured_logs() as lines:
            issued = await issue(live.http, "Logs")
            token = issued["token"]
            assert (await live.http.get("/api/devices", params={"token": token})).status_code == 200
            assert (await live.http.get("/api/devices", headers={"Authorization": f"Bearer {token}"})).status_code == 200
            assert (await ws_first_message(f"{live.ws}?token={token}"))["type"] == "snapshot"
            assert (await ws_first_message(live.ws, {"Authorization": f"Bearer {token}"}))["type"] == "snapshot"
            assert (await live.http.delete(f"/api/tokens/{issued['id']}", headers=ADMIN)).status_code == 204
            assert (await live.http.get("/api/devices", params={"token": token})).status_code == 401
            assert await ws_refused_status(f"{live.ws}?token={token}") == 403
            assert (await live.http.get("/api/devices", params={"token": PHONE_TOKEN})).status_code == 200

    joined = "\n".join(lines)
    # sanity: access and WebSocket lines were captured, so the absence below means something
    assert "/api/devices" in joined and "WebSocket" in joined
    assert token not in joined
    assert PHONE_TOKEN not in joined


class _Collect(logging.Handler):
    def __init__(self) -> None:
        super().__init__(logging.DEBUG)
        self.lines: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.lines.append(self.format(record))


@contextmanager
def captured_logs():
    """Every server-side record at DEBUG (app, uvicorn, websockets.server), formatted. Restores levels.

    The test client's own httpx/websockets.client logs are excluded: they print the URL the test sent.
    """
    names = ("app", "uvicorn", "uvicorn.error", "uvicorn.access", "uvicorn.asgi", "websockets.server")
    loggers = [logging.getLogger(n) for n in names]
    saved = [(lg, lg.level) for lg in loggers]
    collector = _Collect()
    for lg in loggers:
        lg.setLevel(logging.DEBUG)
        lg.addHandler(collector)
    try:
        yield collector.lines
    finally:
        for lg, level in saved:
            lg.removeHandler(collector)
            lg.setLevel(level)


# ---------------------------------------------------------------------------- Tailscale identity

async def test_tailscale_identity_is_ignored_by_default(fake_ha, config_dir, tmp_path):
    async with running(fake_ha, config_dir, tmp_path / "a.db") as env:
        assert (await env.http.get("/api/devices", headers=TS_LOGIN)).status_code == 401
    # a trusted peer list alone does not switch the feature on
    async with running(fake_ha, config_dir, tmp_path / "b.db", tailscale_trusted_proxies="127.0.0.1") as env:
        assert (await env.http.get("/api/devices", headers=TS_LOGIN)).status_code == 401


async def test_tailscale_trusted_peer_gets_regular_access_only(fake_ha, config_dir, tmp_path):
    overrides = dict(tailscale_auth_enabled=True, tailscale_trusted_proxies="127.0.0.1")
    async with running(fake_ha, config_dir, tmp_path / "hub.db", **overrides) as env:
        assert (await env.http.get("/api/devices", headers=TS_LOGIN)).status_code == 200
        assert (await env.http.get("/api/tokens", headers=TS_LOGIN)).status_code == 403
        assert (await env.http.post("/api/tokens", json={"name": "x"}, headers=TS_LOGIN)).status_code == 403
        assert (await env.http.get("/api/metrics", headers=TS_LOGIN)).status_code == 403
        # a bearer that is supplied is checked on its own: a bad one is 401 even with a login header
        assert (await env.http.get("/api/devices", headers={**TS_LOGIN, "Authorization": "Bearer nope"})).status_code == 401
        # two login headers are ambiguous
        dup = [("Tailscale-User-Login", "a@example.test"), ("Tailscale-User-Login", "b@example.test")]
        assert (await env.http.get("/api/devices", headers=dup)).status_code == 401
    async with serve(make_app(fake_ha, config_dir, tmp_path / "ws.db", **overrides)) as live:
        # a browser Origin must match the request host (origin check); the trusted peer keeps its regular access
        port = int(live.ws.split(":")[2].split("/")[0])
        same_host = {**TS_LOGIN, "Origin": f"http://127.0.0.1:{port}"}
        assert (await ws_first_message(live.ws, same_host))["type"] == "snapshot"


async def test_tailscale_untrusted_peer_is_rejected(fake_ha, config_dir, tmp_path):
    # the ASGI test peer is 127.0.0.1, which is not listed
    async with running(fake_ha, config_dir, tmp_path / "a.db", tailscale_auth_enabled=True,
                       tailscale_trusted_proxies="10.0.0.1") as env:
        assert (await env.http.get("/api/devices", headers=TS_LOGIN)).status_code == 401
    # a listed peer address from another source address
    async with running(fake_ha, config_dir, tmp_path / "b.db", peer=("10.0.0.5", 40000), tailscale_auth_enabled=True,
                       tailscale_trusted_proxies="127.0.0.1") as env:
        assert (await env.http.get("/api/devices", headers=TS_LOGIN)).status_code == 401
    # real socket peer is 127.0.0.1, so a list without it refuses the WebSocket handshake
    async with serve(make_app(fake_ha, config_dir, tmp_path / "ws.db", tailscale_auth_enabled=True,
                              tailscale_trusted_proxies="10.0.0.1")) as live:
        assert await ws_refused_status(live.ws, TS_LOGIN) == 403


# ---------------------------------------------------------------------------- metrics and health

async def metrics(env: Env) -> dict[str, Any]:
    return (await env.http.get("/api/metrics", headers=ADMIN)).json()


def rule_count(m: dict[str, Any], rule: str) -> int:
    return next((r["count"] for r in m["rule_durations"] if r["rule"] == rule), 0)


async def test_metrics_is_admin_only_with_stable_shape(fake_ha, config_dir, tmp_path):
    async with running(fake_ha, config_dir, tmp_path / "hub.db") as env:
        assert (await env.http.get("/api/metrics")).status_code == 401
        device = await issue(env.http)
        assert (await env.http.get("/api/metrics", headers={"Authorization": f"Bearer {device['token']}"})).status_code == 403
        body = await metrics(env)
        assert set(body) == METRICS_KEYS
        assert isinstance(body["rule_durations"], list)


async def test_metrics_counters_move_on_ha_drop_failed_call_and_rule_run(fake_ha, tmp_path):
    async with running(fake_ha, REPO_CONFIG, tmp_path / "hub.db") as env:
        base = await metrics(env)

        await fake_ha.drop_all_connections()
        after_drop = await poll(lambda: metrics(env), lambda m: m["ha_disconnects"] > base["ha_disconnects"],
                                "ha_disconnects to rise after a forced HA disconnect")
        await wait_until(lambda: env.store.ha_connected, timeout=TIMEOUT, message="HA reconnect")

        fake_ha.fail_call_service("boom", times=1)
        r = await env.http.post("/api/devices/bedroom.bed_light/actions/toggle", headers=ADMIN)
        assert r.status_code >= 400
        after_fail = await metrics(env)
        assert after_fail["calls_failed"] > after_drop["calls_failed"]
        assert after_fail["calls_total"] > after_drop["calls_total"]
        assert 0 < after_fail["call_failure_rate"] <= 1

        before_rule = rule_count(after_fail, "backyard_motion_light_on")
        r = await env.http.post("/api/automations/backyard_motion_light_on/run", headers=ADMIN)
        assert r.status_code == 200
        after_rule = await metrics(env)
        assert rule_count(after_rule, "backyard_motion_light_on") == before_rule + 1
        durations = next(row for row in after_rule["rule_durations"] if row["rule"] == "backyard_motion_light_on")
        assert durations["max_ms"] >= 0 and durations["average_ms"] >= 0


async def test_health_shape_is_stable_and_always_200(fake_ha, config_dir, tmp_path):
    async with running(fake_ha, config_dir, tmp_path / "hub.db") as env:
        r = await env.http.get("/health")
        assert r.status_code == 200 and r.json()["status"] == "ok"
        assert set(r.json()) == HEALTH_KEYS

        fake_ha.set_accepting_connections(False)
        await fake_ha.drop_all_connections()

        async def health():
            return await env.http.get("/health")

        degraded = await poll(health, lambda resp: resp.json()["status"] == "degraded", "degraded health")
        assert degraded.status_code == 200
        assert set(degraded.json()) == HEALTH_KEYS
        assert degraded.json()["ha_connected"] is False
        fake_ha.set_accepting_connections(True)


# ---------------------------------------------------------------------------- CLI

def run_cli(db: Path, *args: str) -> subprocess.CompletedProcess:
    assert VENV_PYTHON.is_file(), f"backend venv missing: {VENV_PYTHON}"
    return subprocess.run(
        [str(VENV_PYTHON), "-m", "app.tools.device_tokens", "--db-path", str(db), *args],
        cwd=BACKEND, capture_output=True, text=True, timeout=60,
    )


def test_cli_create_list_revoke_exit_codes(tmp_path):
    db = tmp_path / "cli.db"
    created = run_cli(db, "create", "Kitchen tablet")
    assert created.returncode == 0, created.stderr
    issued = json.loads(created.stdout)
    token = issued["token"]
    assert stored_digests(db) == [hashlib.sha256(token.encode()).digest()]

    listed = run_cli(db, "list")
    assert listed.returncode == 0 and token not in listed.stdout
    rows = json.loads(listed.stdout)
    assert len(rows) == 1 and set(rows[0]) == DEVICE_KEYS and rows[0]["revoked"] is False

    assert run_cli(db, "revoke", str(issued["id"])).returncode == 0
    assert run_cli(db, "revoke", str(issued["id"])).returncode == 0  # repeat revocation
    missing = run_cli(db, "revoke", "999")
    assert missing.returncode == 1 and "device token not found" in missing.stderr
    assert json.loads(run_cli(db, "list").stdout)[0]["revoked"] is True


async def test_cli_issued_token_works_on_running_api_until_cli_revokes_it(fake_ha, config_dir, tmp_path):
    db = tmp_path / "hub.db"
    created = json.loads(run_cli(db, "create", "CLI phone").stdout)
    dev = {"Authorization": f"Bearer {created['token']}"}
    async with running(fake_ha, config_dir, db) as env:
        assert (await env.http.get("/api/devices", headers=dev)).status_code == 200
        assert run_cli(db, "revoke", str(created["id"])).returncode == 0
        assert (await env.http.get("/api/devices", headers=dev)).status_code == 401


# ---------------------------------------------------------------------------- backup

SECRET = "PLANTED-SECRET-do-not-print-7c1e"


def test_settings_display_excludes_secrets():
    settings = Settings(
        _env_file=None, ha_token=SECRET, feyree_token=SECRET, gemini_api_key=SECRET,
        api_tokens=f"phone:{SECRET}", auth_tokens=[{"name": "wall", "token": SECRET}],
    )
    assert SECRET not in str(settings) and SECRET not in repr(settings)
    assert settings.ha_token == SECRET and settings.token_map()[SECRET] == "wall"


def make_tree(root: Path) -> dict[str, Path]:
    config = root / "config"
    config.mkdir()
    (config / "devices.yaml").write_text("devices: {}\n", encoding="utf-8")
    (config / "settings.yaml").write_text(f"api_tokens: {SECRET}\n", encoding="utf-8")
    ha = root / "ha"
    ha.mkdir()
    (ha / "configuration.yaml").write_text(f"homeassistant:\n  token: {SECRET}\n", encoding="utf-8")
    recorder = sqlite3.connect(ha / "home-assistant_v2.db")
    recorder.execute("CREATE TABLE states (x INTEGER)")
    recorder.execute("INSERT INTO states VALUES (7)")
    recorder.commit()
    recorder.close()
    db = root / "data" / "hub.db"
    db.parent.mkdir()
    hub = sqlite3.connect(db)
    hub.execute("PRAGMA journal_mode=WAL")
    hub.execute("CREATE TABLE device_tokens (name TEXT)")
    hub.executemany("INSERT INTO device_tokens VALUES (?)", [("committed-a",), ("committed-b",)])
    hub.commit()
    hub.close()
    return {"config": config, "ha": ha, "db": db}


def run_backup(tree: dict[str, Path], out: Path, retention: int = 14) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(BACKUP_SCRIPT), "--config-dir", str(tree["config"]), "--ha-config-dir", str(tree["ha"]),
         "--db-path", str(tree["db"]), "--output-dir", str(out), "--retention-days", str(retention)],
        capture_output=True, text=True, timeout=120,
    )


def test_backup_archive_has_members_consistent_snapshot_and_no_secret_output(tmp_path):
    tree = make_tree(tmp_path)
    # open writer: an uncommitted row must not appear in the snapshot; WAL readers are not blocked
    writer = sqlite3.connect(tree["db"], isolation_level=None)
    writer.execute("BEGIN IMMEDIATE")
    writer.execute("INSERT INTO device_tokens VALUES ('uncommitted')")
    out = tmp_path / "backups"
    try:
        result = run_backup(tree, out)
    finally:
        writer.execute("ROLLBACK")
        writer.close()

    assert result.returncode == 0, result.stderr
    assert "Backup completed." in result.stdout
    assert SECRET not in result.stdout + result.stderr

    archives = list(out.glob("hub-backup-*.tar.gz"))
    assert len(archives) == 1
    if os.name != "nt":  # Windows does not expose POSIX archive permission bits.
        assert stat.S_IMODE(archives[0].stat().st_mode) & 0o077 == 0  # private to the owner
    with tarfile.open(archives[0]) as tar:
        names = set(tar.getnames())
        expected = {
            "config/devices.yaml", "config/settings.yaml", "ha-config/configuration.yaml",
            "ha-config/home-assistant_v2.db", "data/hub.db",
        }
        assert expected <= names
        assert not any(name.endswith(("-wal", "-shm", "-journal")) for name in names)
        hub_copy = tmp_path / "restored-hub.db"
        hub_copy.write_bytes(tar.extractfile("data/hub.db").read())
        recorder_copy = tmp_path / "restored-recorder.db"
        recorder_copy.write_bytes(tar.extractfile("ha-config/home-assistant_v2.db").read())

    with closing(sqlite3.connect(hub_copy)) as conn:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert [r[0] for r in conn.execute("SELECT name FROM device_tokens ORDER BY name")] == ["committed-a", "committed-b"]
    with closing(sqlite3.connect(recorder_copy)) as conn:
        assert conn.execute("SELECT x FROM states").fetchall() == [(7,)]


def test_backup_retention_deletes_only_old_archives(tmp_path):
    tree = make_tree(tmp_path)
    out = tmp_path / "backups"
    out.mkdir()
    now = time.time()
    old = out / "hub-backup-20261001T031500000001Z.tar.gz"
    recent = out / "hub-backup-20261130T031500000001Z.tar.gz"
    unrelated = out / "notes.txt"
    for path, age_days in ((old, 30), (recent, 2), (unrelated, 30)):
        path.write_bytes(b"x")
        os.utime(path, (now - age_days * 86400, now - age_days * 86400))

    result = run_backup(tree, out, retention=14)

    assert result.returncode == 0, result.stderr
    assert not old.exists()
    assert recent.exists()
    assert unrelated.exists()
    new = [p for p in out.glob("hub-backup-*.tar.gz") if p not in (old, recent)]
    assert len(new) == 1


def test_backup_detects_truncated_gzip_before_replacing_or_pruning(tmp_path, monkeypatch):
    tree = make_tree(tmp_path)
    out = tmp_path / "backups"
    assert run_backup(tree, out).returncode == 0
    previous, = out.glob("*.tar.gz")
    original = previous.read_bytes()
    os.utime(previous, (1, 1))
    open_tar = tarfile.open

    @contextmanager
    def truncate_after_write(*args, **kwargs):
        with open_tar(*args, **kwargs) as archive:
            yield archive
        if len(args) > 1 and args[1] == "w:gz":
            # A tar reader may see every member even though the gzip footer is missing.
            with Path(args[0]).open("r+b") as file:
                file.truncate(file.seek(0, os.SEEK_END) - 8)

    backup = runpy.run_path(str(BACKUP_SCRIPT))["_backup"]
    monkeypatch.setattr(tarfile, "open", truncate_after_write)
    with pytest.raises(EOFError):
        backup(tree["config"], tree["ha"], tree["db"], out, 14)
    assert list(out.iterdir()) == [previous]
    assert previous.read_bytes() == original


def test_backup_uses_compose_path_even_outside_repo_and_never_defaults_to_demo(tmp_path):
    from shutil import copyfile

    tree = make_tree(tmp_path)
    repo = tmp_path / "repo"
    script = repo / "scripts/backup.py"
    script.parent.mkdir(parents=True)
    copyfile(BACKUP_SCRIPT, script)
    home = repo / "config.home"
    home.mkdir()
    (home / "devices.yaml").write_text("devices: {home: {}}")
    env = dict(os.environ)
    env.pop("CONFIG_PATH", None)
    args = [sys.executable, str(script), "--db-path", str(tree["db"]), "--external-ha",
            "--output-dir", str(tmp_path / "backups")]

    def run(*extra):
        return subprocess.run([*args, *extra], cwd=tmp_path, env=env, capture_output=True, text=True, timeout=15)

    assert run().returncode != 0
    (repo / ".env").write_text(f'HA_TOKEN={SECRET}\nCONFIG_PATH="./config.home" # home\n')
    result = run()
    assert result.returncode == 0 and str(home) in result.stdout and SECRET not in result.stdout
    archive = next((tmp_path / "backups").glob("*.tar.gz"))
    with tarfile.open(archive) as tar:
        assert tar.extractfile("config/devices.yaml").read() == (home / "devices.yaml").read_bytes()
        assert not any(name.startswith("ha-config") for name in tar.getnames())
    # A literal # in a path must not silently select another valid directory.
    (repo / ".env").write_text("CONFIG_PATH=./config.home#second # another household\n")
    assert run().returncode != 0
    second = repo / "config.home#second"
    second.mkdir()
    (second / "devices.yaml").write_text("devices: {second: {}}")
    result = run()
    assert result.returncode == 0 and str(second) in result.stdout
    env["CONFIG_PATH"] = "./missing"
    assert run().returncode != 0
    assert run("--config-dir", str(tree["config"])).returncode == 0
    env["CONFIG_PATH"] = str(tree["config"])
    assert str(tree["config"]) in run().stdout
    check = subprocess.run([sys.executable, str(script), "--verify", str(archive), "--no-status"], env=env,
                           capture_output=True, text=True, timeout=15)
    assert check.returncode != 0 and "differs" in check.stderr


def test_backup_missing_wallpaper_does_not_prune_valid_backup(tmp_path):
    tree = make_tree(tmp_path)
    with closing(sqlite3.connect(tree["db"])) as conn:
        conn.execute("CREATE TABLE wallpapers(id TEXT, content_type TEXT, size INTEGER)")
        conn.execute("INSERT INTO wallpapers VALUES ('abcd', 'image/png', 5)")
        conn.commit()
    out = tmp_path / "backups"
    out.mkdir()
    previous = out / "hub-backup-20261001T031500000001Z.tar.gz"
    previous.write_bytes(b"previous")
    os.utime(previous, (1, 1))
    assert run_backup(tree, out).returncode != 0
    assert list(out.iterdir()) == [previous]


async def test_backup_home_round_trip_via_ui_api_without_ha(tmp_path):
    from test_kiosk import png

    home = REPO / "config.home"
    db = tmp_path / "data/hub.db"
    out = tmp_path / "backup"

    @asynccontextmanager
    async def offline(config, path):
        settings = make_settings(config, "http://127.0.0.1:1", db_path=str(path), gemini_api_key="",
                                 feyree_url="", discovery_enabled=False, automations_enabled=False)
        app = create_app(settings, start_ha=False)
        async with asyncio.timeout(15), app.router.lifespan_context(app):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test",
                                         headers=ADMIN) as client:
                yield client

    async def inventory(client):
        return {k: (await client.get("/api/" + k)).raise_for_status().json()
                for k in ("devices", "scenes", "schedules", "tokens", "wallpapers")}

    async with offline(home, db) as client:
        scene = (await client.get("/api/scenes")).json()[0]
        scene["name"] = "恢复演练"
        (await client.put("/api/scenes/" + scene["id"], json=scene)).raise_for_status()
        (await client.post("/api/schedules", json={"name": "试用", "enabled": False, "days": [1],
            "at": "10:00", "then": {"scene": scene["id"]}})).raise_for_status()
        await issue(client)
        (await client.post("/api/wallpapers", content=png(), headers={"Content-Type": "image/png"})).raise_for_status()
        before = await inventory(client)
        (tmp_path / "ha").mkdir()
        result = run_backup({"config": home, "db": db, "ha": tmp_path / "ha"}, out)
        assert result.returncode == 0, result.stderr

    started = time.monotonic()
    archive = next(out.glob("*.tar.gz"))
    subprocess.run([sys.executable, str(BACKUP_SCRIPT), "--verify", str(archive), "--config-dir", str(home), "--no-status"],
                   timeout=15, check=True)
    restored = tmp_path / "restored"
    with tarfile.open(archive) as tar:
        tar.extractall(restored, filter="data")
    async with offline(restored / "config", restored / "data/hub.db") as client:
        after = await inventory(client)
        assert {k: len(v) for k, v in after.items()} == {k: len(v) for k, v in before.items()}
        assert before["scenes"] == after["scenes"] and after["scenes"][0]["name"] == "恢复演练"
        assert before["schedules"] == after["schedules"] and before["tokens"] == after["tokens"]
        assert (await client.get(after["wallpapers"][0]["url"])).content == png()
        print("Restored", {k: len(v) for k, v in after.items()}, "seconds", round(time.monotonic() - started, 3))
