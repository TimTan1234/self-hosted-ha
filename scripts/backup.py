#!/usr/bin/env python3
"""Archive hub config, Home Assistant config and a consistent hub SQLite snapshot."""

from __future__ import annotations

import argparse
import os
import re
import sqlite3
import sys
import tarfile
import tempfile
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE_NAME = re.compile(r"hub-backup-\d{8}T\d{12}Z\.tar\.gz")


def _snapshot(source: Path, destination: Path) -> None:
    source_uri = source.resolve().as_uri() + "?mode=ro"
    with closing(sqlite3.connect(source_uri, uri=True)) as src:
        with closing(sqlite3.connect(destination)) as dst:
            src.backup(dst)
            dst.execute("PRAGMA journal_mode=DELETE")


def _add_ha_config(archive: tarfile.TarFile, ha_config: Path, work: Path) -> None:
    recorder = ha_config / "home-assistant_v2.db"
    has_recorder = recorder.is_file()
    recorder_entries = {
        "ha-config/home-assistant_v2.db",
        "ha-config/home-assistant_v2.db-shm",
        "ha-config/home-assistant_v2.db-wal",
        "ha-config/home-assistant_v2.db-journal",
    }

    def exclude_recorder(entry: tarfile.TarInfo) -> tarfile.TarInfo | None:
        return None if entry.name in recorder_entries else entry

    archive.add(ha_config, arcname="ha-config", filter=exclude_recorder)
    if has_recorder:
        copy = work / recorder.name
        _snapshot(recorder, copy)
        archive.add(copy, arcname="ha-config/home-assistant_v2.db")


def _backup(config: Path, ha_config: Path, db: Path, output: Path, retention: int) -> None:
    if not config.is_dir() or not ha_config.is_dir() or not db.is_file():
        raise ValueError("both config directories and the hub SQLite database must exist")
    if any(output.is_relative_to(source) for source in (config, ha_config)):
        raise ValueError("backup output must be outside both config directories")

    output.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    target = output / f"hub-backup-{stamp}.tar.gz"
    with tempfile.TemporaryDirectory(prefix=".hub-backup-", dir=output) as temp:
        work = Path(temp)
        copy = work / "hub.db"
        _snapshot(db, copy)
        pending = work / "archive.tar.gz"
        with tarfile.open(pending, "w:gz") as archive:
            archive.add(config, arcname="config")
            _add_ha_config(archive, ha_config, work)
            archive.add(copy, arcname="data/hub.db")
        pending.replace(target)

    cutoff = time.time() - retention * 86400
    for previous in output.iterdir():
        if not ARCHIVE_NAME.fullmatch(previous.name) or previous.is_symlink():
            continue
        try:
            if previous.is_file() and previous.stat().st_mtime < cutoff:
                previous.unlink(missing_ok=True)
        except FileNotFoundError:
            continue


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config-dir", type=Path, default=ROOT / "config")
    parser.add_argument("--ha-config-dir", type=Path, default=ROOT / "ha")
    parser.add_argument("--db-path", type=Path, default=ROOT / "data" / "hub.db")
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--retention-days", type=int, default=14)
    args = parser.parse_args()
    if args.retention_days < 1:
        parser.error("--retention-days must be positive")
    os.umask(0o077)
    try:
        _backup(
            args.config_dir.resolve(), args.ha_config_dir.resolve(), args.db_path.resolve(),
            args.output_dir.resolve(), args.retention_days,
        )
    except ValueError as exc:
        print(f"Backup failed. {exc}", file=sys.stderr)
        return 1
    except (OSError, sqlite3.Error, tarfile.TarError) as exc:
        print(f"Backup failed ({type(exc).__name__}).", file=sys.stderr)
        return 1
    print("Backup completed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
