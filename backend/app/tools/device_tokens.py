"""Manage database-backed device tokens without starting the API."""

from __future__ import annotations

import argparse
import asyncio
import json

from app.api.auth import device_token_name, issue_device_token, person_name
from app.core.db import Database
from app.settings import Settings


def _name(value: str) -> str:
    try:
        return device_token_name(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(str(exc)) from exc


def _person(value: str) -> str:
    try:
        return person_name(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(str(exc)) from exc


def _token_id(value: str) -> int:
    token_id = int(value)
    if not 1 <= token_id <= 2**63 - 1:
        raise argparse.ArgumentTypeError("token ID is out of range")
    return token_id


async def _run(args: argparse.Namespace) -> int:
    db = Database(Settings.load().db_path if args.db_path is None else args.db_path)
    await db.connect(prune_activity=False)
    try:
        if args.command == "create":
            print(json.dumps(await issue_device_token(db, args.name, args.person), ensure_ascii=False))
        elif args.command == "list":
            print(json.dumps(await db.list_device_tokens(), ensure_ascii=False, indent=2))
        elif args.command == "set-person":
            if await db.set_device_token_person(args.token_id, None if args.clear else args.person) is None:
                return 1
        elif not await db.revoke_device_token(args.token_id):
            return 1
        return 0
    finally:
        await db.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-path", help="SQLite file (defaults to the backend's configured DB_PATH)")
    commands = parser.add_subparsers(dest="command", required=True)
    create = commands.add_parser("create", help="issue a device token and print it once")
    create.add_argument("name", type=_name)
    create.add_argument("--person", type=_person, help="bind the token to a person (display name, 1-32 chars); omit for a shared device")
    setp = commands.add_parser("set-person", help="bind a token to a person, or clear the binding")
    setp.add_argument("token_id", type=_token_id)
    who = setp.add_mutually_exclusive_group(required=True)
    who.add_argument("person", nargs="?", type=_person)
    who.add_argument("--clear", action="store_true", help="make the token a shared household token")
    commands.add_parser("list", help="list device token metadata")
    commands.add_parser("revoke", help="revoke a device token").add_argument("token_id", type=_token_id)
    args = parser.parse_args()
    if asyncio.run(_run(args)):
        parser.exit(1, "device token not found\n")


if __name__ == "__main__":
    main()
