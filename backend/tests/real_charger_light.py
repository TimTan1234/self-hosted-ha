"""Light test against the REAL 7 kW Feyree charger (CLAUDE.md section 4). Not a pytest test.

    cd backend && REAL_CHARGER_CONFIRM=light-2026-12-02 timeout 300 .venv/bin/python tests/real_charger_light.py

The hub (FeyreeDriver + REST API) runs in-process and talks to the real charger. HA is FakeHA, so the
user's real HA is never touched. Writes: set_current (16 A, or 13 A if the original is 16) then restore;
set_duration_limit 1 h then restore. At most 10 write requests, at least 10 s apart, status must be idle
before each. Forbidden: start, stop, schedule, cancel_schedule, set_target_soc, DP/debug endpoints,
restart or config changes. Any failure aborts; the finally block restores the original values.
"""

from __future__ import annotations

import asyncio
import os
import secrets
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

import httpx

BACKEND_DIR = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
for _path in (str(BACKEND_DIR), str(TESTS_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from app.main import create_app  # noqa: E402
from app.settings import Settings  # noqa: E402
from fake_ha import VALID_TOKEN, FakeHA  # noqa: E402

CONFIRM = "light-2026-12-02"
CHARGER_URL = "https://nas-1.tail07027b.ts.net"
ALIAS = "garage.charger"
ENTITY = "ev_charger.feyree"
API_NAME = "real-light-test"
MAX_WRITES = 10
GAP_S = 10.0
RATE_RETRY_S = 15.0
VERIFY_S = 30.0
HUB_TIMEOUT_S = 40.0  # control calls go through the real charger

DEVICES_YAML = """\
rooms:
  - id: garage
    name: Garage
    order: 1
devices:
  garage.charger:
    entity: ev_charger.feyree
    name: Charger
    room: garage
    type: ev_charger
    source: feyree
  garage.car:
    entity: vehicle.feyree
    name: Car
    room: garage
    type: vehicle
    source: feyree
"""


class Abort(Exception):
    """Stop the run. The finally block restores the original values."""


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


async def wait_for(pred: Callable[[], Any], timeout: float, what: str) -> None:
    deadline = time.monotonic() + timeout
    while not pred():
        if time.monotonic() > deadline:
            raise Abort(f"timed out after {timeout:g} s: {what}")
        await asyncio.sleep(0.05)


class Runner:
    def __init__(self, hub: httpx.AsyncClient, app: Any, t_start: float) -> None:
        self.hub = hub
        self.svc = app.state.services
        self.t_start = t_start
        self.direct = httpx.AsyncClient(base_url=CHARGER_URL, timeout=30.0)
        self.updates: list[tuple[float, dict[str, Any]]] = []  # hub device_update for ALIAS
        self.origins: list[str | None] = []  # origin of each charger state_changed
        self.svc.bus.subscribe("device_update", self._on_update)
        self.svc.bus.subscribe("state_changed", self._on_state)
        self.writes = 0
        self.last_write: float | None = None
        self.orig_current: int | None = None
        self.orig_duration: int | None = None
        self.target_current: int | None = None

    # ------------------------------------------------------------------ events
    def _on_update(self, p: dict[str, Any]) -> None:
        if p["alias"] == ALIAS:
            self.updates.append((time.monotonic(), p["state"]))

    def _on_state(self, p: dict[str, Any]) -> None:
        if p["entity_id"] == ENTITY and p["new_state"] is not None:
            self.origins.append(p["origin"])

    def first_update(self, t0: float, pred: Callable[[dict[str, Any]], bool]) -> float | None:
        for t, st in self.updates:
            if t >= t0 and pred(st):
                return t
        return None

    # ------------------------------------------------------------------ reads
    async def hub_dev(self) -> dict[str, Any]:
        r = await self.hub.get("/api/devices", timeout=10.0)
        r.raise_for_status()
        return r.json()[ALIAS]

    async def direct_state(self) -> dict[str, Any]:
        r = await self.direct.get("/api/state")
        r.raise_for_status()
        st = r.json()["state"]
        return {
            "status": st.get("status"),
            "connected": st.get("connected"),
            "current_limit_a": st.get("current_limit_a"),
            "duration_limit_hours": (st.get("device_info") or {}).get("duration_limit_hours"),
        }

    async def check_idle(self) -> tuple[dict[str, Any], dict[str, Any]]:
        hub, d = await self.hub_dev(), await self.direct_state()
        if hub.get("available") is not True or hub.get("status") != "idle" or d["status"] != "idle" or d["connected"] is not True:
            raise Abort(
                f"charger not idle/available: hub available={hub.get('available')} status={hub.get('status')}, "
                f"direct status={d['status']} connected={d['connected']}"
            )
        return hub, d

    # ------------------------------------------------------------------ writes
    async def write(self, action: str, params: dict[str, Any]) -> float:
        """One write request: gap, idle re-check, budget; one retry after 429. Returns POST start (monotonic)."""
        for attempt in (1, 2):
            if self.last_write is not None:
                pause = GAP_S - (time.monotonic() - self.last_write)
                if pause > 0:
                    await asyncio.sleep(pause)
            await self.check_idle()
            if self.writes >= MAX_WRITES:
                raise Abort("write budget (10) exhausted")
            self.writes += 1
            t0 = self.last_write = time.monotonic()
            resp = await self.hub.post(f"/api/devices/{ALIAS}/actions/{action}", json=params, timeout=HUB_TIMEOUT_S)
            try:
                body = resp.json()
            except ValueError:
                body = {"ok": False, "error": "non_json", "message": resp.text[:200]}
            log(
                f"write {self.writes}: {action} {params} -> HTTP {resp.status_code} ok={body.get('ok')} "
                f"error={body.get('error')} message={body.get('message')} "
                f"post_ms={(time.monotonic() - t0) * 1000:.0f}"
            )
            if resp.status_code == 429 and attempt == 1:
                log(f"rate_limited: wait {RATE_RETRY_S:g} s, retry once")
                await asyncio.sleep(RATE_RETRY_S)
                continue
            if not body.get("ok"):
                raise Abort(f"{action} failed: {body.get('error')}")
            return t0

    async def direct_until(self, t0: float, pred: Callable[[dict[str, Any]], bool], what: str) -> tuple[dict[str, Any], float]:
        while True:
            d = await self.direct_state()
            if pred(d):
                return d, time.monotonic() - t0
            if time.monotonic() - t0 > VERIFY_S:
                raise Abort(f"charger did not show {what} within {VERIFY_S:g} s")
            await asyncio.sleep(2.0)

    async def set_current_verified(self, value: int) -> None:
        def pred(st: dict[str, Any]) -> bool:
            return st.get("current_limit_a") == value

        t0 = await self.write("set_current", {"current_a": value})
        await wait_for(lambda: self.first_update(t0, pred) is not None, VERIFY_S, f"hub current_limit_a={value}")
        hub_s = self.first_update(t0, pred) - t0
        d, direct_s = await self.direct_until(t0, lambda d: d["current_limit_a"] == value, f"current_limit_a={value}")
        log(f"verify current_limit_a={value}: hub device_update +{hub_s:.2f} s, direct GET match +{direct_s:.2f} s (from POST)")

    async def set_duration_verified(self, hours: int) -> None:
        t0 = await self.write("set_duration_limit", {"hours": hours})
        d, direct_s = await self.direct_until(t0, lambda d: d["duration_limit_hours"] == hours, f"duration_limit_hours={hours}")
        hub = await self.hub_dev()
        log(
            f"verify duration_limit_hours={hours}: direct GET match +{direct_s:.2f} s (from POST); "
            f"hub field={hub.get('duration_limit_hours', 'not exposed')}"
        )

    # ------------------------------------------------------------------ phases
    async def startup(self) -> None:
        store = self.svc.store
        await wait_for(lambda: store.synced and store.ha_connected, VERIFY_S, "HA sync (FakeHA)")
        at_sync = store.device_state(ALIAS) or {}
        log(f"startup: at HA sync hub available={at_sync.get('available')} status={at_sync.get('status')}")
        await wait_for(lambda: bool(self.updates), VERIFY_S, "first charger device_update")
        t, st = self.updates[0]
        log(
            f"startup: first device_update at +{t - self.t_start:.2f} s (run start), "
            f"available={st.get('available')} status={st.get('status')}"
        )

    async def preconditions(self) -> None:
        deadline = time.monotonic() + VERIFY_S
        while (await self.hub_dev()).get("available") is not True:
            if time.monotonic() > deadline:
                raise Abort("hub device not available within 30 s")
            await asyncio.sleep(0.5)
        hub, d = await self.check_idle()
        if hub.get("current_limit_a") != d["current_limit_a"]:
            raise Abort(f"hub current_limit_a={hub.get('current_limit_a')} != charger {d['current_limit_a']}")
        if d["current_limit_a"] is None or d["duration_limit_hours"] is None:
            raise Abort("charger state lacks current_limit_a or duration_limit_hours")
        self.orig_current = d["current_limit_a"]
        self.orig_duration = d["duration_limit_hours"]
        self.target_current = 13 if self.orig_current == 16 else 16
        log(
            f"precondition ok: available=True status=idle connected=True "
            f"current_limit_a={self.orig_current} duration_limit_hours={self.orig_duration} "
            f"(hub duration field: {'present' if 'duration_limit_hours' in hub else 'not exposed'})"
        )

    async def writes_phase(self) -> None:
        await self.set_current_verified(self.target_current)
        await self.set_current_verified(self.orig_current)
        await self.set_duration_verified(1)
        await self.set_duration_verified(self.orig_duration)

    async def restore(self) -> None:
        if self.orig_current is None:
            return  # preconditions failed: no write was made
        d = await self.direct_state()
        if d["current_limit_a"] != self.orig_current:
            log(f"restore: current_limit_a {d['current_limit_a']} -> {self.orig_current}")
            await self.set_current_verified(self.orig_current)
        d = await self.direct_state()
        if d["duration_limit_hours"] != self.orig_duration:
            log(f"restore: duration_limit_hours {d['duration_limit_hours']} -> {self.orig_duration}")
            await self.set_duration_verified(self.orig_duration)

    async def report(self, failed: bool) -> bool:
        d = await self.direct_state()
        hub_cur = (await self.hub_dev()).get("current_limit_a")
        for _ in range(20):  # hub may lag the charger by a moment
            if hub_cur == self.orig_current:
                break
            await asyncio.sleep(0.5)
            hub_cur = (await self.hub_dev()).get("current_limit_a")
        equal = (
            self.orig_current is not None
            and d["current_limit_a"] == self.orig_current
            and hub_cur == self.orig_current
            and d["duration_limit_hours"] == self.orig_duration
        )
        log("FINAL original vs final:")
        log(f"  current_limit_a       original={self.orig_current}  hub={hub_cur}  charger={d['current_limit_a']}")
        log(f"  duration_limit_hours  original={self.orig_duration}  charger={d['duration_limit_hours']}")
        log(f"  writes sent: {self.writes}/{MAX_WRITES}")

        acts = await self.hub.get("/api/activity", params={"limit": 200}, timeout=10.0)
        acts.raise_for_status()
        mine = [a for a in acts.json() if a["alias"] == ALIAS and a["action"] in ("set_current", "set_duration_limit")]
        for a in reversed(mine):
            log(f"activity: {a['action']} source={a['source']} ok={a['ok']} error={a['error']} latency_ms={a['latency_ms']}")
        origin_ok = bool(mine) and all(a["source"] == f"user:{API_NAME}" for a in mine)
        log(f"activity source check (user:{API_NAME}): {'OK' if origin_ok else 'FAIL'}")
        log(f"charger state_changed origins: {sorted({str(o) for o in self.origins})}")

        final_ok = equal and not failed
        log(f"final == original: {'YES' if equal else 'NO'}; run {'PASSED' if final_ok and origin_ok else 'FAILED'}")
        return final_ok and origin_ok


async def run(app: Any, token: str) -> int:
    t_start = time.monotonic()
    failed = False
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://hub",
            headers={"Authorization": f"Bearer {token}"}, timeout=HUB_TIMEOUT_S,
        ) as hub:
            r = Runner(hub, app, t_start)
            try:
                await r.startup()
                await r.preconditions()
                await r.writes_phase()
            except Exception as exc:  # noqa: BLE001 - report, then restore
                failed = True
                log(f"ERROR: {type(exc).__name__}: {exc}")
            finally:
                try:
                    await r.restore()
                except Exception as exc:  # noqa: BLE001
                    failed = True
                    log(f"RESTORE FAILED: {type(exc).__name__}: {exc}")
                ok = await r.report(failed)
                await r.direct.aclose()
    return 0 if ok else 1


async def main() -> int:
    if os.environ.get("REAL_CHARGER_CONFIRM") != CONFIRM:
        print(f"refused: set REAL_CHARGER_CONFIRM={CONFIRM} to run", flush=True)
        return 2
    token = secrets.token_urlsafe(32)  # local static API token, memory only, never printed
    fake = FakeHA()
    await fake.start()
    try:
        with tempfile.TemporaryDirectory(prefix="real-charger-light-") as tmp:
            cfg = Path(tmp) / "config"
            cfg.mkdir()
            (cfg / "devices.yaml").write_text(DEVICES_YAML, encoding="utf-8")
            (cfg / "scenes.yaml").write_text("scenes: []\n", encoding="utf-8")
            app = create_app(
                Settings(
                    _env_file=None, ha_url=fake.http_url, ha_token=VALID_TOKEN, config_dir=cfg,
                    db_path=":memory:", api_tokens=f"{API_NAME}:{token}",
                    feyree_url=CHARGER_URL, feyree_token="", feyree_call_timeout=HUB_TIMEOUT_S,
                    log_level="WARNING", log_json=False,
                )
            )
            return await run(app, token)
    finally:
        await fake.stop()


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
