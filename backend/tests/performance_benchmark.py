"""Reproducible local microbenchmarks for PERFORMANCE_PLAN.md.

Run from backend with ``.venv/Scripts/python.exe tests/performance_benchmark.py``.
Workloads are synthetic and local; control and reconnect use only loopback FakeHA.
No real HA server or device is contacted. Timing results are reported without unstable thresholds.
"""

from __future__ import annotations

import asyncio
import gc
import os
import json
import platform
import sys
import time
import tracemalloc
from collections import deque
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from typing import Any

from app.automations.base import Rule, StateTrigger
from app.automations.engine import AutomationEngine
from app.core.discovery import DiscoveryService
from app.core.event_bus import EventBus
from app.core.mapper import DeviceConfig, DeviceMapper, RoomConfig
from app.core.state_store import EntityState, StateStore
from app.core.actions import ActionService
from app.core.db import Database
from app.core.ha_client import HAClient
from app.api.ws import WSHub


REPO = Path(__file__).resolve().parents[2]
DEVICE_CONFIG = REPO / "config" / "devices.yaml"
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fake_ha import FakeHA, VALID_TOKEN  # noqa: E402

ROUNDS = 7
ITERATIONS = 1000
FAKEHA_SAMPLES = 100


def quantiles_ms(samples: list[float]) -> dict[str, float]:
    ordered = sorted(samples)
    def at(p: float) -> float:
        return ordered[min(len(ordered) - 1, round((len(ordered) - 1) * p))]
    return {"p50": at(0.50), "p95": at(0.95), "p99": at(0.99)}


def measure_sync(fn, *, rounds: int = ROUNDS, iterations: int = ITERATIONS) -> dict[str, Any]:
    samples = []
    cpu_batches_ms = []
    for _ in range(rounds):
        start = time.perf_counter_ns()
        cpu_start = time.process_time_ns()
        for _ in range(iterations):
            fn()
        samples.append((time.perf_counter_ns() - start) / iterations / 1000)
        cpu_batches_ms.append((time.process_time_ns() - cpu_start) / 1_000_000)
    return {"rounds": rounds, "iterations_per_round": iterations,
            "us_per_operation": quantiles_ms(samples),
            "process_cpu_ms_per_batch": quantiles_ms(cpu_batches_ms)}


def make_rules(size: int, *, mode: str, aliases_per_rule: int = 1) -> tuple[DeviceMapper, list[Rule], str]:
    configs: dict[str, DeviceConfig] = {}
    rule_triggers: list[Rule] = []
    event_entity = "switch.synthetic_0"
    for i in range(size):
        for j in range(aliases_per_rule if mode == "multi_alias" else 1):
            alias = f"synthetic.alias_{i}_{j}"
            entity = event_entity if mode in ("dense", "multi_alias") else f"switch.synthetic_{i}"
            configs[alias] = DeviceConfig(entity=entity, type="switch")
        watched_alias = f"synthetic.alias_{i}_0"
        watched_entity = event_entity if mode in ("dense", "multi_alias") else f"switch.synthetic_{i}"
        rule_triggers.append(Rule(
            name=f"bench_{i}", fn=lambda _ctx: None,
            triggers=[StateTrigger(watched_alias, to=True)],
        ))
    if mode == "one_related":
        # Only the first generated rule uses the changed entity.
        configs = {
            f"synthetic.alias_{i}_0": DeviceConfig(
                entity="switch.synthetic_target" if i == 0 else f"switch.synthetic_{i}", type="switch"
            ) for i in range(size)
        }
        event_entity = "switch.synthetic_target"
    elif mode == "mapped_no_related":
        configs["synthetic.unrelated_event"] = DeviceConfig(entity="switch.synthetic_event", type="switch")
        event_entity = "switch.synthetic_event"
    mapper = DeviceMapper([RoomConfig(id="synthetic", name="Synthetic")], configs)
    return mapper, rule_triggers, event_entity


def make_engine(mapper: DeviceMapper, rules: list[Rule]) -> AutomationEngine:
    return AutomationEngine(
        store=None, mapper=mapper, actions=None, db=None, bus=EventBus(), rules=rules,
        timezone="UTC", scheduler=object(),
    )


def benchmark_automations() -> dict[str, Any]:
    results: dict[str, Any] = {}
    for count in (10, 100, 1000):
        for mode in ("unmapped_no_alias", "mapped_no_related", "one_related", "dense"):
            mapper, rules, entity = make_rules(count, mode=mode)
            engine = make_engine(mapper, rules)
            # Avoid scheduling rule coroutines; this measures state conversion, lookup, trigger
            # predicate and dispatch decision costs, including one dispatch callback on real hits.
            dispatched = [0]
            engine._dispatch = lambda *_args, **_kw: dispatched.__setitem__(0, dispatched[0] + 1)
            if mode == "unmapped_no_alias":
                entity = "switch.unwatched"
            new_state = EntityState(entity, "on", {"friendly_name": "Synthetic"})
            old_state = EntityState(entity, "off", {"friendly_name": "Synthetic"})
            payload = {"entity_id": entity, "old_state": old_state, "new_state": new_state}
            dense = mode == "dense"
            rounds = 3 if dense else ROUNDS
            iterations = max(1, 5000 // (count * count)) if dense else ITERATIONS
            result = measure_sync(lambda: engine._handle_state_changed(payload), rounds=rounds, iterations=iterations)
            result["dispatches_per_operation"] = dispatched[0] / (rounds * iterations)
            expected_dispatches = {
                "unmapped_no_alias": 0, "mapped_no_related": 0, "one_related": 1, "dense": count
            }[mode]
            if result["dispatches_per_operation"] != expected_dispatches:
                raise AssertionError(f"automation dispatch count mismatch in {count}_{mode}")
            result["index_build_ms"] = None  # no separately measurable index in the baseline implementation
            results[f"{count}_{mode}"] = result
    mapper, rules, entity = make_rules(1000, mode="multi_alias", aliases_per_rule=2)
    engine = make_engine(mapper, rules)
    dispatch_count = [0]
    engine._dispatch = lambda *_args, **_kw: dispatch_count.__setitem__(0, dispatch_count[0] + 1)
    payload = {"entity_id": entity, "old_state": EntityState(entity, "off"),
               "new_state": EntityState(entity, "on")}
    results["1000_multi_alias_same_entity"] = measure_sync(lambda: engine._handle_state_changed(payload), rounds=3, iterations=1)
    results["1000_multi_alias_same_entity"]["dispatches_per_operation"] = dispatch_count[0] / 3
    if (results["1000_multi_alias_same_entity"]["iterations_per_round"] != 1
            or results["1000_multi_alias_same_entity"]["dispatches_per_operation"] != 1000):
        raise AssertionError("multi-alias benchmark behavior/count mismatch")
    # Constructor cost is the current engine's rule registration/index-build boundary.
    for count in (10, 100, 1000):
        mapper, rules, _ = make_rules(count, mode="one_related")
        results[f"{count}_engine_build"] = benchmark_engine_build(mapper, rules)
    return results


def benchmark_engine_build(mapper: DeviceMapper, rules: list[Rule]) -> dict[str, Any]:
    timed = measure_sync(lambda: make_engine(mapper, rules), rounds=7, iterations=1)
    tracemalloc.start()
    before, _ = tracemalloc.get_traced_memory()
    engine = make_engine(mapper, rules)
    current, peak = tracemalloc.get_traced_memory()
    runtime_count = len(engine.runtimes)
    del engine
    gc.collect()
    tracemalloc.stop()
    return {**timed, "runtime_count": runtime_count,
            "retained_python_allocation_bytes": max(0, current - before),
            "peak_python_allocation_bytes": max(0, peak - before),
            "scope": "engine construction, rule registration/validation and current index build"}


async def benchmark_reload() -> dict[str, Any]:
    """Measure real rule module load and replacement against a temporary synthetic rules dir."""
    results: dict[str, Any] = {}
    for count in (10, 100, 1000):
        mapper, _, _ = make_rules(count, mode="one_related")
        with TemporaryDirectory(prefix="ha-perf-rules-") as tmp:
            rules_dir = Path(tmp)
            module_path = rules_dir / f"bench_rules_{count}.py"
            def source(revision: int) -> str:
                lines = ["from app.automations.base import on_state", f"# revision {revision}: {'x' * revision}"]
                for i in range(count):
                    lines.extend((f"@on_state('synthetic.alias_{i}_0', to=True)",
                                  f"async def bench_rule_{i}(ctx):", f"    return {revision}"))
                return "\n".join(lines) + "\n"
            # Start with an empty directory so the first explicit reload observes the added module.
            engine = AutomationEngine(store=None, mapper=mapper, actions=None, db=None, bus=EventBus(),
                                      rules=[], rules_dir=rules_dir, scheduler=object())
            module_path.write_text(source(0), encoding="utf-8")
            started = time.perf_counter_ns()
            cpu_start = time.process_time_ns()
            changed = await asyncio.wait_for(engine.reload(), timeout=30)
            initial_ms = (time.perf_counter_ns() - started) / 1_000_000
            initial_cpu_ms = (time.process_time_ns() - cpu_start) / 1_000_000
            if len(engine.runtimes) != count or not changed:
                raise AssertionError(f"synthetic initial rule load mismatch: expected {count}, got {len(engine.runtimes)}")
            module_path.write_text(source(1), encoding="utf-8")
            started = time.perf_counter_ns()
            cpu_start = time.process_time_ns()
            changed_again = await asyncio.wait_for(engine.reload(), timeout=30)
            replacement_ms = (time.perf_counter_ns() - started) / 1_000_000
            replacement_cpu_ms = (time.process_time_ns() - cpu_start) / 1_000_000
            if len(engine.runtimes) != count or len(changed_again) != 1:
                raise AssertionError(f"synthetic rule reload mismatch: expected {count}, got {len(engine.runtimes)}")
            results[str(count)] = {"rules_loaded": len(engine.runtimes), "initial_load_ms": initial_ms,
                                   "initial_load_cpu_ms": initial_cpu_ms,
                                   "replacement_reload_ms": replacement_ms,
                                   "replacement_reload_cpu_ms": replacement_cpu_ms,
                                   "changed_modules": changed_again}
    return results


class _DiscoveryServices:
    def __init__(self) -> None:
        self.mapper = DeviceMapper.from_file(DEVICE_CONFIG)
        self.settings = type("Settings", (), {"discovery_enabled": True})()
        self.store = type("Store", (), {"device_state": lambda *_args: None})()
        self.bus = EventBus()


def benchmark_discovery() -> dict[str, Any]:
    results = {}
    for count in (100, 1000, 5000):
        for room_count in (1, 10, 50):
            services = _DiscoveryServices()
            services.mapper._rooms = [RoomConfig(id=f"room_{i}", name=f"Room {i}") for i in range(room_count - 1)]
            services.mapper._rooms.append(RoomConfig(id="living", name="Living Room"))
            discovery = DiscoveryService(services)
            entities = [{"entity_id": f"light.synthetic_{i:05d}", "device_id": None,
                         "area_id": "living", "name": None} for i in range(count)]
            discovery._raw = (
                [{"area_id": "living", "name": "Living Room"}], [], entities,
                [{"entity_id": e["entity_id"], "state": "off", "attributes": {"friendly_name": e["entity_id"]}}
                 for e in entities],
            )
            tracemalloc.start()
            before, _ = tracemalloc.get_traced_memory()
            start = time.perf_counter_ns()
            first_cpu_start = time.process_time_ns()
            discovery._recompute()
            first_ms = (time.perf_counter_ns() - start) / 1_000_000
            first_cpu_ms = (time.process_time_ns() - first_cpu_start) / 1_000_000
            unchanged_samples = []
            unchanged_cpu_samples = []
            for _ in range(ROUNDS):
                start = time.perf_counter_ns()
                cpu_start = time.process_time_ns()
                discovery._recompute()
                unchanged_samples.append((time.perf_counter_ns() - start) / 1_000_000)
                unchanged_cpu_samples.append((time.process_time_ns() - cpu_start) / 1_000_000)
            _, peak = tracemalloc.get_traced_memory()
            tracemalloc.stop()
            # The direct call runs on the event-loop thread in production; record that blocking
            # interval separately without tracemalloc's allocation tracing overhead.
            start = time.perf_counter_ns()
            event_loop_cpu_start = time.process_time_ns()
            discovery._recompute()
            event_loop_block_ms = (time.perf_counter_ns() - start) / 1_000_000
            event_loop_cpu_ms = (time.process_time_ns() - event_loop_cpu_start) / 1_000_000
            results[f"{count}_rooms_{room_count}"] = {
                "rounds": ROUNDS, "first_scan_ms": first_ms,
                "first_scan_cpu_ms": first_cpu_ms,
                "unchanged_rescan_ms": quantiles_ms(unchanged_samples),
                "unchanged_rescan_cpu_ms": quantiles_ms(unchanged_cpu_samples),
                "candidate_count": len(discovery._candidates),
                "python_allocation_bytes": {"before": before,
                                             "peak_increment": max(0, peak - before)},
                "event_loop_block_ms_per_scan": event_loop_block_ms,
                "event_loop_cpu_ms_per_scan": event_loop_cpu_ms,
            }
            if len(discovery._candidates) != count:
                raise AssertionError(f"discovery candidate count mismatch: {len(discovery._candidates)} != {count}")
            expected_ids = [e["entity_id"] for e in entities]
            actual_ids = list(discovery._candidates)
            expected_aliases = [f"living.synthetic_{i:05d}" for i in range(count)]
            actual_aliases = [candidate["alias"] for candidate in discovery._candidates.values()]
            if actual_ids != expected_ids or actual_aliases != expected_aliases:
                raise AssertionError("discovery candidate order/alias suggestions differ from synthetic expectation")
            if not all(candidate["primary"] and candidate["type"] == "light"
                       for candidate in discovery._candidates.values()):
                raise AssertionError("discovery candidate grouping/type selection is incorrect")
            expected_ids = [e["entity_id"] for e in entities]
            actual_ids = list(discovery._candidates)
            expected_aliases = [f"living.synthetic_{i:05d}" for i in range(count)]
            actual_aliases = [candidate["alias"] for candidate in discovery._candidates.values()]
            if actual_ids != expected_ids or actual_aliases != expected_aliases:
                raise AssertionError("discovery candidate order/alias suggestions differ from synthetic expectation")
            if not all(candidate["primary"] and candidate["type"] == "light"
                       for candidate in discovery._candidates.values()):
                raise AssertionError("discovery candidate grouping/type selection is incorrect")
    return results


def benchmark_held_event_queue() -> dict[str, Any]:
    """Compare the former list pop(0) release loop with StateStore's current deque path."""
    queue_length = 20_000
    entity_id = "light.synthetic_held"
    rows = [(None, None, False)] * queue_length
    mapper = DeviceMapper()
    store = StateStore(mapper, EventBus())
    store.origins.should_hold = lambda *_args: False

    published = 0
    def publish(*_args: Any) -> None:
        nonlocal published
        published += 1
    store._publish_state_changed = publish

    def release_legacy_list() -> float:
        nonlocal published
        queue = list(rows)
        published = 0
        start = time.perf_counter_ns()
        while queue:
            old, new, sync = queue[0]
            ctx_id = new.context_id if new is not None else None
            if store.origins.should_hold(entity_id, ctx_id):
                break
            queue.pop(0)
            store._publish_state_changed(entity_id, old, new, sync)
        elapsed = (time.perf_counter_ns() - start) / 1_000_000
        if queue or published != queue_length:
            raise AssertionError("legacy held-event queue did not release every event in order")
        return elapsed

    def release_state_store_deque() -> float:
        nonlocal published
        store._held[entity_id] = deque(rows)
        published = 0
        start = time.perf_counter_ns()
        store._release_held(entity_id)
        elapsed = (time.perf_counter_ns() - start) / 1_000_000
        if entity_id in store._held or published != queue_length:
            raise AssertionError("StateStore held-event queue did not release every event in order")
        return elapsed

    legacy = [release_legacy_list() for _ in range(ROUNDS)]
    optimized = [release_state_store_deque() for _ in range(ROUNDS)]
    legacy_p50 = quantiles_ms(legacy)["p50"]
    optimized_p50 = quantiles_ms(optimized)["p50"]
    return {
        "queue_length": queue_length,
        "rounds": ROUNDS,
        "legacy_list_pop0_ms": quantiles_ms(legacy),
        "current_state_store_deque_ms": quantiles_ms(optimized),
        "p50_speedup": legacy_p50 / optimized_p50 if optimized_p50 else None,
        "all_rows_released": True,
    }


async def benchmark_sqlite() -> dict[str, Any]:
    # SQLite log benchmark uses a temporary local DB file (not production data).
    with TemporaryDirectory(prefix="ha-perf-") as tmp:
        db = Database(Path(tmp) / "benchmark.db")
        await asyncio.wait_for(db.connect(), 5)
        async def write_one(i: int) -> float:
            started = time.perf_counter_ns()
            await db.log_activity(source="benchmark", alias=f"bench.{i % 8}", action="turn_on", params={"n": i})
            return (time.perf_counter_ns() - started) / 1_000_000
        sequential = [await write_one(i) for i in range(100)]
        started = time.perf_counter_ns()
        concurrent = await asyncio.wait_for(asyncio.gather(*(write_one(i) for i in range(100, 200))), 30)
        concurrent_wall = (time.perf_counter_ns() - started) / 1_000_000
        async with db._c().execute("SELECT COUNT(*) FROM activity") as cursor:
            rows = (await cursor.fetchone())[0]
        if rows != 200:
            raise AssertionError(f"SQLite activity row count mismatch: expected 200, got {rows}")
        await asyncio.wait_for(db.close(), 5)
        return {"sample_count_per_mode": 100, "sequential_write_ms": quantiles_ms(sequential),
                "concurrent_call_ms": quantiles_ms(concurrent), "concurrent_wall_ms": concurrent_wall,
                "rows_written": rows}


async def wait_until(predicate, timeout: float = 3.0) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    while not predicate():
        if asyncio.get_running_loop().time() >= deadline:
            raise TimeoutError("bounded wait expired")
        await asyncio.sleep(0.001)


@asynccontextmanager
async def local_fake_ha():
    """Start/stop the loopback-only FakeHA server under bounded waits."""
    fake = FakeHA()
    await asyncio.wait_for(fake.start(), 5)
    try:
        yield fake
    finally:
        await asyncio.wait_for(fake.stop(), 5)


async def benchmark_fakeha_control() -> dict[str, Any]:
    """Local FakeHA only. Separates service call, SQLite write, response and device push timings."""
    alias = "bedroom.bed_light"
    mapper = DeviceMapper.from_file(DEVICE_CONFIG)
    entity = mapper.get(alias).entity
    bus = EventBus()
    store = StateStore(mapper, bus)
    with TemporaryDirectory(prefix="ha-perf-control-") as tmp:
        db = Database(Path(tmp) / "activity.db")
        await asyncio.wait_for(db.connect(), 5)
        async with local_fake_ha() as fake:
            # Fixed delay at the local fake service boundary; no external network/device.
            if not fake.http_url.startswith("http://127.0.0.1:"):
                raise AssertionError("FakeHA must bind to loopback only")
            fake.set_response_delay(0.004, ["call_service"])
            client = HAClient(fake.http_url, VALID_TOKEN, store=store, entity_ids=mapper.entity_ids(),
                              ping_interval=30, pong_timeout=2, call_timeout=3, connect_timeout=3,
                              backoff_base=0.01, backoff_max=0.02, jitter=0)
            actions = ActionService(client, mapper, db, bus, store)
            hub = WSHub(SimpleNamespace(bus=bus, store=store, mapper=mapper, scenes=[], schedules=None,
                                        kiosk=None, discovery=None))
            queue = None
            await client.start()
            try:
                await asyncio.wait_for(client.wait_connected(3), 4)
                await wait_until(lambda: store.synced)
                hub.attach()
                queue = hub.add()
                snapshot = await asyncio.wait_for(queue.get(), 5)
                if snapshot.get("type") != "snapshot" or not snapshot.get("ha_connected"):
                    raise AssertionError("WSHub did not send a connected snapshot first")
                # WSHub's bus subscriber was attached first; this observer timestamps immediately
                # after its synchronous broadcast enqueues the device_update in client queues.
                hub_enqueue_times: dict[str, int] = {}
                bus.subscribe(
                    "device_update",
                    lambda event: hub_enqueue_times.__setitem__(event["context_id"], time.perf_counter_ns())
                    if event.get("alias") == alias and event.get("context_id") else None,
                )
                driver_ms: list[float] = []
                db_ms: list[float] = []
                slider_driver_done: dict[int, int] = {}
                call_original = client.call_service
                log_original = db.log_activity
                async def timed_call(*args, **kwargs):
                    start = time.perf_counter_ns()
                    service_data = args[2] if len(args) > 2 else kwargs.get("service_data") or {}
                    bri = service_data.get("brightness") if isinstance(service_data, dict) else None
                    brightness_pct = round(bri * 100 / 255) if isinstance(bri, int) else None
                    try:
                        return await call_original(*args, **kwargs)
                    finally:
                        finished = time.perf_counter_ns()
                        driver_ms.append((finished - start) / 1_000_000)
                        if brightness_pct in (35, 85):
                            slider_driver_done[brightness_pct] = finished
                async def timed_log(*args, **kwargs):
                    start = time.perf_counter_ns()
                    try:
                        return await log_original(*args, **kwargs)
                    finally:
                        db_ms.append((time.perf_counter_ns() - start) / 1_000_000)
                async def receive_ws_device_update(expected_on: bool) -> dict[str, Any]:
                    deadline = asyncio.get_running_loop().time() + 5
                    while True:
                        remaining = deadline - asyncio.get_running_loop().time()
                        if remaining <= 0:
                            raise TimeoutError("WSHub device_update queue wait expired")
                        message = await asyncio.wait_for(queue.get(), remaining)
                        if (message.get("type") == "device_update" and message.get("alias") == alias
                                and message.get("state", {}).get("on") is expected_on):
                            return message
                client.call_service = timed_call
                db.log_activity = timed_log

                lag_samples: list[float] = []
                lag_stop = asyncio.Event()
                async def monitor_loop_lag() -> None:
                    loop = asyncio.get_running_loop()
                    target = loop.time() + 0.001
                    while not lag_stop.is_set():
                        delay = target - loop.time()
                        await asyncio.sleep(delay if delay > 0 else 0)
                        now = loop.time()
                        lag_samples.append(max(0.0, now - target) * 1000)
                        target = now + 0.001
                monitor = asyncio.create_task(monitor_loop_lag())
                total_ms: list[float] = []
                push_ms: list[float] = []
                tracemalloc.start()
                memory_before, _ = tracemalloc.get_traced_memory()
                cpu_before = time.process_time()
                for i in range(FAKEHA_SAMPLES):
                    action = "turn_on" if i % 2 == 0 else "turn_off"
                    start_ns = time.perf_counter_ns()
                    result = await asyncio.wait_for(actions.execute(alias, action), timeout=5)
                    returned_ns = time.perf_counter_ns()
                    if not result.ok or not result.context_id:
                        raise AssertionError(f"FakeHA action failed: {result.to_dict()}")
                    ws_message = await receive_ws_device_update(expected_on=(action == "turn_on"))
                    enqueue_ns = hub_enqueue_times.get(result.context_id)
                    if enqueue_ns is None:
                        raise AssertionError("WSHub enqueue timestamp missing for state context")
                    if ws_message.get("type") != "device_update" or ws_message.get("alias") != alias:
                        raise AssertionError("WSHub queue returned an invalid device_update message")
                    total_ms.append((returned_ns - start_ns) / 1_000_000)
                    push_ms.append((enqueue_ns - start_ns) / 1_000_000)
                request_driver_ms = list(driver_ms)
                request_db_ms = list(db_ms)

                # Deterministic A/B/C slider burst: B should be coalesced and the driver should
                # see only A and C. Timings describe the current end-to-end coalescing behavior.
                fake.set_response_delay(0.050, ["call_service"])
                queue_samples: list[dict[str, Any]] = []
                for _ in range(5):
                    calls_before = len(fake.received_messages("call_service"))
                    done_times: dict[str, int] = {}
                    async def timed_slider(name: str, brightness: int):
                        result = await actions.execute(alias, "set_brightness", {"brightness": brightness})
                        done_times[name] = time.perf_counter_ns()
                        return result
                    burst_start = time.perf_counter_ns()
                    task_a = asyncio.create_task(timed_slider("A", 35))
                    await wait_until(lambda: len(fake.received_messages("call_service")) > calls_before)
                    task_b = asyncio.create_task(timed_slider("B", 60))
                    await asyncio.sleep(0)  # let B enter the busy lane before C is submitted
                    task_c = asyncio.create_task(timed_slider("C", 85))
                    result_a, result_b, result_c = await asyncio.wait_for(
                        asyncio.gather(task_a, task_b, task_c), timeout=5)
                    calls_after = len(fake.received_messages("call_service"))
                    if not result_b.superseded:
                        raise AssertionError(
                            "continuous slider B was not superseded by C; "
                            f"B={result_b.to_dict()}, driver_calls={calls_after - calls_before}, "
                            f"A={result_a.to_dict()}, C={result_c.to_dict()}"
                        )
                    if set(done_times) != {"A", "B", "C"}:
                        raise AssertionError("continuous slider requests did not all return")
                    if 35 not in slider_driver_done or 85 not in slider_driver_done:
                        raise AssertionError("FakeHA driver completion timestamps for A/C were not captured")
                    final_fake_state = fake.state_of(entity)
                    final_brightness = final_fake_state["attributes"].get("brightness") if final_fake_state else None
                    queue_samples.append({
                        "a_return_ms": (done_times["A"] - burst_start) / 1_000_000,
                        "b_return_ms": (done_times["B"] - burst_start) / 1_000_000,
                        "c_return_ms": (done_times["C"] - burst_start) / 1_000_000,
                        "a_driver_return_ms": (slider_driver_done[35] - burst_start) / 1_000_000,
                        "c_driver_return_ms": (slider_driver_done[85] - burst_start) / 1_000_000,
                        "a_action_return_before_c_driver_return": done_times["A"] < slider_driver_done[85],
                        "b_superseded": result_b.superseded,
                        "a_ok": result_a.ok, "c_ok": result_c.ok,
                        "driver_calls": calls_after - calls_before,
                        "final_brightness": final_brightness,
                    })
                if not all(item["a_ok"] and item["c_ok"] and item["driver_calls"] == 2
                           and isinstance(item["final_brightness"], (int, float))
                           and abs(item["final_brightness"] - 217) <= 1
                           for item in queue_samples):
                    raise AssertionError("continuous slider coalescing workload did not execute A and C only")
                fake.set_response_delay(0.004, ["call_service"])
                queue_summary = {
                    "samples": len(queue_samples),
                    "a_return_ms": quantiles_ms([item["a_return_ms"] for item in queue_samples]),
                    "b_return_ms": quantiles_ms([item["b_return_ms"] for item in queue_samples]),
                    "c_return_ms": quantiles_ms([item["c_return_ms"] for item in queue_samples]),
                    "a_action_return_before_c_driver_return_count": sum(
                        item["a_action_return_before_c_driver_return"] for item in queue_samples
                    ),
                }
                cpu_ms = (time.process_time() - cpu_before) * 1000
                memory_current, memory_peak = tracemalloc.get_traced_memory()
                tracemalloc.stop()
                lag_stop.set()
                await asyncio.wait_for(monitor, 3)
                if (len(request_driver_ms) != FAKEHA_SAMPLES or len(request_db_ms) != FAKEHA_SAMPLES
                        or len(push_ms) != FAKEHA_SAMPLES):
                    raise AssertionError("FakeHA timing sample counts do not match requests")
                if fake.errors:
                    raise AssertionError(f"FakeHA reported internal errors: {len(fake.errors)}")
                if fake.state_of(entity)["state"] != "on":
                    raise AssertionError("FakeHA final device state is incorrect")
                return {
                    "samples": FAKEHA_SAMPLES, "fixed_fakeha_call_service_delay_ms": 4,
                    "errors": 0, "driver_call_ms": quantiles_ms(request_driver_ms),
                    "activity_db_write_ms": quantiles_ms(request_db_ms),
                    "action_service_return_ms": quantiles_ms(total_ms),
                    "ws_hub_enqueue_from_request_start_ms": quantiles_ms(push_ms),
                    "continuous_slider_summary": queue_summary,
                    "continuous_slider_A_B_C": queue_samples,
                    "event_loop_lag_ms": {**quantiles_ms(lag_samples), "max": max(lag_samples, default=0)},
                    "cpu_ms_for_samples": cpu_ms,
                    "python_allocated_bytes": {"before": memory_before, "current_after": memory_current,
                                               "peak_during": memory_peak},
                    "state_correct": fake.state_of(entity)["state"] == "on",
                    "fakeha_internal_errors": len(fake.errors),
                }
            finally:
                await asyncio.wait_for(client.stop(), 5)
                if queue is not None:
                    hub.remove(queue)
                hub.detach()
                await asyncio.wait_for(db.close(), 5)


async def benchmark_reconnect_snapshot() -> dict[str, Any]:
    """Measure local FakeHA reconnect through the full entity resubscribe snapshot."""
    mapper = DeviceMapper.from_file(DEVICE_CONFIG)
    bus = EventBus()
    store = StateStore(mapper, bus)
    snapshot_counts: list[int] = []
    during_sync = [0]
    def count_sync(event):
        if event.get("sync"):
            during_sync[0] += 1
    bus.subscribe("state_changed", count_sync)
    async with local_fake_ha() as fake:
        if not fake.http_url.startswith("http://127.0.0.1:"):
            raise AssertionError("FakeHA must bind to loopback only")
        client = HAClient(fake.http_url, VALID_TOKEN, store=store, entity_ids=mapper.entity_ids(),
                          ping_interval=30, pong_timeout=2, call_timeout=3, connect_timeout=3,
                          backoff_base=0.005, backoff_max=0.02, jitter=0)
        await client.start()
        try:
            await asyncio.wait_for(client.wait_connected(3), 4)
            await wait_until(lambda: store.synced)
            timings = []
            expected_entities = len(store.raw_states())
            for _ in range(3):
                before_count = client.connect_count
                during_sync[0] = 0
                start = time.perf_counter_ns()
                await fake.drop_all_connections()
                await wait_until(
                    lambda: client.connect_count > before_count and during_sync[0] == expected_entities,
                    timeout=5,
                )
                elapsed = (time.perf_counter_ns() - start) / 1_000_000
                count = during_sync[0]
                snapshot_counts.append(count)
                timings.append(elapsed)
                if count != expected_entities:
                    raise AssertionError(f"reconnect snapshot event count mismatch: {count} != {expected_entities}")
            if fake.errors:
                raise AssertionError(f"FakeHA reported internal errors during reconnect: {len(fake.errors)}")
            return {"samples": len(timings), "snapshot_entities_expected": expected_entities,
                    "snapshot_entities_observed": snapshot_counts, "reconnect_to_full_snapshot_ms": quantiles_ms(timings),
                    "errors": len(fake.errors)}
        finally:
            await asyncio.wait_for(client.stop(), 5)


async def main() -> None:
    real_ha_variables = ("HA_REAL_URL", "HA_REAL_TOKEN", "HA_REAL_ALLOW_CONTROL", "HA_HOME_CONTROL_CONFIRM")
    if any(os.environ.get(name) for name in real_ha_variables):
        raise RuntimeError("Unset HA_REAL_* / HA_HOME_CONTROL_CONFIRM variables before running this local benchmark")
    cpu_started = time.process_time()
    wall_started = time.perf_counter()
    automation = benchmark_automations()
    discovery = benchmark_discovery()
    sqlite = await asyncio.wait_for(benchmark_sqlite(), 30)
    reloads = await asyncio.wait_for(benchmark_reload(), 120)
    control = await asyncio.wait_for(benchmark_fakeha_control(), 60)
    reconnect = await asyncio.wait_for(benchmark_reconnect_snapshot(), 30)
    result = {
        "environment": {"python": sys.version.split()[0], "platform": platform.platform(),
                        "implementation": platform.python_implementation()},
        "method": {"rounds": ROUNDS, "automation_iterations": ITERATIONS,
                   "timing": "perf_counter_ns; empirical p50/p95/p99; microbench quantiles use round averages",
                   "network": "synthetic CPU workloads plus loopback FakeHA only; never real HA or devices",
                   "fakeha": "local 127.0.0.1 with fixed 4 ms call_service delay; temporary SQLite",
                   "real_ha_environment": "must be unset by the invoking shell",
                   "percentiles": "individual samples for request paths; round averages for sync microbenchmarks"},
        "automation": automation,
        "automation_reload": reloads,
        "discovery": discovery,
        "held_state_queue": benchmark_held_event_queue(),
        "sqlite": sqlite,
        "fakeha_control": control,
        "fakeha_reconnect_snapshot": reconnect,
        "benchmark_runtime": {"wall_ms": (time.perf_counter() - wall_started) * 1000,
                              "process_cpu_ms": (time.process_time() - cpu_started) * 1000},
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
