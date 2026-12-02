"""Driver layer (PLAN.md Phase 3.5): who talks to which backend system.

A driver feeds device state into the :class:`~app.core.state_store.StateStore` and executes service
calls. The state store, event bus, origin tracking and activity log are shared by all drivers.
``ActionService`` only sees :class:`DriverRouter`, which sends a call to the driver owning the entity
(``source`` in devices.yaml: ``ha`` default, ``feyree``).
"""

from __future__ import annotations

from typing import Any

from app.core.mapper import DeviceMapper


class DriverError(Exception):
    """A non-HA driver call failed. ``code`` becomes the action error code (e.g. ``rate_limited``)."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class HADriver:
    """The existing HAClient, unchanged. Unknown attributes (send_command, fetch_camera, health fields) pass through."""

    def __init__(self, client: Any) -> None:
        self.client = client

    async def start(self) -> None:
        await self.client.start()

    async def stop(self) -> None:
        await self.client.stop()

    async def call_service(self, domain: str, service: str, data: dict[str, Any] | None = None, *, target: dict[str, Any] | None = None, origin: str = "user", **kw: Any) -> Any:
        return await self.client.call_service(domain, service, data, target=target, origin=origin, **kw)

    def __getattr__(self, name: str) -> Any:
        return getattr(self.client, name)


class DriverRouter:
    """``Services.client``: routes calls by entity source, starts/stops all drivers."""

    def __init__(self, ha: HADriver, mapper: DeviceMapper, feyree: Any | None = None) -> None:
        self.ha = ha
        self.feyree = feyree
        self._mapper = mapper

    async def start(self) -> None:
        await self.ha.start()
        if self.feyree is not None:
            await self.feyree.start()

    async def stop(self) -> None:
        if self.feyree is not None:
            await self.feyree.stop()
        await self.ha.stop()

    async def call_service(self, domain: str, service: str, data: dict[str, Any] | None = None, *, target: dict[str, Any] | None = None, origin: str = "user", **kw: Any) -> Any:
        entity = (target or {}).get("entity_id")
        if isinstance(entity, str) and self._mapper.source_of(entity) == "feyree":
            if self.feyree is None:
                raise DriverError("driver_unavailable", "Feyree driver is disabled (FEYREE_URL not set)")
            return await self.feyree.call_service(domain, service, data, target=target, origin=origin)
        return await self.ha.call_service(domain, service, data, target=target, origin=origin, **kw)

    def __getattr__(self, name: str) -> Any:  # health fields, send_command, fetch_camera ... -> HA
        return getattr(self.ha, name)
