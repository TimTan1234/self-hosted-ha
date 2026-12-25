"""Feyree EV charger driver (PLAN.md Phase 3.5, option A).

The charger runs as its own service (/workspace/feyree-ev-charger) and keeps all charging rules
(relay debounce, single device connection, auto-stop at target SoC, billing). This driver

* subscribes to its ``/ws`` (``snapshot`` / ``state`` / ``vehicle`` / ``log`` events) and publishes the
  data into the shared StateStore as two entities per device type (``ev_charger.*``, ``vehicle.*``),
* sends control over REST with the service token,
* reconnects with exponential backoff and marks its entities ``unavailable`` while disconnected.

Origin: every call gets its own stamp (synthetic context id recorded in the shared OriginTracker).
``state``/``vehicle`` events of the target entity arriving while exactly ONE stamp is live (call in flight or
``STAMP_GRACE_S`` after it answered) carry that id, so ``state_changed.origin`` is ``user:``/``rule:`` as for HA.
With zero or several live stamps, and for snapshots / disconnects, the event is unattributed (origin None).
A failed call only drops its own stamp.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import random
import time
import uuid
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, urlsplit

import httpx
from websockets.asyncio.client import connect

from app.core.ha_client import ServiceResult
from app.core.mapper import DeviceMapper
from app.core.state_store import StateStore
from app.drivers.base import DriverError

log = logging.getLogger(__name__)

STAMP_GRACE_S = 2.0
SNAPSHOT_TIMEOUT_S = 10.0  # connected but no snapshot within this: drop and back off
HEALTHY_AFTER_S = 30.0  # backoff resets only after a session stayed up this long
CHARGER_ATTRS = (
    "power_kw", "voltage_v", "current_a", "temperature_c", "session_energy_kwh", "total_energy_kwh",
    "charge_duration_s", "current_limit_a", "schedule", "faults", "warnings",
)

@dataclass
class _Stamp:
    ctx: str
    expires: float  # monotonic; inf while the call is in flight


#: (domain, service) -> (HTTP method, path, body builder)
ROUTES: dict[tuple[str, str], tuple[str, str, Any]] = {
    ("ev_charger", "start"): ("POST", "/api/charge/start", lambda d: None),
    ("ev_charger", "stop"): ("POST", "/api/charge/stop", lambda d: None),
    ("ev_charger", "set_current"): ("POST", "/api/charge/current", lambda d: {"amps": d["current_a"]}),
    ("ev_charger", "schedule"): ("POST", "/api/charge/schedule", lambda d: {"delay_minutes": d["delay_minutes"]}),
    ("ev_charger", "cancel_schedule"): ("DELETE", "/api/charge/schedule", lambda d: None),
    ("ev_charger", "set_duration_limit"): ("POST", "/api/charge/duration-limit", lambda d: {"hours": d["hours"]}),
    ("vehicle", "set_target_soc"): ("PUT", "/api/vehicle/target", lambda d: {"target_soc": d["target_soc"]}),
}


class FeyreeDriver:
    def __init__(
        self,
        url: str,
        token: str,
        store: StateStore,
        mapper: DeviceMapper,
        *,
        call_timeout: float = 8.0,
        backoff_base: float = 1.0,
        backoff_max: float = 60.0,
        connect_timeout: float = 10.0,
    ) -> None:
        self.base_url = url.strip().rstrip("/")
        self.token = token
        self.store = store
        self.call_timeout = call_timeout
        self.backoff_base = backoff_base
        self.backoff_max = backoff_max
        self.connect_timeout = connect_timeout
        self.chargers = [e for e in mapper.entity_ids("feyree") if e.startswith("ev_charger.")]
        self.vehicles = [e for e in mapper.entity_ids("feyree") if e.startswith("vehicle.")]
        self.connected = False
        self.last_error: str | None = None
        self._attempt = 0
        self._healthy_since: float | None = None
        self._stamps: dict[str, list[_Stamp]] = {}
        self._task: asyncio.Task[None] | None = None
        self._http: httpx.AsyncClient | None = None

    @property
    def ws_url(self) -> str:
        scheme, _, rest = self.base_url.partition("://")
        return f"{'wss' if scheme == 'https' else 'ws'}://{rest}/ws"

    def _redact(self, text: str) -> str:
        for secret in filter(None, (self.token, quote(self.token, safe=""))):
            text = text.replace(secret, "***")
        return text

    @property
    def _host(self) -> str:
        return urlsplit(self.base_url).netloc

    # ------------------------------------------------------------------ lifecycle
    async def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.get_running_loop().create_task(self._run(), name="feyree-driver")

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if self._http is not None:
            await self._http.aclose()
            self._http = None

    def backoff_delay(self, attempt: int) -> float:
        base = min(self.backoff_max, self.backoff_base * 2 ** max(0, min(attempt, 62)))
        return base * random.uniform(0.8, 1.0)

    async def _run(self) -> None:
        while True:
            self._healthy_since = None
            try:
                await self._session()
                self.last_error = "connection closed"
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - keep retrying
                self.last_error = self._redact(f"{type(exc).__name__}: {exc}")
                log.warning("Feyree service %s: connection failed: %s", self._host, self.last_error)
            if self._healthy_since is not None and time.monotonic() - self._healthy_since >= HEALTHY_AFTER_S:
                self._attempt = 0
            self._set_available(False)
            delay = self.backoff_delay(self._attempt)
            self._attempt += 1
            log.info("reconnecting to Feyree service in %.1fs", delay)
            await asyncio.sleep(delay)

    async def _session(self) -> None:
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else None
        async with connect(
            self.ws_url, additional_headers=headers, open_timeout=self.connect_timeout,
            ping_interval=20, ping_timeout=10, max_size=None, proxy=None,
        ) as ws:
            deadline = time.monotonic() + SNAPSHOT_TIMEOUT_S
            while True:
                if self._healthy_since is None:  # no snapshot yet
                    raw = await asyncio.wait_for(ws.recv(), max(0.0, deadline - time.monotonic()))
                else:
                    raw = await ws.recv()
                try:
                    msg = json.loads(raw)
                except ValueError:
                    continue
                if self._handle(msg):
                    self._healthy_since = time.monotonic()
                    self.last_error = None

    # ------------------------------------------------------------------ events
    def _handle(self, msg: dict[str, Any]) -> bool:
        """Apply one WS message. Returns True for a snapshot (session is healthy)."""
        kind, data = msg.get("type"), msg.get("data")
        if kind == "snapshot" and isinstance(data, dict):
            self.connected = True
            self.store.feyree_connected = True
            self._apply_charger(data.get("state"), sync=True)
            self._apply_vehicle(data.get("vehicle"), sync=True)
            return True
        if kind == "state":
            self._apply_charger(data)
        elif kind == "vehicle":
            self._apply_vehicle(data)
        elif kind == "log" and isinstance(data, dict):
            log.info("feyree: %s", data.get("message"))
        return False

    def _ctx(self, entity: str) -> str | None:
        """Context id of the single live call on ``entity`` (None if none or ambiguous)."""
        now = time.monotonic()
        live = [st for st in self._stamps.get(entity, ()) if st.expires > now]
        if not live:
            self._stamps.pop(entity, None)
        return live[0].ctx if len(live) == 1 else None

    def _apply_charger(self, state: Any, sync: bool = False) -> None:
        if not isinstance(state, dict):
            return
        status = state.get("status")
        down = status in (None, "offline", "unknown") or state.get("connected") is False
        attrs = {k: state.get(k) for k in CHARGER_ATTRS}
        info = state.get("device_info")
        attrs["duration_limit_hours"] = info.get("duration_limit_hours") if isinstance(info, dict) else None
        for entity in self.chargers:
            self.store.apply_external(
                entity, "unavailable" if down else str(status), attrs, None if sync else self._ctx(entity), sync
            )

    def _apply_vehicle(self, snap: Any, sync: bool = False) -> None:
        reading = snap.get("reading") if isinstance(snap, dict) else None
        if not isinstance(snap, dict) or not snap.get("enabled", True) or not reading or reading.get("soc") is None:
            state, attrs = "unavailable", {}
        else:  # available as long as a reading with SoC exists, whatever the charging status
            charging = reading.get("charging")
            state = "available"
            attrs = {
                "soc": reading.get("soc"), "range_km": reading.get("range_km"), "target_soc": snap.get("target_soc"),
                "charging": charging == "charging" if charging in ("charging", "waiting", "connected", "not_charging") else None,
            }
        for entity in self.vehicles:
            self.store.apply_external(entity, state, attrs, None if sync else self._ctx(entity), sync)

    def _set_available(self, ok: bool) -> None:
        self.connected = ok
        if not ok:
            self.store.feyree_connected = False
            for entity in self.chargers + self.vehicles:
                old = self.store.get_raw(entity)
                if old is not None and old.state != "unavailable":
                    self.store.apply_external(entity, "unavailable", {})

    # ------------------------------------------------------------------ control
    async def call_service(
        self, domain: str, service: str, data: dict[str, Any] | None = None, *,
        target: dict[str, Any] | None = None, origin: str = "user", **_: Any,
    ) -> ServiceResult:
        route = ROUTES.get((domain, service))
        if route is None:
            raise DriverError("unknown_action", f"no Feyree route for {domain}.{service}")
        method, path, body = route
        entity = (target or {}).get("entity_id")
        ctx = f"feyree:{uuid.uuid4().hex}"
        stamp = _Stamp(ctx, float("inf"))  # live while in flight
        if entity:
            self.store.origins.record(ctx, origin)
            self._stamps.setdefault(entity, []).append(stamp)
        try:
            await self._request(method, path, body(data or {}))
        except BaseException:
            if entity and stamp in self._stamps.get(entity, ()):
                self._stamps[entity].remove(stamp)  # only this call's own stamp
            raise
        stamp.expires = time.monotonic() + STAMP_GRACE_S  # grace window starts when the charger has answered
        return ServiceResult(ctx)

    async def _request(self, method: str, path: str, body: Any) -> Any:
        if self._http is None:
            self._http = httpx.AsyncClient(base_url=self.base_url, timeout=self.call_timeout, trust_env=False)
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        try:
            resp = await self._http.request(method, path, json=body, headers=headers)
        except httpx.TimeoutException as exc:
            raise DriverError("timeout", "EV charger service did not answer in time") from exc
        except httpx.HTTPError as exc:
            raise DriverError("driver_unavailable", f"EV charger service unreachable: {type(exc).__name__}") from exc
        if resp.is_success:
            try:
                return resp.json() if resp.content else None
            except ValueError as exc:
                raise DriverError("driver_error", "charger returned a non-JSON response") from exc
        try:
            detail = str(resp.json().get("detail", ""))
        except (ValueError, AttributeError):
            detail = resp.text[:200]
        detail = detail or f"HTTP {resp.status_code}"
        code = {429: "rate_limited", 401: "driver_error", 503: "driver_unavailable", 400: "invalid_params", 422: "invalid_params"}.get(
            resp.status_code, "driver_error"
        )
        raise DriverError(code, detail)
