"""Read-only household diagnostics and failure handling with synthetic data."""
import asyncio
import json
import subprocess
import sys

import pytest

from app.core.backup_status import read_backup_status
from test_phase5 import ADMIN, BACKUP_SCRIPT, SECRET, issue, make_tree, run_backup, running


def test_backup_clis_retain_last_good_verification_on_failure(tmp_path):
    tree = make_tree(tmp_path)
    db = str(tree["db"])
    out = tmp_path / "archive"
    assert read_backup_status(db)["status"] == "unknown"
    assert run_backup(tree, out).returncode == 0
    first = read_backup_status(db)
    assert first["status"] == "passed" and first["last_success_at"] == first["checked_at"]
    report = tree["db"].with_name("backup-status.json")
    assert SECRET not in report.read_text() and str(tmp_path) not in report.read_text()
    archive, = out.glob("*.tar.gz")
    check = [sys.executable, str(BACKUP_SCRIPT), "--db-path", db, "--verify", str(archive),
             "--config-dir", str(tree["config"])]
    subprocess.run(check, check=True, timeout=15)
    good = read_backup_status(db)
    assert good["status"] == "passed" and good["checked_at"] > first["checked_at"]
    archive.write_bytes(b"invalid")
    assert subprocess.run([*check, "--no-status"], timeout=15).returncode == 1
    assert read_backup_status(db) == good
    assert subprocess.run(check, timeout=15).returncode == 1
    failed = read_backup_status(db)
    assert failed["status"] == "failed" and failed["checked_at"] > good["checked_at"]
    assert failed["last_success_at"] == good["last_success_at"]
    assert run_backup({**tree, "config": tmp_path / "missing"}, out).returncode == 1
    assert read_backup_status(db)["last_success_at"] == good["last_success_at"]


@pytest.mark.parametrize("value", [b"bad json", b"[]", b"{}", b"x" * 9000, b'{"status":"failed","checked_at":1}',
                                    b'{"status":"passed","checked_at":"2026-01-01","last_success_at":null}'])
def test_unreadable_report_is_unknown(tmp_path, value):
    (tmp_path / "backup-status.json").write_bytes(value)
    assert read_backup_status(str(tmp_path / "hub.db")) == {
        "checked_at": None, "last_success_at": None, "status": "unknown",
    }


async def test_diagnostics_are_local_read_only_and_specific_to_the_current_role(fake_ha, config_dir, tmp_path):
    previous = "2026-12-20T02:00:00+00:00"
    (tmp_path / "backup-status.json").write_text(json.dumps({
        "status": "failed", "last_success_at": previous, "checked_at": "2026-12-21T02:00:00+00:00", "path": SECRET,
    }))
    async with asyncio.timeout(12), running(fake_ha, config_dir, tmp_path / "hub.db") as env:
        guest = {"Authorization": "Bearer " + (await issue(env.http))["token"]}
        env.app.state.services.client.last_error = "HA refused " + SECRET
        fake_ha.clear_received()
        assert (await env.http.get("/api/diagnostics")).status_code == 401
        public = await env.http.get("/health")
        assert SECRET not in public.text
        for headers in (ADMIN, guest):
            r = await env.http.get("/api/diagnostics", headers=headers)
            assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
            assert SECRET not in r.text and str(tmp_path) not in r.text
            body = r.json()
            assert body["synced"] and not body["has_power_conflict"]
            if headers == ADMIN:
                assert body["backup"]["status"] == "failed"
                assert body["backup"]["last_success_at"] == previous
                assert body["power_conflicts"] == []
            else:
                assert set(body) == {"synced", "has_power_conflict"}
        assert not fake_ha.received_messages("call_service")
