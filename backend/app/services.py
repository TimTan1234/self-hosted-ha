"""Service container stored on ``app.state.services``."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

from app.api.auth import Authenticator
from app.core.actions import ActionService
from app.core.db import Database
from app.core.event_bus import EventBus
from app.core.mapper import DeviceMapper, SceneConfig
from app.core.state_store import StateStore
from app.settings import Settings


@dataclass
class Services:
    settings: Settings
    bus: EventBus
    mapper: DeviceMapper
    store: StateStore
    client: Any  # HAClient (or a compatible fake)
    db: Database
    actions: ActionService
    auth: Authenticator
    scenes: list[SceneConfig] = field(default_factory=list)
    hub: Any = None  # api.ws.WSHub
    automations: Any = None  # AutomationEngine | None (None when disabled)
    scene_service: Any = None  # core.scenes.SceneService
    kiosk: Any = None  # core.kiosk.KioskService
    schedules: Any = None  # core.schedules.ScheduleService
    assistant: Any = None  # assistant.service.AssistantService
    discovery: Any = None  # core.discovery.DiscoveryService
    started_at: float = field(default_factory=time.time)
