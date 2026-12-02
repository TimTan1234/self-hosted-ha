"""Protocol truth check: how a real Home Assistant answers the WebSocket API, and how FakeHA compares.

Runs the same probes against either a real HA (default: http://127.0.0.1:8123, token from
../.dev-ha/token) or an in-process FakeHA, and writes the raw findings as JSON. Run it twice and
compare the two JSON files to see where FakeHA's guesses differ from real HA.

    cd backend
    .venv/bin/python tests/probe_real_ha.py --target real --out ../.dev-ha/probe_real.json
    .venv/bin/python tests/probe_real_ha.py --target fake --out ../.dev-ha/probe_fake.json

Probes (letters match the protocol check list):
  a  subscribe_entities snapshot and diff shapes (+/- keys, c as str or object, lc/lu presence)
  b  order of the call_service result versus the resulting state diff (20 samples)
  c  whether the call_service context id equals the diff's context id
  d  history/history_during_period shape (minimal_response, no_attributes)
  e  cover close/open/set_position: intermediate states and timing
  f  error results for an unknown service, a bad field, an invalid hvac_mode, an unknown entity
  g  auth_invalid reply and how the connection closes
  h  ping/pong format
  i  whether the initial subscribe_entities snapshot is split across messages

This script changes the state of the real demo entities (toggles a light, moves a cover). It
never touches anything outside HA's demo entities.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import sys
import time
from pathlib import Path
from typing import Any, Callable

from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE))

from fake_ha import VALID_TOKEN, FakeHA  # noqa: E402

TIMEOUT = 10.0
DEFAULT_URL = "http://127.0.0.1:8123"
DEFAULT_TOKEN_FILE = REPO / ".dev-ha" / "token"

BED = "light.bed_light"
COVER = "cover.living_room_window"
SENSOR = "sensor.outside_temperature"
CEILING = "light.ceiling_lights"


class AuthRejected(Exception):
    def __init__(self, reply: dict[str, Any]) -> None:
        super().__init__(str(reply))
        self.reply = reply


def tshape(value: Any, depth: int = 0) -> Any:
    """Structure with types instead of values, so the output stays readable."""
    if isinstance(value, dict):
        if depth >= 3:
            return "dict"
        return {k: tshape(v, depth + 1) for k, v in value.items()}
    if isinstance(value, list):
        return f"list[{len(value)}]"
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, (int, float)):
        return "number"
    if value is None:
        return "null"
    return "str"


class Session:
    """One authenticated WebSocket with every received message timestamped."""

    def __init__(self, ws: ClientConnection) -> None:
        self.ws = ws
        self.seen: list[tuple[float, dict[str, Any]]] = []
        self._next = 0
        self.hello: dict[str, Any] = {}
        self.auth_reply: dict[str, Any] = {}

    def new_id(self) -> int:
        self._next += 1
        return self._next

    async def send(self, payload: dict[str, Any]) -> None:
        await self.ws.send(json.dumps(payload))

    async def recv(self, timeout: float = TIMEOUT) -> dict[str, Any]:
        msg = json.loads(await asyncio.wait_for(self.ws.recv(), timeout))
        self.seen.append((time.monotonic(), msg))
        return msg

    async def recv_or_none(self, timeout: float) -> dict[str, Any] | None:
        try:
            return await self.recv(timeout)
        except asyncio.TimeoutError:
            return None

    async def until(self, pred: Callable[[dict[str, Any]], bool], timeout: float = TIMEOUT) -> list[dict[str, Any]]:
        """Receive until ``pred`` matches (the match is last). Raises asyncio.TimeoutError."""
        got: list[dict[str, Any]] = []

        async def loop() -> None:
            while True:
                msg = await self.recv(timeout)
                got.append(msg)
                if pred(msg):
                    return

        await asyncio.wait_for(loop(), timeout)
        return got

    async def command(self, payload: dict[str, Any], timeout: float = TIMEOUT) -> dict[str, Any]:
        mid = self.new_id()
        await self.send({"id": mid, **payload})
        msgs = await self.until(lambda m: m.get("id") == mid and m.get("type") in ("result", "pong"), timeout)
        return msgs[-1]


async def open_session(url: str, token: str) -> Session:
    ws = await connect(url, open_timeout=TIMEOUT, ping_interval=None, max_size=None)
    s = Session(ws)
    first = await s.recv()
    assert first["type"] == "auth_required", first
    await s.send({"type": "auth", "access_token": token})
    reply = await s.recv()
    s.hello, s.auth_reply = first, reply
    if reply["type"] != "auth_ok":
        await ws.close()
        raise AuthRejected(reply)
    return s


def entity_updates(event: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Normalise a subscribe_entities event to {entity_id: {s?, a?, c?, lc?, lu?, added?, removed?}}."""
    out: dict[str, dict[str, Any]] = {}
    for eid, st in (event.get("a") or {}).items():
        out[eid] = {"s": st.get("s"), "a": st.get("a"), "c": context_of(st.get("c")), "added": True}
    for eid, diff in (event.get("c") or {}).items():
        plus = diff.get("+") or {}
        entry: dict[str, Any] = {"c": context_of(plus.get("c"))}
        if "s" in plus:
            entry["s"] = plus["s"]
        if "a" in plus:
            entry["a"] = plus["a"]
        if "-" in diff:
            entry["removed_attrs"] = (diff["-"] or {}).get("a")
        out[eid] = entry
    for eid in event.get("r") or []:
        out[eid] = {"removed": True}
    return out


def context_of(raw: Any) -> str | None:
    if isinstance(raw, dict):
        return raw.get("id")
    return raw


def diff_mentions(msg: dict[str, Any], sid: int, eid: str) -> bool:
    return msg.get("id") == sid and msg.get("type") == "event" and eid in entity_updates(msg.get("event") or {})


def result_context(msg: dict[str, Any]) -> str | None:
    return ((msg.get("result") or {}).get("context") or {}).get("id")


# ---------------------------------------------------------------------------- probes
async def probe_g_auth_invalid(url: str) -> dict[str, Any]:
    ws = await connect(url, open_timeout=TIMEOUT, ping_interval=None)
    s = Session(ws)
    first = await s.recv()
    await s.send({"type": "auth", "access_token": "definitely-not-a-valid-token"})
    reply = await s.recv()
    after: dict[str, Any]
    try:
        extra = await s.recv(3.0)
        after = {"message": extra}
    except ConnectionClosed as exc:
        after = {"connection_closed": True, "rcvd_code": exc.rcvd.code if exc.rcvd else None,
                 "rcvd_reason": exc.rcvd.reason if exc.rcvd else None}
    except asyncio.TimeoutError:
        after = {"connection_closed": False, "note": "no close within 3s"}
    return {
        "first": tshape(first),
        "reply": reply,
        "after_reply": after,
        "close_code": ws.close_code,
        "close_reason": ws.close_reason,
    }


async def probe_h_ping(url: str, token: str) -> dict[str, Any]:
    s = await open_session(url, token)
    try:
        pong = await s.command({"type": "ping"})
        return {
            "auth_required": {"type": s.hello.get("type"), "ha_version": s.hello.get("ha_version"),
                              "keys": sorted(s.hello)},
            "auth_reply_type": s.auth_reply.get("type"),
            "auth_reply_keys": sorted(s.auth_reply),
            "reply": pong,
        }
    finally:
        await s.ws.close()


async def probe_i_snapshot_split(url: str, token: str) -> dict[str, Any]:
    """Subscribe to everything and count how many event messages make up the initial snapshot."""
    s = await open_session(url, token)
    try:
        sid = s.new_id()
        await s.send({"id": sid, "type": "subscribe_entities"})
        t0 = time.monotonic()
        await s.until(lambda m: m.get("id") == sid and m.get("type") == "result")
        events: list[tuple[float, int]] = []
        await s.until(lambda m: m.get("id") == sid and m.get("type") == "event")
        events.append((time.monotonic() - t0, len(s.seen[-1][1]["event"].get("a") or {})))
        while True:
            msg = await s.recv_or_none(1.0)
            if msg is None:
                break
            if msg.get("id") == sid and msg.get("type") == "event":
                events.append((time.monotonic() - t0, len(((msg.get("event") or {}).get("a")) or {})))
        total = sum(n for _, n in events)
        return {
            "event_messages_in_first_1s_after_snapshot_start": len(events),
            "entities_per_message": [n for _, n in events],
            "total_entities_in_snapshot": total,
            "time_of_last_snapshot_message_s": round(events[-1][0], 3),
        }
    finally:
        await s.ws.close()


async def probe_passive(url: str, token: str, seconds: float) -> dict[str, Any]:
    """Read-only: subscribe to every entity and summarise the diffs for ``seconds``."""
    import collections

    s = await open_session(url, token)
    out: dict[str, Any] = {}
    try:
        sid = s.new_id()
        t_sub = time.monotonic()
        await s.send({"id": sid, "type": "subscribe_entities"})
        await s.until(lambda m: m.get("id") == sid and m.get("type") == "result")
        first = await s.until(lambda m: m.get("id") == sid and m.get("type") == "event")
        snap = first[-1]["event"]
        snap_entries = snap.get("a") or {}
        out["snapshot"] = {
            "time_to_first_event_s": round(time.monotonic() - t_sub, 3),
            "event_top_keys": sorted(snap),
            "entities": len(snap_entries),
            "entry_key_sets": {",".join(k): n for k, n in collections.Counter(tuple(sorted(v)) for v in snap_entries.values()).items()},
            "context_field_types": dict(collections.Counter(type(v.get("c")).__name__ for v in snap_entries.values())),
        }
        extra = 0
        while (m := await s.recv_or_none(1.0)) is not None:
            if m.get("id") == sid and m.get("type") == "event":
                extra += 1
        out["snapshot"]["extra_event_messages_after_first"] = extra

        event_keys: collections.Counter = collections.Counter()
        plus_keys: collections.Counter = collections.Counter()
        c_types: collections.Counter = collections.Counter()
        per_entity: collections.Counter = collections.Counter()
        other_types: collections.Counter = collections.Counter()
        minus_count = removed = added = 0
        samples: list[dict[str, Any]] = []
        t_end = time.monotonic() + seconds
        while True:
            left = t_end - time.monotonic()
            if left <= 0:
                break
            msg = await s.recv_or_none(min(left, 30.0))
            if msg is None:
                continue
            if msg.get("id") != sid or msg.get("type") != "event":
                other_types[str(msg.get("type"))] += 1
                continue
            ev = msg.get("event") or {}
            event_keys[tuple(sorted(ev))] += 1
            for eid, diff in (ev.get("c") or {}).items():
                per_entity[eid] += 1
                plus = diff.get("+") or {}
                plus_keys[tuple(sorted(plus))] += 1
                c_types[type(plus.get("c")).__name__] += 1
                if "-" in diff:
                    minus_count += 1
            removed += len(ev.get("r") or [])
            added += len(ev.get("a") or {})
            if len(samples) < 3 and ev.get("c"):
                samples.append(ev)
        mins = max(seconds / 60.0, 1e-9)
        out["passive"] = {
            "seconds": seconds,
            "event_messages": sum(event_keys.values()),
            "event_message_rate_per_min": round(sum(event_keys.values()) / mins, 1),
            "event_top_key_sets": {",".join(k): v for k, v in event_keys.items()},
            "diff_plus_key_sets": {",".join(k): v for k, v in plus_keys.items()},
            "diff_plus_context_types": dict(c_types),
            "diff_minus_entries": minus_count,
            "removals_r": removed,
            "additions_a_after_snapshot": added,
            "other_message_types": dict(other_types),
            "distinct_entities_changed": len(per_entity),
            "most_frequent_entities": [[e, n, round(n / mins, 1)] for e, n in per_entity.most_common(15)],
            "sample_diff_messages": samples,
        }
    finally:
        await s.ws.close()
    return out


async def probe_a_b_c(url: str, token: str, samples: int) -> dict[str, Any]:
    s = await open_session(url, token)
    out: dict[str, Any] = {}
    try:
        sid = s.new_id()
        await s.send(
            {"id": sid, "type": "subscribe_entities", "entity_ids": [BED, CEILING, SENSOR]}
        )
        await s.until(lambda m: m.get("id") == sid and m.get("type") == "result")
        snap = await s.until(lambda m: m.get("id") == sid and m.get("type") == "event")
        extra = []
        while True:
            m = await s.recv_or_none(0.7)
            if m is None:
                break
            extra.append(m)
        first_event = snap[-1]["event"]
        bed_entry = (first_event.get("a") or {}).get(BED, {})
        out["a_snapshot"] = {
            "result_message": "result: {id, type, success, result}",
            "event_top_keys": sorted(first_event),
            "entry_shape": tshape(bed_entry),
            "context_field_type": type(bed_entry.get("c")).__name__,
            "has_lc_lu": ["lc" in bed_entry, "lu" in bed_entry],
            "extra_event_messages_within_0.7s": len(extra),
        }

        # diff shape: one toggle
        async def toggle_and_wait() -> tuple[dict[str, Any], list[dict[str, Any]], float]:
            call_id = s.new_id()
            t0 = time.monotonic()
            await s.send(
                {"id": call_id, "type": "call_service", "domain": "light", "service": "toggle",
                 "target": {"entity_id": BED}}
            )
            seen_result: dict[str, Any] | None = None
            diff: dict[str, Any] | None = None
            order: list[str] = []
            msgs: list[dict[str, Any]] = []
            deadline = time.monotonic() + 8.0
            while seen_result is None or diff is None:
                left = deadline - time.monotonic()
                if left <= 0:
                    break
                msg = await s.recv(left)
                msgs.append(msg)
                if msg.get("id") == call_id and msg.get("type") == "result":
                    seen_result = msg
                    order.append("result")
                elif diff_mentions(msg, sid, BED) and diff is None:
                    diff = msg
                    order.append("diff")
            if seen_result is None or diff is None:
                raise AssertionError(f"toggle did not produce both result and diff: order={order}")
            return {"result": seen_result, "diff": diff, "order": order}, msgs, time.monotonic() - t0

        first, _, _ = await toggle_and_wait()
        bed_diff = (first["diff"].get("event") or {}).get("c", {}).get(BED, {})
        out["a_diff"] = {
            "event_top_keys": sorted((first["diff"].get("event") or {})),
            "entity_entry_keys": sorted(bed_diff),
            "plus_keys": sorted(bed_diff.get("+", {})) if "+" in bed_diff else None,
            "minus_present": "-" in bed_diff,
            "c_field_type_in_plus": type((bed_diff.get("+") or {}).get("c")).__name__,
            "diff_shape": tshape(bed_diff),
        }

        # (b)/(c): repeated toggles
        orders: list[str] = []
        ctx_matches: list[bool] = []
        ctx_samples: list[dict[str, Any]] = []
        latencies: list[float] = []
        for _ in range(samples):
            res, _, dt = await toggle_and_wait()
            orders.append(" then ".join(res["order"]))
            r_ctx = result_context(res["result"])
            d_ctx = entity_updates(res["diff"]["event"]).get(BED, {}).get("c")
            ctx_matches.append(r_ctx is not None and r_ctx == d_ctx)
            if len(ctx_samples) < 2:
                ctx_samples.append({"result_ctx": r_ctx, "diff_ctx": d_ctx})
            latencies.append(dt * 1000)
        out["b_order"] = {
            "samples": samples,
            "orders_seen": {o: orders.count(o) for o in sorted(set(orders))},
            "round_trip_ms_p50": round(statistics.median(latencies), 1),
            "round_trip_ms_max": round(max(latencies), 1),
        }
        out["c_context"] = {
            "samples": samples,
            "matching": sum(ctx_matches),
            "example": ctx_samples,
        }
    finally:
        await s.ws.close()
    return out


async def probe_d_history(url: str, token: str, entities: list[str] | None = None) -> dict[str, Any]:
    from datetime import datetime, timedelta, timezone

    s = await open_session(url, token)
    try:
        end = datetime.now(timezone.utc)
        start = end - timedelta(hours=24)
        out: dict[str, Any] = {}
        for entity in entities or [SENSOR]:
          for label, extra in (
            ("minimal_no_attributes", {"minimal_response": True, "no_attributes": True}),
            ("full", {}),
          ):
            reply = await s.command(
                {
                    "type": "history/history_during_period",
                    "start_time": start.isoformat(),
                    "end_time": end.isoformat(),
                    "entity_ids": [entity],
                    "significant_changes_only": False,
                    **extra,
                },
                timeout=20,
            )
            entries = (reply.get("result") or {}).get(entity, []) if reply.get("success") else []
            out[f"{entity}|{label}"] = {
                "success": reply.get("success"),
                "error": reply.get("error"),
                "result_keys": sorted(reply.get("result") or {}) if reply.get("success") else None,
                "entries_in_window_24h": len(entries),
                "entries": len(entries),
                "first_shape": tshape(entries[0]) if entries else None,
                "second_shape": tshape(entries[1]) if len(entries) > 1 else None,
                "first_entry": entries[0] if entries else None,
                "second_entry": entries[1] if len(entries) > 1 else None,
            }
        return out
    finally:
        await s.ws.close()


async def probe_e_cover(url: str, token: str) -> dict[str, Any]:
    s = await open_session(url, token)
    out: dict[str, Any] = {}
    try:
        sid = s.new_id()
        await s.send({"id": sid, "type": "subscribe_entities", "entity_ids": [COVER]})
        await s.until(lambda m: m.get("id") == sid and m.get("type") == "result")
        await s.until(lambda m: m.get("id") == sid and m.get("type") == "event")

        async def run(service: str, data: dict[str, Any], done: Callable[[dict[str, Any]], bool], label: str) -> None:
            call_id = s.new_id()
            t0 = time.monotonic()
            await s.send({"id": call_id, "type": "call_service", "domain": "cover", "service": service,
                          "target": {"entity_id": COVER}, "service_data": data})
            timeline: list[dict[str, Any]] = []
            result = None
            finished = False
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline and not finished:
                msg = await s.recv_or_none(max(0.1, deadline - time.monotonic()))
                if msg is None:
                    break
                if msg.get("id") == call_id and msg.get("type") == "result":
                    result = {"success": msg.get("success"), "error": msg.get("error"),
                              "context": result_context(msg)}
                elif msg.get("id") == sid and msg.get("type") == "event":
                    upd = entity_updates(msg["event"]).get(COVER)
                    if upd:
                        timeline.append({"t_s": round(time.monotonic() - t0, 2), **{k: v for k, v in upd.items()}})
                        finished = done(upd)
            out[label] = {"call_result": result, "timeline": timeline, "reached_final": finished}

        await run("close_cover", {}, lambda u: u.get("s") == "closed", "close_cover")
        await run("open_cover", {}, lambda u: u.get("s") == "open", "open_cover")
        await run("set_cover_position", {"position": 40},
                  lambda u: (u.get("a") or {}).get("current_position") == 40, "set_cover_position_40")
    finally:
        await s.ws.close()
    return out


async def probe_f_errors(url: str, token: str) -> dict[str, Any]:
    s = await open_session(url, token)
    cases: dict[str, dict[str, Any]] = {
        "unknown_service": {"domain": "light", "service": "nonexistent_service",
                            "target": {"entity_id": BED}},
        "bad_field_type": {"domain": "light", "service": "turn_on", "target": {"entity_id": BED},
                           "service_data": {"brightness_pct": "abc"}},
        "invalid_hvac_mode": {"domain": "climate", "service": "set_hvac_mode",
                              "target": {"entity_id": "climate.hvac"}, "service_data": {"hvac_mode": "plasma"}},
        "missing_required_field": {"domain": "climate", "service": "set_hvac_mode",
                                   "target": {"entity_id": "climate.hvac"}, "service_data": {}},
        "unknown_entity": {"domain": "light", "service": "toggle", "target": {"entity_id": "light.does_not_exist"}},
        "no_target": {"domain": "light", "service": "toggle"},
        "missing_domain": {"service": "toggle", "target": {"entity_id": BED}},
    }
    out: dict[str, Any] = {}
    try:
        for name, body in cases.items():
            reply = await s.command({"type": "call_service", **body})
            out[name] = {"success": reply.get("success"), "error": reply.get("error")}
            if reply.get("success") is False:
                out[name]["error_keys"] = sorted(reply["error"] or {})
    finally:
        await s.ws.close()
    return out


def summarize(results: dict[str, Any]) -> str:
    lines = []
    for key in sorted(results):
        lines.append(f"[{key}] {json.dumps(results[key], ensure_ascii=False, default=str)[:600]}")
    return "\n".join(lines)


async def run_read_only(url: str, token: str, seconds: float, history_entities: list[str]) -> dict[str, Any]:
    """Only reads: no call_service anywhere. Safe for an instance that controls real devices."""
    results: dict[str, Any] = {}
    results["h_ping"] = await probe_h_ping(url, token)
    results["i_snapshot_split"] = await probe_i_snapshot_split(url, token)
    results["passive"] = await probe_passive(url, token, seconds)
    results["d_history"] = await probe_d_history(url, token, history_entities)
    return results


async def run_all(url: str, token: str, samples: int) -> dict[str, Any]:
    results: dict[str, Any] = {}
    results["g_auth_invalid"] = await probe_g_auth_invalid(url)
    results["h_ping"] = await probe_h_ping(url, token)
    results["i_snapshot_split"] = await probe_i_snapshot_split(url, token)
    results.update(await probe_a_b_c(url, token, samples))
    results["d_history"] = await probe_d_history(url, token)
    results["e_cover"] = await probe_e_cover(url, token)
    results["f_errors"] = await probe_f_errors(url, token)
    return results


async def main_async(args: argparse.Namespace) -> int:
    if args.target == "real":
        token = args.token or Path(args.token_file).read_text(encoding="utf-8").strip()
        url = args.url.rstrip("/")
        url = "ws://" + url[len("http://"):] if url.startswith("http://") else url
        url = url if url.endswith("/api/websocket") else url + "/api/websocket"
        if args.read_only:
            results = await run_read_only(url, token, args.seconds, args.history_entities)
        else:
            results = await run_all(url, token, args.samples)
    else:
        fake = FakeHA(cover_step_seconds=1.0)  # the real demo cover moves 10 points per second
        await fake.start()
        try:
            results = await run_all(fake.url, VALID_TOKEN, args.samples)
        finally:
            await fake.stop()
    results["_meta"] = {"target": args.target, "samples": args.samples, "read_only": args.read_only}
    Path(args.out).write_text(json.dumps(results, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    print(f"wrote {args.out}")
    print(summarize(results))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--target", choices=["real", "fake"], default="real")
    parser.add_argument("--url", default=DEFAULT_URL, help="HA base URL (real target)")
    parser.add_argument("--token", default=None, help="HA token (default: read --token-file)")
    parser.add_argument("--token-file", default=str(DEFAULT_TOKEN_FILE))
    parser.add_argument("--samples", type=int, default=20)
    parser.add_argument("--read-only", action="store_true",
                        help="only read commands (no call_service); for real installs")
    parser.add_argument("--seconds", type=float, default=240.0, help="passive capture length (read-only)")
    parser.add_argument("--history-entities", type=lambda t: [x for x in t.split(",") if x],
                        default=[SENSOR], help="comma separated sensor ids for the history probe")
    parser.add_argument("--out", required=True)
    args = parser.parse_args(argv)
    return asyncio.run(main_async(args))


if __name__ == "__main__":
    raise SystemExit(main())
