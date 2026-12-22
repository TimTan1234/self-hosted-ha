#!/usr/bin/env python3
"""Archive the deployed hub config, SQLite snapshot, wallpapers and optional local HA."""

from __future__ import annotations

import argparse
import gzip
import json
import os
import re
import shutil
import sqlite3
import sys
import tarfile
import tempfile
import time
import zlib
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE_NAME = re.compile(r"hub-backup-\d{8}T\d{12}Z\.tar\.gz")


def _config_dir(explicit: Path | None) -> Path:
    if explicit is not None:
        return explicit.resolve()
    value = os.environ.get("CONFIG_PATH")
    # Cron does not inherit Compose's environment. Read only a literal CONFIG_PATH,
    # never source the file or attempt to evaluate shell expressions.
    if value is None and (ROOT / ".env").is_file():
        for line in (ROOT / ".env").read_text(encoding="utf-8-sig").splitlines():
            match = re.fullmatch(r"\s*(?:export\s+)?CONFIG_PATH\s*=\s*(.*)", line)
            if match:
                # A # within an unquoted path is literal. Treat only a
                # whitespace-separated # as the start of an inline comment.
                literal = re.fullmatch(
                    r"""(?:"([^"\\]*)"|'([^'\\]*)'|([^\s'"\\]+))(?:\s+#.*)?\s*""", match[1],
                )
                value = next((v for v in literal.groups() if v is not None), None) if literal else None
    if not value or not value.strip() or "$" in value or value.startswith("~"):
        raise ValueError("set a literal CONFIG_PATH in the environment or .env, or use --config-dir")
    return (ROOT / value).resolve()


def _wallpapers(snapshot: Path) -> dict[str, int]:
    """Include only committed files referenced by this exact SQLite snapshot."""
    with closing(sqlite3.connect(snapshot.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
        if conn.execute("PRAGMA integrity_check").fetchone() != ("ok",):
            raise ValueError("SQLite integrity check failed")
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if "device_tokens" not in tables:
            raise ValueError("expected a hub database")
        if "wallpapers" not in tables:
            return {}
        extensions = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
        files = {}
        for wid, content_type, size in conn.execute("SELECT id, content_type, size FROM wallpapers"):
            if not re.fullmatch("[a-f0-9]+", wid) or content_type not in extensions:
                raise ValueError("invalid wallpaper metadata")
            files[f"{wid}.{extensions[content_type]}"] = size
        return files


def _verify(path: Path, config: Path) -> None:
    """Read once, including the gzip trailer. Never extract arbitrary archive paths."""
    with tempfile.TemporaryDirectory(prefix="hub-check-") as temp, gzip.open(path, "rb") as raw:
        snapshot = Path(temp) / "hub.db"
        required = {"config/devices.yaml", "data/hub.db"}
        sizes: dict[str, int] = {}
        with tarfile.open(fileobj=raw, mode="r|") as archive:
            for item in archive:
                if item.name not in required and not item.name.startswith("data/wallpapers/"):
                    continue
                if not item.isfile() or item.name in sizes:
                    raise ValueError("expected unique regular files in the backup")
                sizes[item.name] = item.size
                if item.name == "config/devices.yaml":
                    with archive.extractfile(item) as devices:
                        if devices.read() != (config / "devices.yaml").read_bytes():
                            raise ValueError("archived devices.yaml differs from selected configuration")
                elif item.name == "data/hub.db":
                    with archive.extractfile(item) as src, snapshot.open("wb") as dst:
                        shutil.copyfileobj(src, dst)
        # tar readers stop at the end marker, before gzip checks its checksum.
        while raw.read(1024 * 1024):
            pass
        if not required.issubset(sizes):
            raise ValueError("missing devices.yaml or hub.db in backup")
        for name, size in _wallpapers(snapshot).items():
            if sizes.get(f"data/wallpapers/{name}") != size:
                raise ValueError("wallpaper size mismatch")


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


def _backup(config: Path, ha_config: Path | None, db: Path, output: Path, retention: int) -> Path:
    if not (config / "devices.yaml").is_file() or (config / "devices.yaml").is_symlink():
        raise ValueError("missing regular devices.yaml in selected configuration")
    if not db.is_file():
        raise ValueError("missing hub SQLite database")
    if ha_config is not None and not ha_config.is_dir():
        raise ValueError("missing local HA configuration (use --external-ha for a separate HA)")
    wallpapers = db.parent / "wallpapers"
    if any(output.is_relative_to(source) for source in (config, ha_config, wallpapers.resolve()) if source):
        raise ValueError("backup output must be outside source directories")

    output.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    target = output / f"hub-backup-{stamp}.tar.gz"
    with tempfile.TemporaryDirectory(prefix=".hub-backup-", dir=output) as temp:
        work = Path(temp)
        copy = work / "hub.db"
        _snapshot(db, copy)
        files = _wallpapers(copy)
        pending = work / "archive.tar.gz"
        with tarfile.open(pending, "w:gz") as archive:
            archive.add(config, arcname="config")
            if ha_config is not None:
                _add_ha_config(archive, ha_config, work)
            archive.add(copy, arcname="data/hub.db")
            for name, size in files.items():
                image = wallpapers / name
                if image.is_symlink() or not image.is_file() or image.stat().st_size != size:
                    raise ValueError("wallpaper missing or changed during backup, retry after checking files")
                archive.add(image, arcname=f"data/wallpapers/{name}")
        _verify(pending, config)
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
    return target


def _record_status(db: Path, passed: bool) -> bool:
    """Publish only dates and outcome alongside hub.db, never in the archive or its retention folder."""
    if not db.parent.is_dir():
        return True  # standalone verification with no hub data directory
    path = db.with_name("backup-status.json")
    if path == db:
        return False
    now = datetime.now(timezone.utc).isoformat()
    last_success = now if passed else None
    if not passed:
        try:
            if path.is_file() and not path.is_symlink() and path.stat().st_size <= 1024:
                old = json.loads(path.read_text(encoding="utf-8"))
                previous = datetime.fromisoformat(old["last_success_at"])
                if previous.tzinfo is not None:
                    last_success = previous.astimezone(timezone.utc).isoformat()
        except (OSError, ValueError, KeyError, TypeError, OverflowError):
            pass
    result = {"checked_at": now, "status": "passed" if passed else "failed", "last_success_at": last_success}
    try:
        with tempfile.TemporaryDirectory(prefix=".backup-check-", dir=db.parent) as work:
            pending = Path(work) / "status"
            pending.write_text(json.dumps(result) + "\n", encoding="utf-8")
            pending.replace(path)
        return True
    except OSError:
        print("Could not update the backup verification status.", file=sys.stderr)
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config-dir", type=Path, help="override CONFIG_PATH from environment or repo .env")
    ha = parser.add_mutually_exclusive_group()
    ha.add_argument("--ha-config-dir", type=Path, default=ROOT / "ha")
    ha.add_argument("--external-ha", action="store_true", help="omit local HA files")
    parser.add_argument("--db-path", type=Path, default=ROOT / "data" / "hub.db")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--output-dir", type=Path)
    mode.add_argument("--verify", type=Path, help="check devices.yaml, hub integrity and wallpaper entries offline")
    parser.add_argument("--no-status", action="store_true", help="do not publish verification status next to --db-path")
    parser.add_argument("--retention-days", type=int, default=14)
    args = parser.parse_args()
    if args.retention_days < 1:
        parser.error("--retention-days must be positive")
    os.umask(0o077)
    db = args.db_path.resolve()
    try:
        config = _config_dir(args.config_dir)
        print(f"Hub config: {config}")
        if args.verify:
            _verify(args.verify, config)
            print("Verification passed.")
        else:
            local_ha = None if args.external_ha else args.ha_config_dir.resolve()
            print(f"Hub database: {db}\nHA config: {local_ha or 'external (back up separately)'}")
            target = _backup(config, local_ha, db, args.output_dir.resolve(), args.retention_days)
            print(f"Backup completed. {target}")
    except ValueError as exc:
        print(f"Backup failed. {exc}", file=sys.stderr)
    except (OSError, EOFError, zlib.error, sqlite3.Error, tarfile.TarError) as exc:
        print(f"Backup failed ({type(exc).__name__}).", file=sys.stderr)
    else:
        return 0 if args.no_status or _record_status(db, True) else 1
    if not args.no_status:
        _record_status(db, False)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
