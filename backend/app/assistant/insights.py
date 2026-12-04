"""Local usage statistics from the activity log and sensor history (compact, no secrets)."""

from __future__ import annotations

import logging
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from app.api.routes import downsample
from app.core.ha_client import HAError

log = logging.getLogger(__name__)

SEQUENCE_GAP_S = 120
LEFT_ON_HOURS = 6
MAX_SENSORS = 15


async def compute_stats(svc: Any, store: Any, *, days: int = 30) -> dict[str, Any]:
    tz = ZoneInfo(svc.settings.timezone)
    now = datetime.now(tz)
    rows = await store.activity_since(
        now.timestamp() - days * 86400, kind="action", source="user:", limit=20000, where=" AND ok = 1", ascending=True)

    per: dict[str, dict[str, Counter[Any]]] = {}
    for r in rows:
        if not r["alias"]:
            continue
        t = datetime.fromtimestamp(r["ts"], tz)
        d = per.setdefault(r["alias"], {"hour": Counter(), "weekday": Counter(), "action": Counter()})
        d["hour"][t.hour] += 1
        d["weekday"][t.isoweekday()] += 1
        d["action"][r["action"]] += 1
    manual = [
        {"alias": a, "count": sum(d["action"].values()), "top_hours": dict(d["hour"].most_common(3)),
         "weekdays": {str(k): v for k, v in sorted(d["weekday"].items())}, "actions": dict(d["action"].most_common(3))}
        for a, d in sorted(per.items(), key=lambda kv: -sum(kv[1]["action"].values()))[:15]
    ]

    clusters: list[list[dict[str, Any]]] = []
    for r in rows:
        if clusters and r["ts"] - clusters[-1][-1]["ts"] <= SEQUENCE_GAP_S:
            clusters[-1].append(r)
        else:
            clusters.append([r])
    seqs: Counter[tuple[tuple[str, str], ...]] = Counter()
    seq_hours: dict[tuple[tuple[str, str], ...], Counter[int]] = {}
    for c in clusters:
        key = tuple(sorted({(r["alias"], r["action"]) for r in c if r["alias"]}))
        if len({a for a, _ in key}) >= 2:
            seqs[key] += 1
            seq_hours.setdefault(key, Counter())[datetime.fromtimestamp(c[0]["ts"], tz).hour] += 1
    sequences = [
        {"devices": [{"alias": a, "action": act} for a, act in k], "times": n, "typical_hour": seq_hours[k].most_common(1)[0][0]}
        for k, n in seqs.most_common(8) if n >= 2
    ]

    left_on, sensors = [], []
    for alias, st in svc.store.device_states().items():
        if st["type"] in ("light", "switch", "fan") and st.get("on") and st.get("last_changed"):
            try:
                since = datetime.fromisoformat(st["last_changed"])
            except ValueError:
                continue
            hours = (datetime.now(timezone.utc) - since).total_seconds() / 3600
            if hours >= LEFT_ON_HOURS:
                left_on.append({"alias": alias, "hours_on": round(hours, 1)})
        elif st["type"] == "sensor" and st.get("available") and isinstance(st.get("value"), (int, float)) and len(sensors) < MAX_SENSORS:
            sensors.append((alias, st.get("unit")))

    extremes = []
    end = datetime.now(timezone.utc)
    for alias, unit in sensors:
        cfg = svc.mapper.get(alias)
        try:
            res = await svc.client.send_command({
                "type": "history/history_during_period", "start_time": (end - timedelta(hours=24)).isoformat(),
                "end_time": end.isoformat(), "entity_ids": [cfg.entity], "minimal_response": True,
                "no_attributes": True, "significant_changes_only": False}, timeout=10.0)
        except (HAError, TypeError, AttributeError):
            continue
        pts = [p["v"] for p in downsample((res or {}).get(cfg.entity, []), max_points=100_000) if "v" in p]
        if pts:
            extremes.append({"alias": alias, "unit": unit, "min_24h": min(pts), "max_24h": max(pts)})

    scene_rows = await store.activity_since(now.timestamp() - days * 86400, kind="scene", limit=5000)
    return {
        "generated": now.isoformat(timespec="minutes"), "days": days, "manual_actions": manual,
        "repeated_sequences": sequences, "left_on_long": left_on, "sensor_extremes": extremes,
        "scene_runs": dict(Counter(r["action"] for r in scene_rows).most_common(10)),
    }
