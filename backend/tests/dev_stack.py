"""Local dev stack: fake Home Assistant + the real backend, so the frontend can be developed
without a real HA.

    cd backend && .venv/bin/python tests/dev_stack.py [--port 8000] [--ha-port 8124] [--charger-port 8125]
                                                     [--no-simulate] [--memory-db]

Starts
* FakeHA on 127.0.0.1:<ha-port> (demo-like entities, see fake_ha.py). Simulation is on unless
  --no-simulate: outdoor temperature/humidity drift, the backyard motion sensor toggles.
  Covers move 10 points per second, as the real demo covers do.
* FakeCharger (fake_feyree.py) on 127.0.0.1:<charger-port>: the Feyree charger service. The backend
  gets FEYREE_URL/FEYREE_TOKEN for it, and the devices ``garage.charger`` (ev_charger) and
  ``garage.car`` (vehicle, room ``garage``) are added to a temp copy of config/devices.yaml.
  The repo files are not changed.
* the real backend (``create_app``, uvicorn) on 127.0.0.1:<port>, using ``../config`` and
  ``backend/data/dev.db`` (``:memory:`` with --memory-db). Frontend API token: ``dev-token``
  (user ``dev``), sent as ``Authorization: Bearer dev-token`` or ``?token=dev-token``.

On start it prints the URLs and the token. Ctrl+C stops both.

Useful URLs (backend):
  http://127.0.0.1:8000/health                    (no token)
  http://127.0.0.1:8000/api/devices               (token)
  http://127.0.0.1:8000/api/devices/outdoor.temp/history?hours=24
  ws://127.0.0.1:8000/ws?token=dev-token

Fake-HA control (curl, dev only). Mutating endpoints take query parameters, so use
``-X POST -G --data-urlencode`` for values with spaces or JSON:

  curl -X POST http://127.0.0.1:8124/_dev/drop                       # HA restart: backend reconnects
  curl -X POST -G --data-urlencode 'entity_id=binary_sensor.movement_backyard' \\
       --data-urlencode 'state=on' http://127.0.0.1:8124/_dev/set_state   # physical change
  curl -X POST -G --data-urlencode 'entity_id=light.bed_light' --data-urlencode 'state=on' \\
       --data-urlencode 'attrs={"brightness":40}' http://127.0.0.1:8124/_dev/set_state
  curl -X POST 'http://127.0.0.1:8124/_dev/fail_next_call?message=demo%20failure&times=1'
  curl -X POST 'http://127.0.0.1:8124/_dev/accepting?enabled=0'      # HA "down": handshakes get 503
  curl -X POST 'http://127.0.0.1:8124/_dev/accepting?enabled=1'
  curl http://127.0.0.1:8124/_dev/status

Fake-charger control (curl, dev only, JSON bodies, port 8125):

  curl -X POST -H 'Content-Type: application/json' -d '{"status":"charging","power_kw":3.6,"current_a":16}' \\
       http://127.0.0.1:8125/_dev/feyree/state          # push charger state (partial update)
  curl -X POST -H 'Content-Type: application/json' -d '{"reading":{"soc":70,"range_km":240,"charging":"charging"}}' \\
       http://127.0.0.1:8125/_dev/feyree/vehicle        # push vehicle state
  curl -X POST -H 'Content-Type: application/json' -d '{"status":429}' \\
       http://127.0.0.1:8125/_dev/feyree/fail_next      # next charger REST call answers 429 (times: 1 by default)
  curl -X POST http://127.0.0.1:8125/_dev/feyree/clear_failures
  curl -X POST http://127.0.0.1:8125/_dev/feyree/drop     # charger restart: backend reconnects
  curl -X POST -H 'Content-Type: application/json' -d '{"on":false}' \\
       http://127.0.0.1:8125/_dev/feyree/accepting      # charger down: handshakes get 403, devices offline
  curl http://127.0.0.1:8125/_dev/feyree/status         # state, vehicle, accepting, last 20 requests

The full list of endpoints is in the fake_ha.py module docstring.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import tempfile
from pathlib import Path
from typing import Any

import yaml

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_CONFIG_DIR = BACKEND_DIR.parent / "config"
DEV_DB_PATH = BACKEND_DIR / "data" / "dev.db"

DEV_NAME = "dev"
DEV_TOKEN = "dev-token"
DEFAULT_PORT = 8000
DEFAULT_HA_PORT = 8124
DEFAULT_CHARGER_PORT = 8125
COVER_STEP_SECONDS = 1.0

# Added to the repo devices.yaml for the dev stack only (repo file unchanged).
GARAGE_ROOM = {"id": "garage", "name": "车库", "icon": "mdi:garage", "order": 5}
GARAGE_DEVICES = {
    "garage.charger": {
        "entity": "ev_charger.feyree", "name": "充电桩", "room": "garage", "type": "ev_charger",
        "source": "feyree", "favorite": True,
    },
    "garage.car": {"entity": "vehicle.feyree", "name": "车辆", "room": "garage", "type": "vehicle", "source": "feyree"},
}

# Make ``app`` and the sibling test helpers importable when run as a script
# (sys.path[0] is then tests/, not backend/).
for _path in (str(BACKEND_DIR), str(Path(__file__).resolve().parent)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

import uvicorn  # noqa: E402
from fastapi import FastAPI, HTTPException  # noqa: E402

from app.main import create_app  # noqa: E402
from app.settings import Settings  # noqa: E402
from fake_feyree import CHARGER_TOKEN, FakeCharger  # noqa: E402
from fake_ha import VALID_TOKEN, FakeHA  # noqa: E402


def build_settings(
    ha_url: str, *, db_path: str | Path = ":memory:", config_dir: Path = REPO_CONFIG_DIR, **overrides: Any
) -> Settings:
    """Settings for the dev stack. Explicit values only: no .env, no settings.yaml overrides."""
    overrides.setdefault("automations_demo_rules", True)
    return Settings(
        _env_file=None,
        ha_url=ha_url,
        ha_token=VALID_TOKEN,
        api_tokens=f"{DEV_NAME}:{DEV_TOKEN}",
        config_dir=config_dir,
        db_path=str(db_path),
        log_level="INFO",
        log_json=False,
        **overrides,
    )


def build_app(
    ha_url: str, *, db_path: str | Path = ":memory:", config_dir: Path = REPO_CONFIG_DIR, **overrides: Any
) -> FastAPI:
    return create_app(build_settings(ha_url, db_path=db_path, config_dir=config_dir, **overrides))


def write_dev_devices(path: Path) -> None:
    """Repo devices.yaml plus the garage charger and car, written to ``path`` (the repo file is not touched)."""
    data = yaml.safe_load((REPO_CONFIG_DIR / "devices.yaml").read_text(encoding="utf-8"))
    data["rooms"].append(GARAGE_ROOM)
    data["devices"].update(GARAGE_DEVICES)
    path.write_text(yaml.safe_dump(data, allow_unicode=True, sort_keys=False), encoding="utf-8")


def add_charger_dev_routes(charger: FakeCharger) -> None:
    """``/_dev/feyree/*`` on the charger port: frontend test hooks, JSON bodies. Thin wrappers over FakeCharger."""
    app = charger.app

    @app.get("/_dev/feyree/status")
    async def status() -> dict[str, Any]:
        return {
            "state": charger.state, "vehicle": charger.vehicle, "accepting": charger.accepting,
            "requests": [f"{r.method} {r.path}" for r in charger.requests[-20:]],
        }

    @app.post("/_dev/feyree/state")
    async def push_state(body: dict[str, Any]) -> dict[str, str]:
        charger.push_state(**body)
        return {"result": "ok"}

    @app.post("/_dev/feyree/vehicle")
    async def push_vehicle(body: dict[str, Any]) -> dict[str, str]:
        charger.push_vehicle(**body)
        return {"result": "ok"}

    @app.post("/_dev/feyree/fail_next")
    async def fail_next(body: dict[str, Any]) -> dict[str, str]:
        """Next REST call (any path) answers ``status``; ``times`` default 1, ``null`` = until clear."""
        if "status" not in body:
            raise HTTPException(400, detail="status required")
        charger.fail_next(None, None, int(body["status"]), str(body.get("detail", "simulated")), times=body.get("times", 1))
        return {"result": "ok"}

    @app.post("/_dev/feyree/clear_failures")
    async def clear_failures() -> dict[str, str]:
        charger.clear_failures()
        return {"result": "ok"}

    @app.post("/_dev/feyree/drop")
    async def drop() -> dict[str, str]:
        charger.drop_ws()
        return {"result": "ok"}

    @app.post("/_dev/feyree/accepting")
    async def accepting(body: dict[str, Any]) -> dict[str, str]:
        """``{"on": false}``: refuse WebSocket handshakes (HTTP 403) and drop the open ones."""
        charger.accepting = bool(body["on"])
        if not charger.accepting:
            charger.drop_ws()
        return {"result": "ok"}


async def run(args: argparse.Namespace) -> None:
    fake = FakeHA(
        port=args.ha_port,
        simulate=not args.no_simulate,
        cover_step_seconds=COVER_STEP_SECONDS,
    )
    charger = FakeCharger()
    add_charger_dev_routes(charger)
    await fake.start()
    try:
        with tempfile.TemporaryDirectory(prefix="dev-stack-") as tmp:
            devices_file = Path(tmp) / "devices.yaml"
            write_dev_devices(devices_file)
            await charger.start(args.charger_port)
            try:
                db_path: str = ":memory:" if args.memory_db else str(DEV_DB_PATH)
                app = build_app(
                    fake.http_url, db_path=db_path, devices_file=devices_file,
                    feyree_url=charger.http_url, feyree_token=CHARGER_TOKEN,
                )
                server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=args.port, log_level="warning"))
                print_banner(args, fake, charger, db_path)
                await server.serve()
            finally:
                await charger.stop()
    finally:
        await fake.stop()
        print("dev stack stopped", flush=True)


def print_banner(args: argparse.Namespace, fake: FakeHA, charger: FakeCharger, db_path: str) -> None:
    backend = f"http://127.0.0.1:{args.port}"
    lines: list[str] = [
        "",
        "=== dev stack ===",
        f"backend        {backend}",
        f"  health       {backend}/health",
        f"  REST         {backend}/api/devices   (Authorization: Bearer {DEV_TOKEN})",
        f"  websocket    ws://127.0.0.1:{args.port}/ws?token={DEV_TOKEN}",
        f"  token        {DEV_TOKEN}   (user '{DEV_NAME}')",
        f"  database     {db_path}",
        f"fake HA        {fake.http_url}   (websocket {fake.url})",
        f"  simulate     {'on' if fake.simulate else 'off'}, covers move 10 points per {fake.cover_step_seconds:g}s",
        f"  dev control  {fake.http_url}/_dev/status  (see tests/dev_stack.py for POST /_dev/* examples)",
        f"fake charger   {charger.http_url}   (garage.charger, garage.car)",
        f"  dev control  {charger.http_url}/_dev/feyree/status  (POST /_dev/feyree/*, see tests/dev_stack.py)",
        "Ctrl+C to stop.",
        "",
    ]
    print("\n".join(lines), flush=True)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Fake HA + real backend for frontend development.")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="backend port (default 8000)")
    parser.add_argument("--ha-port", type=int, default=DEFAULT_HA_PORT, help="fake HA port (default 8124)")
    parser.add_argument("--charger-port", type=int, default=DEFAULT_CHARGER_PORT, help="fake Feyree charger port (default 8125)")
    parser.add_argument("--no-simulate", action="store_true", help="do not drift sensors / toggle motion")
    parser.add_argument("--memory-db", action="store_true", help="keep the activity log in memory")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    try:
        asyncio.run(run(args))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
