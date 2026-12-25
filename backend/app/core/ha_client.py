"""Home Assistant WebSocket client (PLAN.md section 7.3 - 7.5).

* auth handshake (``auth_required`` -> ``auth`` -> ``auth_ok``)
* auto-increment command ids matched to ``dict[id, Future]``
* ``subscribe_entities`` (optional ``entity_ids`` whitelist); events are handed to the
  :class:`StateStore` which understands the compressed format
* application level ping every ``ping_interval`` s, ``pong_timeout`` s to answer
* reconnect with exponential backoff + jitter (capped at ``backoff_max``)
* ``call_service`` over the WebSocket with a timeout; each call is registered with the
  shared :class:`OriginTracker` *before* it is sent and the returned ``context.id`` is mapped to
  its origin (``user:phone``, ``scene:x``, ``rule:sunset`` ...). Because HA sends the state diff
  before the result, the StateStore holds the matching ``state_changed`` bus event until the call
  finishes, so it always carries the right ``origin`` (design: ``app/core/origins.py``).

The client never connects at import time; call :meth:`start`.
"""

from __future__ import annotations

import asyncio
import json
import logging
import random
import time
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from typing import Any

import httpx
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed

from app.core.origins import OriginTracker
from app.core.state_store import StateStore

log = logging.getLogger(__name__)

EventHandler = Callable[[dict[str, Any]], Awaitable[None] | None]


class HAError(Exception):
    """Base class."""


class HAConnectionError(HAError):
    """Not connected / connection lost while waiting."""


class HAAuthError(HAError):
    """HA rejected the access token."""


class HATimeoutError(HAError, TimeoutError):
    """No response within the timeout."""


class HACommandError(HAError):
    """HA answered ``success: false``."""

    def __init__(self, code: str | None, message: str | None) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


@dataclass
class ServiceResult:
    context_id: str | None
    response: Any = None
    raw: dict[str, Any] | None = None


@dataclass(eq=False)
class TriggerSubscription:
    """Stable handle for a native HA trigger subscription."""

    trigger: dict[str, Any] | list[dict[str, Any]]
    handler: EventHandler
    on_error: Callable[[HAError], None] | None = None
    _id: int | None = None
    event_type: str | None = None  # set: a plain ``subscribe_events`` subscription (handler gets the whole event)

    def _on_event(self, event: dict[str, Any]) -> Awaitable[None] | None:
        if self.event_type is not None:
            return self.handler(event)
        variables = event.get("variables")
        if isinstance(variables, dict):
            return self.handler(variables)
        return None


def _target_entities(target: dict[str, Any] | None, service_data: dict[str, Any] | None) -> list[str]:
    out: list[str] = []
    for src in (target, service_data):
        value = (src or {}).get("entity_id")
        if isinstance(value, str):
            out.append(value)
        elif isinstance(value, (list, tuple)):
            out.extend(v for v in value if isinstance(v, str))
    return out


def ws_to_rest_url(ws_url: str) -> str:
    url = ws_url.rstrip("/")
    if url.endswith("/api/websocket"):
        url = url[: -len("/api/websocket")]
    if url.startswith("ws://"):
        return "http://" + url[5:]
    if url.startswith("wss://"):
        return "https://" + url[6:]
    return url


class HAClient:
    def __init__(
        self,
        url: str,
        token: str,
        *,
        store: StateStore | None = None,
        entity_ids: Iterable[str] | None = None,
        ping_interval: float = 30.0,
        pong_timeout: float = 10.0,
        call_timeout: float = 5.0,
        connect_timeout: float = 10.0,
        backoff_base: float = 1.0,
        backoff_max: float = 60.0,
        jitter: float = 0.3,
        rest_fallback: bool = False,
        rest_url: str | None = None,
        origin_cache_size: int = 2048,
    ) -> None:
        """``url`` may be http(s)://host:8123 or ws(s)://host:8123/api/websocket.

        With ``store=None`` no entity subscription is made (used by tools and for raw commands).
        ``entity_ids=None`` subscribes to every entity.
        """
        self.ws_url = _normalize_ws_url(url)
        self.rest_url = (rest_url or ws_to_rest_url(self.ws_url)).rstrip("/")
        self._token = token
        self._store = store
        self._entity_ids = sorted(set(entity_ids)) if entity_ids is not None else None
        self.ping_interval = ping_interval
        self.pong_timeout = pong_timeout
        self.call_timeout = call_timeout
        self.connect_timeout = connect_timeout
        self.backoff_base = backoff_base
        self.backoff_max = backoff_max
        self.jitter = jitter
        self.rest_fallback = rest_fallback

        self._ws: ClientConnection | None = None
        self._task: asyncio.Task[None] | None = None
        self._stopping = False
        self._connected = False
        self._connected_evt = asyncio.Event()
        self._next_id = 0
        self._send_lock = asyncio.Lock()
        self._pending: dict[int, asyncio.Future[dict[str, Any]]] = {}
        self._subs: dict[int, EventHandler] = {}
        self._sent: set[str] = set()  # entities carried by this session's subscribe_entities requests
        self._trigger_subs: dict[TriggerSubscription, None] = {}  # registration order
        self._pending_triggers: dict[int, TriggerSubscription] = {}
        # subscribe_trigger ids whose caller gave up (timeout/cancel); a late success is adopted or unsubscribed
        self._abandoned_triggers: dict[int, TriggerSubscription] = {}
        self._handler_tasks: set[asyncio.Task[Any]] = set()  # awaitable event handlers, never awaited by the reader
        self._attempt = 0
        # share the store's tracker so state_changed events know their origin (app/core/origins.py)
        self.origins = store.origins if store is not None else OriginTracker()
        self.origins.cache_size = origin_cache_size
        self._http: httpx.AsyncClient | None = None

        # observability (exposed via /health)
        self.ha_version: str | None = None
        self.connect_count = 0  # successful (re)connections
        self.disconnect_count = 0
        self.failed_attempts = 0
        self.auth_failed = False
        self.last_error: str | None = None
        self.last_connected_at: float | None = None
        self.calls_total = 0
        self.calls_failed = 0

    # ------------------------------------------------------------------ public state
    @property
    def connected(self) -> bool:
        return self._connected

    @property
    def last_event_at(self) -> float | None:
        return self._store.last_event_at if self._store is not None else None

    async def wait_connected(self, timeout: float | None = None) -> bool:
        try:
            await asyncio.wait_for(self._connected_evt.wait(), timeout)
            return True
        except asyncio.TimeoutError:
            return False

    # ------------------------------------------------------------------ lifecycle
    async def start(self) -> None:
        if self._task is not None and not self._task.done():
            return
        self._stopping = False
        self._task = asyncio.get_running_loop().create_task(self._run(), name="ha-client")

    async def stop(self) -> None:
        self._stopping = True
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self._fail_pending(HAConnectionError("client stopped"))
        for t in tuple(self._handler_tasks):
            t.cancel()
        if self._http is not None:
            await self._http.aclose()
            self._http = None

    # ------------------------------------------------------------------ backoff
    def backoff_delay(self, attempt: int) -> float:
        """Delay before reconnect attempt number ``attempt`` (0-based): 1s, 2s, 4s ... capped, jittered."""
        exponent = max(0, min(int(attempt), 62))  # 2**1024 overflows float; the cap is reached long before
        base = min(self.backoff_max, self.backoff_base * (2**exponent))
        return base * random.uniform(1.0 - self.jitter, 1.0)

    async def _run(self) -> None:
        while not self._stopping:
            auth_failed = False
            try:
                await self._session()
                self.last_error = "connection closed"
            except asyncio.CancelledError:
                raise
            except HAAuthError as exc:
                auth_failed = True
                self.auth_failed = True
                self.last_error = f"auth failed: {exc}"
                log.error("HA rejected the access token (%s); check HA_TOKEN", exc)
            except Exception as exc:  # noqa: BLE001 - keep retrying whatever happens
                self.last_error = f"{type(exc).__name__}: {exc}"
                log.warning("HA connection failed: %s", self.last_error)
            try:
                self.failed_attempts += 1
                # a bad token will not fix itself and repeated failures can trigger HA's IP ban:
                # wait the maximum back-off in that case
                attempt = 10_000 if auth_failed else self._attempt
                delay = self.backoff_delay(attempt)
                self._attempt += 1
                log.info("reconnecting to HA in %.1fs", delay)
            except Exception:  # noqa: BLE001 - the reconnect loop must never die
                log.exception("could not compute reconnect delay; using backoff_max")
                delay = self.backoff_max
            await asyncio.sleep(delay)

    # ------------------------------------------------------------------ session
    async def _session(self) -> None:
        ws = await connect(
            self.ws_url,
            open_timeout=self.connect_timeout,
            max_size=None,
            ping_interval=None,  # HA uses application level ping/pong
            proxy=None,
        )
        self._ws = ws
        self._next_id = 0
        reader: asyncio.Task[None] | None = None
        pinger: asyncio.Task[None] | None = None
        was_connected = False
        try:
            await self._authenticate(ws)
            self._attempt = 0
            self.auth_failed = False
            loop = asyncio.get_running_loop()
            reader = loop.create_task(self._read_loop(ws), name="ha-reader")
            if self._store is not None:
                await self._subscribe()
            self._connected = True
            was_connected = True
            await self._subscribe_missing()  # entities added while this session was being set up
            if self._store is not None:
                self._store.set_connected(True)
            await self._restore_triggers()
            self.connect_count += 1
            self.last_connected_at = time.time()
            self.last_error = None
            self._connected_evt.set()
            log.info("connected to Home Assistant %s", self.ha_version or "")
            pinger = loop.create_task(self._ping_loop(), name="ha-pinger")
            done, _ = await asyncio.wait({reader, pinger}, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()  # re-raise the failure that ended the session
        finally:
            self._connected = False
            self._connected_evt.clear()
            self._ws = None
            for task in (reader, pinger):
                if task is not None:
                    task.cancel()
            await asyncio.gather(*(t for t in (reader, pinger) if t is not None), return_exceptions=True)
            self._fail_pending(HAConnectionError("connection lost"))
            self._subs.clear()
            self._sent = set()
            self._abandoned_triggers.clear()  # server side subscriptions die with the connection
            for subscription in self._trigger_subs:
                subscription._id = None
            if was_connected:
                self.disconnect_count += 1
                log.warning("disconnected from Home Assistant")
            if self._store is not None:
                self._store.set_connected(False)
            try:
                await asyncio.wait_for(ws.close(), 2)
            except Exception:  # noqa: BLE001
                pass

    async def _authenticate(self, ws: ClientConnection) -> None:
        first = json.loads(await asyncio.wait_for(ws.recv(), self.connect_timeout))
        if first.get("type") != "auth_required":
            raise HAConnectionError(f"unexpected first message: {first.get('type')!r}")
        self.ha_version = first.get("ha_version")
        await ws.send(json.dumps({"type": "auth", "access_token": self._token}))
        reply = json.loads(await asyncio.wait_for(ws.recv(), self.connect_timeout))
        rtype = reply.get("type")
        if rtype == "auth_ok":
            self.ha_version = reply.get("ha_version", self.ha_version)
            return
        if rtype == "auth_invalid":
            raise HAAuthError(reply.get("message", "invalid token"))
        raise HAConnectionError(f"unexpected auth reply: {rtype!r}")

    async def _read_loop(self, ws: ClientConnection) -> None:
        try:
            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except ValueError:
                    log.warning("non-JSON frame from HA ignored")
                    continue
                await self._dispatch(msg)
        except ConnectionClosed as exc:
            raise HAConnectionError(f"connection closed: {exc}") from exc
        finally:
            # wake up anybody waiting for a response on this dead connection
            self._fail_pending(HAConnectionError("connection closed"))
        raise HAConnectionError("connection closed by HA")

    async def _dispatch(self, msg: dict[str, Any]) -> None:
        mtype, mid = msg.get("type"), msg.get("id")
        if mtype in ("result", "pong"):
            fut = self._pending.get(mid)
            if fut is not None and not fut.done():
                subscription = self._pending_triggers.get(mid)
                if subscription is not None and mtype == "result" and msg.get("success"):
                    subscription._id = mid
                    if subscription in self._trigger_subs:
                        self._subs[mid] = subscription._on_event
                fut.set_result(msg)
            elif fut is None and mtype == "result" and msg.get("success") and mid in self._abandoned_triggers:
                self._late_trigger_ack(mid, self._abandoned_triggers.pop(mid))
        elif mtype == "event":
            handler = self._subs.get(mid)
            if handler is None:
                return
            try:
                res = handler(msg.get("event") or {})
                if asyncio.iscoroutine(res):  # never block the reader on a handler
                    task = asyncio.get_running_loop().create_task(self._run_handler(res))
                    self._handler_tasks.add(task)
                    task.add_done_callback(self._handler_tasks.discard)
            except Exception:  # noqa: BLE001 - a bad event must not kill the connection
                log.exception("error handling HA event")
        else:
            log.debug("ignoring HA message type %r", mtype)

    @staticmethod
    async def _run_handler(coro: Any) -> None:
        try:
            await coro
        except Exception:  # noqa: BLE001
            log.exception("error handling HA event")

    def _late_trigger_ack(self, mid: int, subscription: TriggerSubscription) -> None:
        """subscribe_trigger succeeded after its caller timed out: adopt it if still wanted, else unsubscribe."""
        if subscription in self._trigger_subs and subscription._id is None:
            subscription._id = mid
            self._subs[mid] = subscription._on_event
            return
        task = asyncio.get_running_loop().create_task(
            self._run_handler(self._unsubscribe_id(mid)), name="ha-late-unsubscribe"
        )
        self._handler_tasks.add(task)
        task.add_done_callback(self._handler_tasks.discard)

    async def _unsubscribe_id(self, mid: int) -> None:
        try:
            await self.send_command({"type": "unsubscribe_events", "subscription": mid})
        except HAError as exc:  # dropped: HA forgets all subscriptions when the connection closes
            log.warning("could not unsubscribe abandoned HA trigger %d: %s", mid, exc)

    async def _ping_loop(self) -> None:
        while True:
            await asyncio.sleep(self.ping_interval)
            try:
                await self._request({"type": "ping"}, self.pong_timeout)
            except HATimeoutError:
                raise HAConnectionError("pong timeout") from None

    async def _subscribe(self) -> None:
        assert self._store is not None
        store = self._store
        first = True

        def on_event(event: dict[str, Any]) -> None:
            nonlocal first
            full, first = first, False
            store.apply_compressed(event, full=full)
            if full:  # snapshot applied: commands ready and store connected before any later live update is handled
                self._connected = True
                store.set_connected(True)

        payload: dict[str, Any] = {"type": "subscribe_entities"}
        if self._entity_ids:
            payload["entity_ids"] = self._entity_ids
            self._sent = set(self._entity_ids)
        msg = await self._request(payload, max(self.call_timeout, self.connect_timeout), on_event=on_event)
        if not msg.get("success", True):
            err = msg.get("error") or {}
            raise HACommandError(err.get("code"), err.get("message"))

    async def watch_entities(self, entity_ids: Iterable[str]) -> None:
        """Add entities to the subscription: the next (re)connect includes them, a live connection gets an extra
        ``subscribe_entities`` right away. No-op when everything is already subscribed (``entity_ids=None``)."""
        if self._entity_ids is None:
            return
        self._entity_ids = sorted({*self._entity_ids, *entity_ids})
        if self._connected:
            await self._subscribe_missing()

    def unwatch_entities(self, entity_ids: Iterable[str]) -> None:
        """Stop subscribing entities on the next (re)connect (the live subscription stays until then)."""
        if self._entity_ids is None:
            return
        remaining = sorted(set(self._entity_ids) - set(entity_ids))
        if remaining:  # an empty list would mean "subscribe to everything"
            self._entity_ids = remaining

    async def _subscribe_missing(self) -> None:
        """Subscribe the entities the main subscription of this session did not carry (added after it was sent)."""
        if self._store is None or self._entity_ids is None:
            return
        missing = sorted(set(self._entity_ids) - self._sent)
        if not missing:
            return
        self._sent.update(missing)  # optimistic: concurrent callers must not subscribe twice
        store = self._store
        try:  # full=False: this snapshot only adds entities, it must not drop the others
            msg = await self._request(
                {"type": "subscribe_entities", "entity_ids": missing},
                max(self.call_timeout, self.connect_timeout),
                on_event=lambda event: store.apply_compressed(event, full=False),
            )
            if not msg.get("success", True):
                raise HACommandError((msg.get("error") or {}).get("code"), (msg.get("error") or {}).get("message"))
        except HAError as exc:  # left out of _sent: the next watch call or session subscribes them again
            self._sent.difference_update(missing)
            log.warning("could not subscribe %d new HA entities live: %s", len(missing), exc)

    async def subscribe_trigger(
        self,
        trigger: dict[str, Any] | list[dict[str, Any]],
        handler: EventHandler,
        *,
        on_error: Callable[[HAError], None] | None = None,
    ) -> TriggerSubscription:
        """Subscribe to HA trigger variables. While offline, register for the next session.

        Immediate failures are raised. Failures after offline registration or on reconnect
        are reported via ``on_error``.
        """
        try:
            json.dumps(trigger)
        except (TypeError, ValueError) as exc:
            raise HACommandError("invalid_trigger", f"trigger is not JSON serializable: {exc}") from exc
        subscription = TriggerSubscription(trigger, handler, on_error)
        self._trigger_subs[subscription] = None
        if self._connected:
            try:
                await self._subscribe_trigger(subscription)
            except (HAConnectionError, HATimeoutError) as exc:
                # transport failure: keep the desired subscription, the next session restores it
                log.warning("HA trigger subscription deferred to the next connect: %s", exc)
            except (Exception, asyncio.CancelledError):
                await self.unsubscribe_trigger(subscription)
                raise
        return subscription

    async def subscribe_event(
        self, event_type: str, handler: EventHandler, *, on_error: Callable[[HAError], None] | None = None
    ) -> TriggerSubscription:
        """Subscribe to an HA bus event type; restored on reconnect and handled like :meth:`subscribe_trigger`."""
        subscription = TriggerSubscription({"event_type": event_type}, handler, on_error, event_type=event_type)
        self._trigger_subs[subscription] = None
        if self._connected:
            try:
                await self._subscribe_trigger(subscription)
            except (HAConnectionError, HATimeoutError) as exc:
                log.warning("HA event subscription deferred to the next connect: %s", exc)
            except (Exception, asyncio.CancelledError):
                await self.unsubscribe_trigger(subscription)
                raise
        return subscription

    async def unsubscribe_trigger(self, subscription: TriggerSubscription) -> None:
        """Remove a handle from this and future sessions."""
        if subscription in self._trigger_subs:
            del self._trigger_subs[subscription]
            await self._unsubscribe_trigger(subscription)

    async def _unsubscribe_trigger(self, subscription: TriggerSubscription) -> None:
        mid, subscription._id = subscription._id, None
        if mid is None or not self._connected or self._ws is None:
            return
        self._subs.pop(mid, None)
        try:
            await self.send_command({"type": "unsubscribe_events", "subscription": mid})
        except HAError as exc:
            log.warning("could not unsubscribe HA trigger %d: %s", mid, exc)

    async def _subscribe_trigger(self, subscription: TriggerSubscription) -> None:
        payload = (
            {"type": "subscribe_events", "event_type": subscription.event_type}
            if subscription.event_type is not None
            else {"type": "subscribe_trigger", "trigger": subscription.trigger}
        )
        msg = await self._request(
            payload,
            self.call_timeout,
            trigger_subscription=subscription,
        )
        if not msg.get("success"):
            err = msg.get("error") or {}
            raise HACommandError(err.get("code"), err.get("message"))
        if subscription not in self._trigger_subs:  # removed while awaiting the result
            await self._unsubscribe_trigger(subscription)

    async def _restore_triggers(self) -> None:
        for subscription in tuple(self._trigger_subs):
            if subscription not in self._trigger_subs:
                continue
            try:
                await self._subscribe_trigger(subscription)
            except HAConnectionError:
                raise  # session is dead; the rest is restored on the next one
            except Exception as exc:  # noqa: BLE001 - one bad trigger must not tear down the connection
                log.warning("could not subscribe HA trigger: %s", exc)
                if subscription in self._trigger_subs and subscription.on_error is not None:
                    try:
                        subscription.on_error(exc if isinstance(exc, HAError) else HACommandError("error", str(exc)))
                    except Exception:  # noqa: BLE001 - keep restoring other subscriptions
                        log.exception("error reporting HA trigger subscription failure")

    def _fail_pending(self, exc: Exception) -> None:
        pending, self._pending = self._pending, {}
        self._pending_triggers.clear()
        for fut in pending.values():
            if not fut.done():
                fut.set_exception(exc)

    # ------------------------------------------------------------------ requests
    async def _request(
        self, payload: dict[str, Any], timeout: float, *, on_event: EventHandler | None = None,
        trigger_subscription: TriggerSubscription | None = None,
    ) -> dict[str, Any]:
        """Send a command and return the raw response message (``result`` or ``pong``)."""
        ws = self._ws
        if ws is None:
            raise HAConnectionError("not connected to Home Assistant")
        fut: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        mid = None
        try:
            async with self._send_lock:  # ids must reach HA in increasing order
                if ws is not self._ws:
                    raise HAConnectionError("connection lost")
                self._next_id += 1
                mid = self._next_id
                self._pending[mid] = fut
                if on_event is not None:
                    self._subs[mid] = on_event
                if trigger_subscription is not None:
                    self._pending_triggers[mid] = trigger_subscription
                await ws.send(json.dumps({"id": mid, **payload}))
            return await asyncio.wait_for(fut, timeout)
        except ConnectionClosed as exc:
            raise HAConnectionError(f"connection closed: {exc}") from exc
        except asyncio.TimeoutError:
            if mid is not None and trigger_subscription is not None and ws is self._ws:
                self._abandoned_triggers[mid] = trigger_subscription
            raise HATimeoutError(f"no response to {payload.get('type')!r} within {timeout}s") from None
        except asyncio.CancelledError:
            if mid is not None and trigger_subscription is not None and ws is self._ws:
                self._abandoned_triggers[mid] = trigger_subscription
            raise
        finally:
            if mid is not None and ws is self._ws:
                self._pending.pop(mid, None)
                self._pending_triggers.pop(mid, None)

    async def send_command(self, payload: dict[str, Any], timeout: float | None = None) -> Any:
        """Send any WS command and return its ``result`` (raises :class:`HACommandError`)."""
        msg = await self._request(payload, timeout if timeout is not None else self.call_timeout)
        if not msg.get("success", True):
            err = msg.get("error") or {}
            raise HACommandError(err.get("code"), err.get("message"))
        return msg.get("result")

    async def call_service(
        self,
        domain: str,
        service: str,
        service_data: dict[str, Any] | None = None,
        *,
        target: dict[str, Any] | None = None,
        origin: str = "user",
        timeout: float | None = None,
    ) -> ServiceResult:
        """Call a HA service over the WebSocket (5s default timeout).

        Raises :class:`HATimeoutError`, :class:`HACommandError`, :class:`HAConnectionError`.
        On success ``context_id`` is recorded in the origin map (see :meth:`origin_of`).
        """
        self.calls_total += 1
        try:
            if not self._connected:
                if self.rest_fallback:
                    return await self._call_service_rest(domain, service, service_data, target, timeout)
                raise HAConnectionError("not connected to Home Assistant")
            payload: dict[str, Any] = {"type": "call_service", "domain": domain, "service": service}
            if service_data:
                payload["service_data"] = service_data
            if target:
                payload["target"] = target
            # Register BEFORE sending: HA's state diff overtakes the result (see origins.py).
            token = self.origins.begin(_target_entities(target, service_data), origin)
            try:
                result = await self.send_command(payload, timeout)
                result = result if isinstance(result, dict) else {}
                cid = (result.get("context") or {}).get("id")
                self.origins.resolve(token, cid)
            finally:
                self.origins.finish(token)  # releases held state_changed events
            return ServiceResult(cid, result.get("response"), result)
        except HAError:
            self.calls_failed += 1
            raise

    async def _call_service_rest(self, domain, service, data, target, timeout) -> ServiceResult:
        body = dict(data or {})
        if target:
            body.update(target)
        http = self._http_client()
        try:
            resp = await http.post(
                f"{self.rest_url}/api/services/{domain}/{service}", json=body, timeout=timeout or self.call_timeout
            )
        except httpx.TimeoutException:
            raise HATimeoutError("REST call_service timed out") from None
        except httpx.HTTPError as exc:
            raise HAConnectionError(f"REST call_service failed: {exc}") from exc
        if resp.status_code >= 400:
            raise HACommandError(str(resp.status_code), resp.text[:200])
        return ServiceResult(None, None, {"rest": True})

    # ------------------------------------------------------------------ origins (7.5)
    def origin_of(self, context_id: str | None) -> str | None:
        """Who triggered the context (``user:phone``, ``scene:x``, ``rule:x``) or None (physical / HA UI)."""
        return self.origins.origin_of(context_id)

    # ------------------------------------------------------------------ REST helpers
    def _http_client(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(headers={"Authorization": f"Bearer {self._token}"}, trust_env=False)
        return self._http

    async def fetch_camera(self, entity_id: str, timeout: float = 10.0) -> tuple[bytes, str]:
        """Fetch a camera snapshot via ``/api/camera_proxy`` (token never leaves the backend)."""
        try:
            resp = await self._http_client().get(
                f"{self.rest_url}/api/camera_proxy/{entity_id}", timeout=timeout
            )
        except httpx.TimeoutException:
            raise HATimeoutError("camera_proxy timed out") from None
        except httpx.HTTPError as exc:
            raise HAConnectionError(f"camera_proxy failed: {exc}") from exc
        if resp.status_code >= 400:
            raise HACommandError(str(resp.status_code), "camera_proxy error")
        return resp.content, resp.headers.get("content-type", "image/jpeg")


def _normalize_ws_url(url: str) -> str:
    url = url.strip().rstrip("/")
    if url.startswith("http://"):
        url = "ws://" + url[7:]
    elif url.startswith("https://"):
        url = "wss://" + url[8:]
    if not url.endswith("/api/websocket"):
        url += "/api/websocket"
    return url
