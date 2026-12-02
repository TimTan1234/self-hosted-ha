"""Generate a devices.yaml draft from HA's area / device / entity registries (PLAN.md 5.3).

    python -m app.tools.gen_devices [--url URL] [--token TOKEN] [--out FILE] [--include-unassigned]

URL / token default to HA_URL / HA_TOKEN (env or .env). Output defaults to stdout.
"""

from __future__ import annotations

import argparse
import asyncio
import re
import sys
from typing import Any

import yaml

from app.core.capabilities import DOMAIN_TO_TYPE
from app.core.ha_client import HAClient

UNASSIGNED = "unassigned"


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_") or "x"


def build_devices_config(
    areas: list[dict[str, Any]],
    devices: list[dict[str, Any]],
    entities: list[dict[str, Any]],
    states: list[dict[str, Any]] | None = None,
    *,
    include_unassigned: bool = False,
    include_diagnostic: bool = False,
    skipped: dict[str, dict[str, int]] | None = None,
) -> dict[str, Any]:
    """Pure function: registry lists -> ``{"rooms": [...], "devices": {...}}``.

    Entities with ``entity_category`` diagnostic/config are skipped unless ``include_diagnostic``.
    If a ``skipped`` dict is passed it is filled as ``{reason: {domain: count}}``.
    """
    def skip(reason: str, domain: str) -> None:
        if skipped is not None:
            by_domain = skipped.setdefault(reason, {})
            by_domain[domain] = by_domain.get(domain, 0) + 1

    friendly = {s["entity_id"]: (s.get("attributes") or {}).get("friendly_name") for s in states or []}
    device_area = {d["id"]: d.get("area_id") for d in devices}
    area_names = {a["area_id"]: a.get("name") or a["area_id"] for a in areas}

    rooms_used: dict[str, str] = {}
    out_devices: dict[str, Any] = {}
    for ent in sorted(entities, key=lambda e: e["entity_id"]):
        eid = ent["entity_id"]
        domain = eid.split(".", 1)[0]
        dtype = DOMAIN_TO_TYPE.get(domain)
        if dtype is None:
            skip("no capability", domain)
            continue
        if ent.get("disabled_by") or ent.get("hidden_by"):
            skip("disabled/hidden", domain)
            continue
        if ent.get("entity_category") in ("diagnostic", "config") and not include_diagnostic:
            skip("diagnostic/config", domain)
            continue
        area_id = ent.get("area_id") or device_area.get(ent.get("device_id"))
        if area_id is None and not include_unassigned:
            skip("no area", domain)
            continue
        room = slugify(area_id) if area_id else UNASSIGNED
        rooms_used.setdefault(room, area_names.get(area_id, area_id) if area_id else "未分配")
        name = ent.get("name") or ent.get("original_name") or friendly.get(eid) or eid
        base = f"{room}.{slugify(eid.split('.', 1)[1])}"
        alias, n = base, 2
        while alias in out_devices:
            alias, n = f"{base}_{n}", n + 1
        out_devices[alias] = {"entity": eid, "name": name, "room": room, "type": dtype}

    rooms = [{"id": rid, "name": name, "order": i + 1} for i, (rid, name) in enumerate(rooms_used.items())]
    return {"rooms": rooms, "devices": out_devices}


def format_skipped(skipped: dict[str, dict[str, int]]) -> list[str]:
    return [
        f"{domain}: {n} skipped, {reason}"
        for reason, by_domain in skipped.items()
        for domain, n in sorted(by_domain.items())
    ]


async def fetch_and_build(
    url: str,
    token: str,
    *,
    include_unassigned: bool = False,
    include_diagnostic: bool = False,
    timeout: float = 15.0,
    skipped: dict[str, dict[str, int]] | None = None,
) -> dict[str, Any]:
    client = HAClient(url, token, store=None, call_timeout=timeout)
    await client.start()
    try:
        if not await client.wait_connected(timeout):
            raise SystemExit(f"could not connect to Home Assistant at {url}: {client.last_error}")
        areas = await client.send_command({"type": "config/area_registry/list"}, timeout)
        devices = await client.send_command({"type": "config/device_registry/list"}, timeout)
        entities = await client.send_command({"type": "config/entity_registry/list"}, timeout)
        states = await client.send_command({"type": "get_states"}, timeout)
    finally:
        await client.stop()
    return build_devices_config(
        areas,
        devices,
        entities,
        states,
        include_unassigned=include_unassigned,
        include_diagnostic=include_diagnostic,
        skipped=skipped,
    )


def main(argv: list[str] | None = None) -> int:
    from app.settings import Settings

    settings = Settings()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default=settings.ha_url)
    ap.add_argument("--token", default=settings.ha_token)
    ap.add_argument("--out", help="write to this file instead of stdout")
    ap.add_argument("--include-unassigned", action="store_true", help="also list entities that have no area")
    ap.add_argument("--include-diagnostic", action="store_true", help="keep entities with entity_category diagnostic/config")
    args = ap.parse_args(argv)
    if not args.token:
        ap.error("no token: pass --token or set HA_TOKEN")
    skipped: dict[str, dict[str, int]] = {}
    cfg = asyncio.run(
        fetch_and_build(
            args.url,
            args.token,
            include_unassigned=args.include_unassigned,
            include_diagnostic=args.include_diagnostic,
            skipped=skipped,
        )
    )
    for line in format_skipped(skipped):
        print(line, file=sys.stderr)
    text = "# Draft generated by app.tools.gen_devices - review, rename aliases, delete what you do not need.\n"
    text += yaml.safe_dump(cfg, allow_unicode=True, sort_keys=False)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text)
        print(f"wrote {args.out}: {len(cfg['devices'])} devices in {len(cfg['rooms'])} rooms", file=sys.stderr)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
