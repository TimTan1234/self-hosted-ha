"""Re-import ``scenes.yaml`` into the scenes table (the DB is the source of truth after the first start).

    python -m app.tools.scenes import-yaml            # add yaml scenes whose id is not in the DB yet
    python -m app.tools.scenes import-yaml --replace  # delete all DB scenes first, then import

Restart the backend afterwards (a running backend keeps its in-memory copy). Schedules that point to a
scene removed by ``--replace`` record an error when they run.
"""

from __future__ import annotations

import argparse
import asyncio

from app.core.db import Database
from app.core.mapper import DeviceMapper, load_scenes
from app.core.scenes import Conflict, import_scenes
from app.settings import Settings


async def _run(args: argparse.Namespace) -> None:
    settings = Settings.load()
    mapper = DeviceMapper.from_file(settings.devices_path)
    scenes = load_scenes(settings.scenes_path)  # no mapper: invalid scenes are reported and skipped below
    db = Database(settings.db_path if args.db_path is None else args.db_path)
    await db.connect(prune_activity=False)
    try:
        n, skipped = await import_scenes(db, scenes, replace=args.replace, mapper=mapper)
        for line in skipped:
            print(line)
        print(f"imported {n} scene(s){' (replaced all)' if args.replace else ''}")
    finally:
        await db.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--db-path", help="SQLite file (defaults to the backend's configured DB_PATH)")
    cmd = parser.add_subparsers(dest="command", required=True).add_parser("import-yaml", help="import scenes.yaml")
    cmd.add_argument("--replace", action="store_true", help="replace all DB scenes instead of adding missing ones")
    try:
        asyncio.run(_run(parser.parse_args()))
    except Conflict as exc:
        parser.exit(1, f"refused: {exc.detail}\n")


if __name__ == "__main__":
    main()
