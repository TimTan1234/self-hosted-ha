"""FastAPI entry point.

    uvicorn app.main:create_app --factory --host 0.0.0.0 --port 8000

``create_app(settings)`` builds a fully wired app without connecting to anything; the HA
connection task and SQLite are started in the lifespan. Pass ``ha_client_factory`` to inject a
different client (it receives ``(settings, store, entity_ids)``).
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.api import assistant_routes, discovery_routes, kiosk_routes, routes, ws
from app.api.limits import BodyLimitMiddleware
from app.api.auth import Authenticator, WebSocketAuthMiddleware, metrics_router, protect_credential_logs
from app.automations.engine import AutomationEngine, discover_rules, required_entities
from app.assistant.errors import AssistantError
from app.assistant.service import AssistantService
from app.core.actions import ActionService
from app.core.control_review import power_conflicts
from app.core.db import Database
from app.core.event_bus import EventBus
from app.core.ha_client import HAClient
from app.core.mapper import DeviceMapper, load_scenes
from app.core.discovery import DiscoveryError, DiscoveryService
from app.core.kiosk import KioskService
from app.core.scenes import SceneService, db_is_seeded
from app.core.schedules import ScheduleService
from app.core.state_store import StateStore
from app.drivers import DriverRouter, HADriver
from app.drivers.feyree import FeyreeDriver
from app.logging_setup import configure_logging
from app.services import Services
from app.settings import Settings

log = logging.getLogger(__name__)

HAClientFactory = Callable[[Settings, StateStore, list[str]], Any]


def default_ha_client_factory(settings: Settings, store: StateStore, entity_ids: list[str]) -> HAClient:
    return HAClient(
        settings.ha_url,
        settings.ha_token,
        store=store,
        entity_ids=entity_ids or None,
        ping_interval=settings.ha_ping_interval,
        pong_timeout=settings.ha_pong_timeout,
        call_timeout=settings.ha_call_timeout,
        connect_timeout=settings.ha_connect_timeout,
        backoff_base=settings.ha_backoff_base,
        backoff_max=settings.ha_backoff_max,
        rest_fallback=settings.ha_rest_fallback,
    )


def build_services(
    settings: Settings, ha_client_factory: HAClientFactory | None = None, gemini_transport: Any = None
) -> Services:
    bus = EventBus()
    mapper = DeviceMapper.from_file(settings.devices_path)
    scenes: list[Any] = []  # filled from the DB at startup
    # scenes.yaml is read (and validated, failing fast) only while the DB has never been seeded
    seed = [] if db_is_seeded(settings.db_path) else load_scenes(settings.scenes_path, mapper)
    store = StateStore(mapper, bus)
    rules = discover_rules(
        settings.automations_dir, include_demo=settings.automations_demo_rules
    ) if settings.automations_enabled else []
    # sun.sun is subscribed internally (sun triggers / darkness checks) even if not in devices.yaml
    reload_enabled = settings.automations_enabled and settings.automations_reload
    entity_ids = sorted(set(mapper.entity_ids()) | required_entities(rules, reload_enabled=reload_enabled))
    ha_client = (ha_client_factory or default_ha_client_factory)(settings, store, entity_ids)
    feyree = None
    if settings.feyree_url:
        feyree = FeyreeDriver(
            settings.feyree_url, settings.feyree_token, store, mapper,
            call_timeout=settings.feyree_call_timeout,
            backoff_base=settings.feyree_backoff_base, backoff_max=settings.feyree_backoff_max,
        )
    elif mapper.entity_ids("feyree"):
        log.warning("devices.yaml has source: feyree devices but FEYREE_URL is not set: they stay unavailable")
    client = DriverRouter(HADriver(ha_client), mapper, feyree)
    db = Database(settings.db_path)
    tokens = settings.token_map()
    if settings.auth_enabled and not tokens:
        log.warning("no static admin tokens configured (API_TOKENS): token management is CLI-only")
    if not settings.auth_enabled:
        log.warning("frontend authentication is DISABLED")
    services = Services(
        settings=settings,
        bus=bus,
        mapper=mapper,
        store=store,
        client=client,
        db=db,
        actions=ActionService(client, mapper, db, bus, store),
        auth=Authenticator(
            tokens, settings.auth_enabled, db=db,
            tailscale_auth_enabled=settings.tailscale_auth_enabled,
            tailscale_trusted_proxies=settings.tailscale_trusted_proxies,
        ),
        scenes=scenes,
    )
    edit_lock = asyncio.Lock()  # one lock for scene/schedule edits: reference checks stay consistent
    services.scene_service = SceneService(
        db, mapper, store, bus, scenes, lock=edit_lock,
        seed=lambda: seed,
    )
    services.schedules = ScheduleService(
        db, mapper, store, services.actions, bus, scenes, timezone=settings.timezone, lock=edit_lock
    )
    services.scene_service.schedules = services.schedules
    services.kiosk = KioskService(
        db, mapper, store, bus, scenes,
        wallpaper_dir=settings.wallpaper_dir, max_bytes=settings.wallpaper_max_bytes,
    )
    services.discovery = DiscoveryService(services, lock=edit_lock)
    services.assistant = AssistantService(services, transport=gemini_transport)
    services.hub = ws.WSHub(services)
    if settings.automations_enabled:
        services.automations = AutomationEngine(
            store=store,
            mapper=mapper,
            actions=services.actions,
            db=db,
            bus=bus,
            scenes=scenes,
            rules=rules,
            timezone=settings.timezone,
            default_timeout=settings.automations_timeout,
            rules_dir=settings.automations_dir,
            reload_enabled=reload_enabled,
            include_demo=settings.automations_demo_rules,
        )
    services.scene_service.engine = services.automations  # None when automations are disabled
    return services


def create_app(
    settings: Settings | None = None,
    *,
    ha_client_factory: HAClientFactory | None = None,
    start_ha: bool = True,
    gemini_transport: Any = None,
) -> FastAPI:
    """Application factory. ``start_ha=False`` skips the HA connection task (API-only tests);
    ``gemini_transport`` (an httpx transport, e.g. ``MockTransport``) replaces the network for the Gemini client."""
    settings = settings or Settings.load()
    configure_logging(settings.log_level, settings.log_json)
    protect_credential_logs()
    services = build_services(settings, ha_client_factory, gemini_transport)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        s = services
        ha_started = engine_started = hub_attached = False
        try:
            await s.db.connect()
            await s.discovery.load()  # devices added through discovery: after devices.yaml, before the overrides
            if s.automations is not None:  # the engine validated its rules before these devices existed
                await s.automations.revalidate_rules()
            s.mapper.set_name_overrides(await s.db.load_device_names())
            s.mapper.set_display_overrides(await s.db.load_device_display())
            s.mapper.set_room_overrides(await s.db.load_device_rooms())
            s.mapper.set_favorite_overrides(await s.db.load_device_favorites())
            s.mapper.set_favorite_order(await s.db.load_device_favorite_order())
            for alias, (entity, threshold) in (await s.db.load_filter_reminders()).items():
                s.mapper.set_filter_reminder(alias, entity, threshold)
            for alias in s.mapper.aliases:
                s.store.refresh_alias(alias)
            await s.scene_service.load()  # seeds from scenes.yaml once; DB is the source afterwards
            await s.kiosk.start()
            s.hub.attach()
            hub_attached = True
            if s.automations is not None:
                await s.automations.start()
                engine_started = True
            await s.discovery.start()
            if start_ha:
                await s.client.start()
                ha_started = True
            await s.schedules.start()  # cron fires only once drivers are up
            for warning in power_conflicts(s):
                log.warning("%s", warning)
            try:
                await s.assistant.start()  # handles its own failures; this is only the last line of defence
            except Exception:  # noqa: BLE001
                log.exception("assistant start failed; the hub keeps running")
            log.info("backend started: %d devices, HA at %s", len(s.mapper.aliases), settings.ha_url)
            yield
        finally:
            try:
                await s.assistant.stop()  # scheduler + in-flight jobs first, before services close
            except Exception:  # noqa: BLE001
                log.exception("assistant stop failed")
            await s.discovery.stop()
            await s.kiosk.stop()
            await s.schedules.stop()  # before the drivers close; waits (bounded) for running schedules
            if ha_started:
                await s.client.stop()
            if engine_started:
                await s.automations.stop()
            if hub_attached:
                s.hub.detach()
            await s.actions.aclose()
            await s.bus.aclose()
            await s.db.close()

    app = FastAPI(title="Smart Home Hub", version="0.1.0", lifespan=lifespan)
    app.state.services = services

    @app.exception_handler(AssistantError)
    async def _assistant_error(_: Request, exc: AssistantError) -> JSONResponse:
        return JSONResponse({"code": exc.code, "message": exc.message}, status_code=exc.status)

    @app.exception_handler(DiscoveryError)
    async def _discovery_error(_: Request, exc: DiscoveryError) -> JSONResponse:
        return JSONResponse({"code": exc.code, "message": exc.message}, status_code=exc.status)

    app.add_middleware(WebSocketAuthMiddleware, auth=services.auth)
    app.add_middleware(BodyLimitMiddleware)
    app.include_router(routes.public_router)
    app.include_router(routes.router)
    app.include_router(discovery_routes.router)
    app.include_router(discovery_routes.devices_router)
    app.include_router(kiosk_routes.router)
    app.include_router(kiosk_routes.public_router)
    app.include_router(assistant_routes.router)
    app.include_router(assistant_routes.public_router)
    app.include_router(routes.token_router)
    app.include_router(metrics_router)
    app.include_router(ws.router)
    return app


def __getattr__(name: str) -> Any:  # allows ``uvicorn app.main:app`` without import-time side effects
    if name == "app":
        return create_app()
    raise AttributeError(name)
