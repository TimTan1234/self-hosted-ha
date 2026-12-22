"""Read the small verification report from scripts/backup.py without exposing paths or free text."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path


def read_backup_status(db_path: str) -> dict[str, str | None]:
    unknown = {"status": "unknown", "checked_at": None, "last_success_at": None}
    if db_path == ":memory:":
        return unknown
    path = Path(db_path).with_name("backup-status.json")
    try:
        if path.is_symlink() or not path.is_file():
            return unknown
        with path.open("rb") as stream:
            raw = stream.read(1025)
        if len(raw) > 1024:
            return unknown
        data = json.loads(raw)
        status = data["status"]
        if status not in ("passed", "failed"):
            return unknown
        checked = datetime.fromisoformat(data["checked_at"])
        success = datetime.fromisoformat(data["last_success_at"]) if data["last_success_at"] else None
        if checked.tzinfo is None or (success and success.tzinfo is None):
            return unknown
        if (status == "passed" and success != checked) or (success and success > checked):
            return unknown
        return {
            "status": status,
            "checked_at": checked.astimezone(timezone.utc).isoformat(),
            "last_success_at": success.astimezone(timezone.utc).isoformat() if success else None,
        }
    except (OSError, ValueError, KeyError, TypeError, OverflowError, RecursionError):
        return unknown
