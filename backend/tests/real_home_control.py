"""CONTROL of three approved lights on the user's real Home Assistant (192.168.3.34).

Approved by the user on 2026-12-02 (see CLAUDE.md, section 4). This is the ONLY place in the repo
that sends a service call to the home instance, and it can only touch ALLOWLIST below:

  light.yeelight_colore_0x25162221   light (color_temp / hs / rgb)
  light.smart_light_strip            light (color_temp / hs)
  light.moes_matter_switch_light_1   light (on/off only)

switch.feyree_4_3_switch is the user's 7 kW EV charger (Tuya). It was removed from the allowlist
and is on the DENYLIST below: it must never be controlled from this code.

Fans are read-only here (their actions are listed from supported_features, nothing is sent).

What it does, in order:
  1. read-only: record the ORIGINAL state of the three entities (on/off, brightness, color_temp,
     hs, rgb) into ../.dev-ha/real_home_original.json (mode 600) BEFORE anything is changed
  2. starts the real backend in-process (uvicorn, 127.0.0.1:8765) with a temporary devices.yaml
     that contains ONLY the three allowlisted entities, so the backend cannot address anything else
  3. per device, spaced >= 1.2 s apart: 6 toggles over REST, 2 toggles over the WebSocket action
     path, and for the two color lights set_brightness and set_color_temp (<= 10 commands each)
  4. checks: latency (client RTT, WS RTT and the backend->HA latency_ms from the activity log),
     origin "user:dev" on the bus and in the activity log
  5. RESTORE: any allowlisted entity that is on is turned off; then every field is compared with the
     original and the result is written to ../.dev-ha/real_home_control_report.json (mode 600)

Refuses to run unless both are true:
  * --url is exactly http://192.168.3.34:8123
  * env HA_HOME_CONTROL_CONFIRM equals CONFIRM_PHRASE

    cd backend && HA_HOME_CONTROL_CONFIRM=approved-3-lights-2026-12-02 \\
        .venv/bin/python tests/real_home_control.py --url http://192.168.3.34:8123

The module is not collected by pytest (no test_ prefix); the guard rules are unit-tested in
tests/test_home_guard.py without any network access.
"""

from __future__ import annotations

import argparse
import asyncio
import re
import json
import os
import statistics
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import httpx
import yaml
from websockets.asyncio.client import connect

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parent
REPO = BACKEND.parent
sys.path.insert(0, str(BACKEND))

from app.core.capabilities import FanCapability  # noqa: E402
from app.core.mapper import DeviceMapper  # noqa: E402
from app.core.state_store import EntityState  # noqa: E402

HOME_URL = "http://192.168.3.34:8123"
CONFIRM_PHRASE = "approved-3-lights-2026-12-02"
TOKEN_FILE = REPO / ".dev-ha" / "real_token"
ORIGINAL_FILE = REPO / ".dev-ha" / "real_home_original.json"
REPORT_FILE = REPO / ".dev-ha" / "real_home_control_report.json"
BACKEND_PORT = 8765
SPACING_S = 1.2
TIMEOUT = 15.0

#: The explicit allowlist. Nothing outside this mapping is ever sent a command.
ALLOWLIST: dict[str, dict[str, str]] = {
    "home.yeelight_colore": {"entity": "light.yeelight_colore_0x25162221", "type": "light", "color": "yes"},
    "home.light_strip": {"entity": "light.smart_light_strip", "type": "light", "color": "yes"},
    "home.moes_light": {"entity": "light.moes_matter_switch_light_1", "type": "light", "color": "no"},
}
ALLOWED_ENTITIES = frozenset(v["entity"] for v in ALLOWLIST.values())

#: Hard denylist, checked BEFORE the allowlist, so it holds even if someone adds an entry later.
#: Matches the 7 kW EV charger (feyree / Tuya switch) and anything charger- or EV-related.
DENYLIST_PATTERNS: tuple[str, ...] = (
    r"feyree",  # the user's 7 kW EV charger
    r"charg",  # charger, charging, recharge
    r"evse",  # EV supply equipment
    r"wallbox",
    r"vehicle",
    r"(?:^|[._])ev(?:[._]|$)",  # an "ev" word: switch.ev_socket, sensor.car_ev_power
)
_DENY_RE = tuple(re.compile(p, re.IGNORECASE) for p in DENYLIST_PATTERNS)


class NotAllowed(PermissionError):
    pass


def denied_reason(entity_id: str) -> str | None:
    """The denylist pattern that matches ``entity_id`` (or None)."""
    for pattern, rx in zip(DENYLIST_PATTERNS, _DENY_RE):
        if rx.search(entity_id):
            return pattern
    return None


def _assert_allowlist_is_not_denied() -> None:
    """Import-time guard: a denied entity in ALLOWLIST makes this module refuse to load."""
    for spec in ALLOWLIST.values():
        pattern = denied_reason(spec["entity"])
        if pattern is not None:
            raise RuntimeError(f"{spec['entity']!r} matches the control denylist ({pattern!r})")


_assert_allowlist_is_not_denied()


def require_allowed(entity_id: str) -> None:
    """Raises unless ``entity_id`` is allowlisted and not denylisted. Called before every send."""
    pattern = denied_reason(entity_id)
    if pattern is not None:
        raise NotAllowed(f"{entity_id!r} is denylisted (matches {pattern!r}); it is never controlled")
    if entity_id not in ALLOWED_ENTITIES:
        raise NotAllowed(f"{entity_id!r} is not on the real-home control allowlist")


def check_home_url(url: str) -> None:
    if url.rstrip("/") != HOME_URL:
        raise NotAllowed(f"control is only allowed against {HOME_URL}, not {url!r}")


def check_confirmation(value: str | None) -> None:
    if value != CONFIRM_PHRASE:
        raise NotAllowed("set HA_HOME_CONTROL_CONFIRM to the approval phrase to run real-home control")


def build_home_config(root: Path) -> Path:
    """A temporary config folder whose devices.yaml holds ONLY the allowlisted entities."""
    cfg = root / "config"
    cfg.mkdir(parents=True, exist_ok=True)
    devices = {}
    for alias, spec in ALLOWLIST.items():
        require_allowed(spec["entity"])
        devices[alias] = {"entity": spec["entity"], "name": alias, "room": "home", "type": spec["type"]}
    (cfg / "devices.yaml").write_text(
        "# TEMPORARY: control allowlist only (built by tests/real_home_control.py)\n"
        + yaml.safe_dump({"rooms": [{"id": "home", "name": "Home", "order": 1}], "devices": devices},
                         allow_unicode=True, sort_keys=False),
        encoding="utf-8",
    )
    (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
    # the backend can only address what the mapping contains
    mapper = DeviceMapper.from_file(cfg / "devices.yaml")
    assert set(mapper.entity_ids()) == set(ALLOWED_ENTITIES), mapper.entity_ids()
    return cfg


def snapshot_fields(st: dict[str, Any]) -> dict[str, Any]:
    a = st.get("attributes", {})
    return {
        "state": st.get("state"),
        "brightness": a.get("brightness"),
        "color_temp_kelvin": a.get("color_temp_kelvin"),
        "hs_color": a.get("hs_color"),
        "rgb_color": a.get("rgb_color"),
        "color_mode": a.get("color_mode"),
        "supported_color_modes": a.get("supported_color_modes"),
        "supported_features": a.get("supported_features"),
    }


def percentile(values: list[float], p: float) -> float:
    ordered = sorted(values)
    return ordered[int(round(p * (len(ordered) - 1)))]


def latency_stats(values: list[float]) -> dict[str, float | int]:
    if not values:
        return {"n": 0}
    return {"n": len(values), "p50_ms": round(statistics.median(values), 1),
            "p95_ms": round(percentile(values, 0.95), 1), "max_ms": round(max(values), 1)}


class HomeWs:
    """A WebSocket to HA used for reads and for the restore (every send goes through require_allowed)."""

    def __init__(self, ws: Any) -> None:
        self.ws = ws
        self._id = 0

    @classmethod
    async def open(cls, token: str) -> "HomeWs":
        ws = await connect("ws://192.168.3.34:8123/api/websocket", open_timeout=TIMEOUT, ping_interval=None)
        await asyncio.wait_for(ws.recv(), TIMEOUT)
        await ws.send(json.dumps({"type": "auth", "access_token": token}))
        reply = json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))
        if reply["type"] != "auth_ok":
            await ws.close()
            raise RuntimeError(f"HA auth failed: {reply.get('type')}")
        return cls(ws)

    async def command(self, payload: dict[str, Any]) -> dict[str, Any]:
        self._id += 1
        mid = self._id
        await self.ws.send(json.dumps({"id": mid, **payload}))
        while True:
            msg = json.loads(await asyncio.wait_for(self.ws.recv(), TIMEOUT))
            if msg.get("id") == mid and msg.get("type") == "result":
                return msg

    async def get_states(self) -> list[dict[str, Any]]:
        msg = await self.command({"type": "get_states"})
        assert msg["success"], msg
        return msg["result"]

    async def service(self, domain: str, service: str, entity_id: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
        require_allowed(entity_id)  # every restore call is checked too
        return await self.command({"type": "call_service", "domain": domain, "service": service,
                                   "target": {"entity_id": entity_id}, "service_data": data or {}})

    async def close(self) -> None:
        await self.ws.close()


def read_only_fans(states: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Fans are not controlled: list the actions the backend would offer, from supported_features."""
    out = []
    for st in sorted(states, key=lambda s: s["entity_id"]):
        if not st["entity_id"].startswith("fan."):
            continue
        raw = EntityState(st["entity_id"], st["state"], dict(st.get("attributes") or {}))
        feats = (st.get("attributes") or {}).get("supported_features")
        out.append({
            "entity_id": st["entity_id"],
            "state": st["state"],
            "supported_features": feats,
            "offered_actions": list(FanCapability().actions_for(raw, {})),
        })
    return out


async def wait_ha_state(home: HomeWs, entity_id: str, check, what: str, timeout: float = TIMEOUT) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while True:
        st = next(s for s in await home.get_states() if s["entity_id"] == entity_id)
        if check(st):
            return st
        assert time.monotonic() < deadline, f"{entity_id}: {what} not reached (state {st['state']})"
        await asyncio.sleep(0.3)


async def run(url: str, token: str, args: argparse.Namespace) -> dict[str, Any]:
    check_home_url(url)
    check_confirmation(os.environ.get("HA_HOME_CONTROL_CONFIRM"))

    home = await HomeWs.open(token)
    try:
        states = await home.get_states()
        by_entity = {s["entity_id"]: s for s in states}

        # 1. originals, before anything is sent
        originals = {alias: {"entity": spec["entity"], **snapshot_fields(by_entity[spec["entity"]])}
                     for alias, spec in ALLOWLIST.items()}
        ORIGINAL_FILE.write_text(json.dumps(originals, ensure_ascii=False, indent=1), encoding="utf-8")
        os.chmod(ORIGINAL_FILE, 0o600)
        fans = read_only_fans(states)
        print("originals recorded:", ORIGINAL_FILE.name)
        for alias, o in originals.items():
            print(f"  {alias:22} {o['entity']:34} state={o['state']} brightness={o['brightness']} "
                  f"color_temp={o['color_temp_kelvin']} hs={o['hs_color']} rgb={o['rgb_color']}")
        print("fans (read only, nothing sent):")
        for f in fans:
            print(f"  {f['entity_id']:52} features={f['supported_features']} offered={f['offered_actions']}")

        # 2. the real backend, limited to the allowlist
        import uvicorn
        from app.main import create_app
        from app.settings import Settings

        tmp = Path(tempfile.mkdtemp(prefix="home-control-"))
        cfg = build_home_config(tmp)
        app = create_app(Settings(_env_file=None, ha_url=url, ha_token=token, config_dir=cfg, db_path=":memory:",
                                  api_tokens="dev:dev-token", log_json=False, log_level="WARNING",
                                  ha_connect_timeout=TIMEOUT))
        bus_events: list[dict[str, Any]] = []
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=BACKEND_PORT, log_level="warning"))
        serve = asyncio.create_task(server.serve())
        try:
            deadline = time.monotonic() + TIMEOUT
            while not server.started:
                assert time.monotonic() < deadline, "backend did not start"
                await asyncio.sleep(0.1)
            services = app.state.services
            services.bus.subscribe("state_changed", lambda p: bus_events.append(
                {"entity_id": p["entity_id"], "origin": p["origin"], "state": p["new_state"].state if p["new_state"] else None,
                 "context_id": p["context_id"]}))
            deadline = time.monotonic() + TIMEOUT
            while not (services.store.synced and services.store.ha_connected):
                assert time.monotonic() < deadline, "backend did not sync with HA"
                await asyncio.sleep(0.1)

            base = f"http://127.0.0.1:{BACKEND_PORT}"
            headers = {"Authorization": "Bearer dev-token"}
            rest_ms: dict[str, list[float]] = {}
            ws_ms: dict[str, list[float]] = {}
            results: dict[str, list[dict[str, Any]]] = {}
            async with httpx.AsyncClient(base_url=base, timeout=TIMEOUT, trust_env=False) as http:
                async with connect(f"ws://127.0.0.1:{BACKEND_PORT}/ws?token=dev-token", open_timeout=TIMEOUT,
                                   ping_interval=None) as ws:
                    await asyncio.wait_for(ws.recv(), TIMEOUT)  # snapshot

                    async def rest(alias: str, action: str, body: dict[str, Any] | None = None) -> None:
                        require_allowed(ALLOWLIST[alias]["entity"])
                        t0 = time.perf_counter()
                        r = await http.post(f"/api/devices/{alias}/actions/{action}", json=body, headers=headers)
                        ms = (time.perf_counter() - t0) * 1000
                        assert r.status_code == 200 and r.json()["ok"] is True, (alias, action, r.text)
                        results.setdefault(alias, []).append({"path": "rest", "action": action, "ms": round(ms, 1)})
                        rest_ms.setdefault(alias, []).append(ms)
                        await asyncio.sleep(SPACING_S)

                    async def ws_toggle(alias: str, i: int) -> None:
                        require_allowed(ALLOWLIST[alias]["entity"])
                        rid = f"{alias}-{i}"
                        t0 = time.perf_counter()
                        await ws.send(json.dumps({"type": "action", "request_id": rid, "alias": alias,
                                                  "action": "toggle", "params": {}}))
                        while True:
                            msg = json.loads(await asyncio.wait_for(ws.recv(), TIMEOUT))
                            if msg.get("type") == "action_result" and msg.get("request_id") == rid:
                                break
                        ms = (time.perf_counter() - t0) * 1000
                        assert msg["ok"] is True, msg
                        results.setdefault(alias, []).append({"path": "ws", "action": "toggle", "ms": round(ms, 1)})
                        ws_ms.setdefault(alias, []).append(ms)
                        await asyncio.sleep(SPACING_S)

                    for alias, spec in ALLOWLIST.items():
                        for _ in range(args.toggles_rest):
                            await rest(alias, "toggle")
                        if spec["color"] == "yes":
                            await rest(alias, "set_brightness", {"brightness": 40})
                            await rest(alias, "set_color_temp", {"color_temp_k": 3500})
                        for i in range(args.toggles_ws):
                            await ws_toggle(alias, i)

                # activity log: origin and backend->HA latency
                activity = (await http.get("/api/activity", params={"limit": 500}, headers=headers)).json()
            ours = [a for a in activity if a.get("source") == "user:dev"]
            backend_ha_ms: dict[str, list[float]] = {}
            for a in ours:
                if a.get("latency_ms") is not None and a.get("ok"):
                    backend_ha_ms.setdefault(a["alias"], []).append(a["latency_ms"])
        finally:
            server.should_exit = True
            await asyncio.wait_for(serve, TIMEOUT)

        # 3. restore: turn off what is on (allowlisted only), then compare every field
        restore_log: list[dict[str, Any]] = []
        for alias, o in originals.items():
            entity = o["entity"]
            current = next(s for s in await home.get_states() if s["entity_id"] == entity)
            if o["state"] == "off" and current["state"] == "on":
                await home.service(ALLOWLIST[alias]["type"], "turn_off", entity)
                restore_log.append({"alias": alias, "action": "turn_off"})
            elif o["state"] == "on":
                raise RuntimeError("original state was on: restore logic for 'on' is not needed for these entities")
        for alias, o in originals.items():
            await wait_ha_state(home, o["entity"], lambda s: s["state"] == o["state"], "restored state")
        final_states = {s["entity_id"]: s for s in await home.get_states()}
        restored: dict[str, dict[str, Any]] = {}
        mismatches: list[dict[str, Any]] = []
        for alias, o in originals.items():
            now = snapshot_fields(final_states[o["entity"]])
            before = {k: o[k] for k in now}
            restored[alias] = {"original": before, "now": now, "exact": now == before}
            if now != before:
                mismatches.append({"alias": alias, "original": before, "now": now})
    finally:
        await home.close()

    # origin on the bus: our backend calls must carry user:dev; restore calls (direct) carry None
    per_entity_origin: dict[str, dict[str, int]] = {}
    for ev in bus_events:
        counts = per_entity_origin.setdefault(ev["entity_id"], {})
        key = ev["origin"] or "None"
        counts[key] = counts.get(key, 0) + 1

    report = {
        "generated_for": "real home control (approved 3 lights)",
        "allowlist": ALLOWLIST,
        "originals": originals,
        "fans_read_only": fans,
        "toggles_rest_per_device": args.toggles_rest,
        "toggles_ws_per_device": args.toggles_ws,
        "commands_per_device": {alias: len(results.get(alias, [])) for alias in ALLOWLIST},
        "latency_client_rest_ms": {alias: latency_stats(v) for alias, v in rest_ms.items()},
        "latency_client_ws_ms": {alias: latency_stats(v) for alias, v in ws_ms.items()},
        "latency_backend_to_ha_ms_activity": {alias: latency_stats(v) for alias, v in backend_ha_ms.items()},
        "latency_all_rest_ms": latency_stats([x for v in rest_ms.values() for x in v]),
        "latency_all_ws_ms": latency_stats([x for v in ws_ms.values() for x in v]),
        "latency_all_backend_to_ha_ms": latency_stats([x for v in backend_ha_ms.values() for x in v]),
        "activity_user_dev_entries": len(ours),
        "bus_origin_counts_by_entity": per_entity_origin,
        "restore_actions": restore_log,
        "restored": restored,
        "restore_exact_for_all": not mismatches,
        "mismatches": mismatches,
    }
    REPORT_FILE.write_text(json.dumps(report, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    os.chmod(REPORT_FILE, 0o600)
    return report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", required=True)
    parser.add_argument("--toggles-rest", type=int, default=6)
    parser.add_argument("--toggles-ws", type=int, default=2)
    args = parser.parse_args(argv)
    if args.toggles_rest + args.toggles_ws > 8:
        parser.error("at most 8 toggles per device (plus 2 color operations on the color lights)")
    token = os.environ.get("HA_REAL_TOKEN") or TOKEN_FILE.read_text(encoding="utf-8").strip()
    report = asyncio.run(run(args.url, token, args))
    print("commands per device:", report["commands_per_device"])
    print("latency client REST:", report["latency_all_rest_ms"])
    print("latency client WS:  ", report["latency_all_ws_ms"])
    print("latency backend->HA:", report["latency_all_backend_to_ha_ms"])
    print("activity entries with user:dev:", report["activity_user_dev_entries"])
    print("bus origins:", report["bus_origin_counts_by_entity"])
    print("restore exact for all three:", report["restore_exact_for_all"], report["mismatches"])
    return 0 if report["restore_exact_for_all"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
