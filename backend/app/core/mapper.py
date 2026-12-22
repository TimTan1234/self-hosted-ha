"""devices.yaml / scenes.yaml parsing and HA raw state -> business model mapping."""

from __future__ import annotations

import logging
import re
from collections import defaultdict
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal

import yaml
from pydantic import BaseModel, Field, ValidationError, field_validator

from app.core.capabilities import CAPABILITIES, build_state, get_capability
from app.core.scene_auto import AutoConfig, AutoStatus

if TYPE_CHECKING:  # pragma: no cover
    from app.core.state_store import EntityState

log = logging.getLogger(__name__)


FEYREE_TYPES = frozenset({"ev_charger", "vehicle"})


def _filter_level(raw: "EntityState | None", state: dict[str, Any], label: str) -> float | None:
    """Use the unrounded percentage. Invalid or elapsed-life readings must not raise a low alert."""
    if (not raw or not state["available"] or state["unit"] != "%"
            or state["device_class"] in ("battery", "humidity", "moisture")
            or re.search(r"used|consumed|usage|humidity|battery|已用|已使用|消耗|湿度|电量", label)):
        return None
    try:
        value = float(raw.state)
    except (TypeError, ValueError, OverflowError):
        return None
    return value if 0 <= value <= 100 else None


#: values a device can be *displayed as* (display only: type/actions never change)
DISPLAY_AS = ("light", "fan", "plug", "switch", "purifier", "heater", "tv", "speaker")


class ConfigError(ValueError):
    """Invalid devices.yaml / scenes.yaml."""


class RoomConfig(BaseModel):
    id: str
    name: str
    icon: str | None = None
    order: int | None = None


class DeviceConfig(BaseModel):
    entity: str
    name: str | None = None
    room: str | None = None
    type: str
    favorite: bool = False
    protect_power: bool = False
    source: Literal["ha", "feyree"] = "ha"  # which driver owns the entity (app/drivers)
    options: dict[str, Any] = Field(default_factory=dict)
    display_as: str | None = None  # optional display override (one of DISPLAY_AS)

    @field_validator("display_as")
    @classmethod
    def _known_display(cls, v: str | None) -> str | None:
        if v is not None and v not in DISPLAY_AS:
            raise ValueError(f"unknown display_as '{v}' (known: {', '.join(DISPLAY_AS)})")
        return v

    @field_validator("type")
    @classmethod
    def _known_type(cls, v: str) -> str:
        if v not in CAPABILITIES:
            raise ValueError(f"unknown device type '{v}' (known: {', '.join(CAPABILITIES)})")
        return v

    @field_validator("entity")
    @classmethod
    def _entity_format(cls, v: str) -> str:
        if "." not in v:
            raise ValueError(f"'{v}' is not a valid entity_id")
        return v


class SceneActionConfig(BaseModel):
    device: str
    action: str
    params: dict[str, Any] = Field(default_factory=dict)


class SceneConfig(BaseModel):
    id: str
    name: str
    icon: str | None = None
    actions: list[SceneActionConfig] = Field(default_factory=list)
    order: int = 0
    auto: AutoConfig | None = None  # run the scene on device conditions (core/scene_auto.py)
    auto_status: AutoStatus | None = None  # runtime only


def check_device(alias: str, cfg: DeviceConfig, room_ids: set[str]) -> None:
    """Validate one device against the rooms and its capability; raises :class:`ConfigError`."""
    if cfg.protect_power and cfg.type != "switch":
        raise ConfigError(f"device '{alias}': protect_power requires a switch")
    if cfg.room is not None and cfg.room not in room_ids:
        raise ConfigError(f"device '{alias}' references unknown room '{cfg.room}'")
    domain = cfg.entity.split(".", 1)[0]
    cap = get_capability(cfg.type)
    if (cfg.type in FEYREE_TYPES) != (cfg.source == "feyree"):
        raise ConfigError(f"device '{alias}': type '{cfg.type}' requires source '{'feyree' if cfg.type in FEYREE_TYPES else 'ha'}'")
    if domain not in cap.domains:
        raise ConfigError(
            f"device '{alias}': type '{cfg.type}' does not support entity domain '{domain}' ({cfg.entity})"
        )


class DeviceMapper:
    def __init__(self, rooms: list[RoomConfig] | None = None, devices: dict[str, DeviceConfig] | None = None):
        self._rooms = list(rooms or [])
        self._devices = dict(devices or {})
        self._parents: dict[str, str] = {}  # alias -> main alias of its physical HA device (set by discovery)
        self._name_overrides: dict[str, str] = {}  # user renames (persisted by the db layer)
        self._display_overrides: dict[str, str] = {}  # user "display as" choices (persisted by the db layer)
        self._room_overrides: dict[str, str] = {}  # user room moves (persisted by the db layer)
        self._favorite_overrides: dict[str, bool] = {}  # user favorite pins (persisted by the db layer)
        self._favorite_order: dict[str, int] = {}  # user favorite sort positions (persisted by the db layer)
        self._filter_reminders: dict[str, int] = {}
        room_ids = {r.id for r in self._rooms}
        if len(room_ids) != len(self._rooms):
            raise ConfigError("duplicate room ids in devices.yaml")
        self._by_entity: dict[str, list[str]] = defaultdict(list)
        self._source_of: dict[str, str] = {}
        self._discovered: set[str] = set()  # aliases added at runtime through discovery (stored in the DB)
        for alias, cfg in self._devices.items():
            check_device(alias, cfg, room_ids)
            self._by_entity[cfg.entity].append(alias)
            self._source_of[cfg.entity] = cfg.source

    # ---- construction -------------------------------------------------------------
    @classmethod
    def from_dict(cls, data: dict[str, Any] | None) -> "DeviceMapper":
        data = data or {}
        try:
            rooms = [RoomConfig.model_validate(r) for r in data.get("rooms") or []]
            devices = {
                str(alias): DeviceConfig.model_validate(cfg) for alias, cfg in (data.get("devices") or {}).items()
            }
        except ValidationError as exc:
            raise ConfigError(f"invalid devices config: {exc}") from exc
        return cls(rooms, devices)

    @classmethod
    def from_file(cls, path: Path | str) -> "DeviceMapper":
        path = Path(path)
        if not path.is_file():
            log.warning("devices file %s not found; starting with no devices", path)
            return cls()
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
        except yaml.YAMLError as exc:
            raise ConfigError(f"cannot parse {path}: {exc}") from exc
        return cls.from_dict(data)

    # ---- lookups ------------------------------------------------------------------
    @property
    def aliases(self) -> list[str]:
        return list(self._devices)

    def get(self, alias: str) -> DeviceConfig | None:
        return self._devices.get(alias)

    def add_device(self, alias: str, cfg: DeviceConfig, *, discovered: bool = True) -> None:
        """Hot-add one device (validated like devices.yaml); raises :class:`ConfigError`."""
        if alias in self._devices:
            raise ConfigError(f"device alias '{alias}' already exists")
        check_device(alias, cfg, {r.id for r in self._rooms})
        self._devices[alias] = cfg
        self._by_entity[cfg.entity].append(alias)
        self._source_of[cfg.entity] = cfg.source
        if discovered:
            self._discovered.add(alias)

    def remove_device(self, alias: str) -> None:
        """Drop a device and its name/room/display overrides."""
        cfg = self._devices.pop(alias)
        aliases = self._by_entity[cfg.entity]
        aliases.remove(alias)
        if not aliases:
            del self._by_entity[cfg.entity]
            self._source_of.pop(cfg.entity, None)
        self._discovered.discard(alias)
        for overrides in (
            self._name_overrides,
            self._display_overrides,
            self._room_overrides,
            self._favorite_overrides,
            self._favorite_order,
            self._filter_reminders,
        ):
            overrides.pop(alias, None)

    def is_discovered(self, alias: str) -> bool:
        return alias in self._discovered

    def entity_ids(self, source: str = "ha") -> list[str]:
        return sorted(e for e in self._by_entity if self._source_of[e] == source)

    def source_of(self, entity_id: str) -> str:
        return self._source_of.get(entity_id, "ha")

    def aliases_for_entity(self, entity_id: str) -> list[str]:
        return list(self._by_entity.get(entity_id, ()))

    def rooms_list(self) -> list[dict[str, Any]]:
        indexed = list(enumerate(self._rooms))
        indexed.sort(key=lambda p: (p[1].order if p[1].order is not None else 1000 + p[0], p[0]))
        return [
            {"id": r.id, "name": r.name, "icon": r.icon, "order": n + 1} for n, (_, r) in enumerate(indexed)
        ]

    def set_parents(self, parents: dict[str, str]) -> None:
        self._parents = dict(parents)

    def set_name_overrides(self, overrides: dict[str, str]) -> None:
        self._name_overrides = {a: n for a, n in overrides.items() if a in self._devices}

    def set_name_override(self, alias: str, name: str | None) -> None:
        if name is None:
            self._name_overrides.pop(alias, None)
        else:
            self._name_overrides[alias] = name

    def display_of(self, alias: str) -> str | None:
        return self._display_overrides.get(alias, self._devices[alias].display_as)

    def set_display_overrides(self, overrides: dict[str, str]) -> None:
        good: dict[str, str] = {}
        for alias, value in overrides.items():
            if alias in self._devices and value in DISPLAY_AS:
                good[alias] = value
            else:
                log.warning("ignoring display override %s -> '%s' (unknown device or value)", alias, value)
        self._display_overrides = good

    def set_display_override(self, alias: str, value: str | None) -> None:
        if value is None:
            self._display_overrides.pop(alias, None)
        else:
            self._display_overrides[alias] = value

    def has_room(self, room_id: str) -> bool:
        return any(r.id == room_id for r in self._rooms)

    def room_of(self, alias: str) -> str | None:
        """Effective room: user override, else devices.yaml."""
        return self._room_overrides.get(alias, self._devices[alias].room)

    def set_room_overrides(self, overrides: dict[str, str]) -> None:
        """Ignore (with a warning) overrides for unknown devices or rooms that no longer exist."""
        good: dict[str, str] = {}
        for alias, room in overrides.items():
            if alias in self._devices and self.has_room(room):
                good[alias] = room
            else:
                log.warning("ignoring room override %s -> '%s' (unknown device or room)", alias, room)
        self._room_overrides = good

    def set_room_override(self, alias: str, room: str | None) -> None:
        if room is None:
            self._room_overrides.pop(alias, None)
        else:
            self._room_overrides[alias] = room

    def power_protected(self, alias: str) -> bool:
        cfg = self.get(alias)
        return bool(cfg and cfg.type == "switch" and any(
            self._devices[a].protect_power for a in self._by_entity[cfg.entity]
        ))

    def requires_power_confirmation(self, alias: str, action: str) -> bool:
        return action in ("turn_off", "toggle") and self.power_protected(alias)

    def favorite_of(self, alias: str) -> bool:
        """Effective favorite flag: user override, else devices.yaml."""
        return self._favorite_overrides.get(alias, self._devices[alias].favorite)

    def set_favorite_overrides(self, overrides: dict[str, bool]) -> None:
        good: dict[str, bool] = {}
        for alias, value in overrides.items():
            if alias in self._devices:
                good[alias] = bool(value)
        self._favorite_overrides = good

    def set_favorite_override(self, alias: str, value: bool | None) -> None:
        if value is None:
            self._favorite_overrides.pop(alias, None)
            self._favorite_order.pop(alias, None)
        else:
            self._favorite_overrides[alias] = bool(value)
            if not value:
                self._favorite_order.pop(alias, None)

    def favorite_order_of(self, alias: str) -> int | None:
        return self._favorite_order.get(alias)

    def set_favorite_order(self, order: dict[str, int]) -> None:
        self._favorite_order = {a: int(pos) for a, pos in order.items() if a in self._devices}

    def set_filter_reminder(self, alias: str, entity: str, threshold: int | None) -> None:
        cfg = self.get(alias)
        if cfg and cfg.type == "sensor" and cfg.entity == entity:
            if threshold is None:
                self._filter_reminders.pop(alias, None)
            else:
                self._filter_reminders[alias] = threshold

    def default_name(self, alias: str, raw: "EntityState | None") -> str:
        """devices.yaml name > HA friendly_name (not for feyree) > alias."""
        cfg = self._devices[alias]
        if cfg.name and cfg.name.strip():
            return cfg.name.strip()
        if cfg.source == "ha" and raw is not None:
            friendly = raw.attributes.get("friendly_name")
            if isinstance(friendly, str) and friendly.strip():
                return friendly.strip()
        return alias

    # ---- state mapping -----------------------------------------------------------
    def device_state(self, alias: str, raw: "EntityState | None") -> dict[str, Any]:
        """Full business model for one device (meta + capability state)."""
        cfg = self._devices[alias]
        cap = get_capability(cfg.type)
        icon = raw.attributes.get("icon") if raw is not None else None
        default_name = self.default_name(alias, raw)
        state = build_state(cfg.type, raw, cfg.options)
        if cfg.type == "sensor":
            label = f"{alias} {cfg.entity} {default_name}".lower()
            if alias in self._filter_reminders or re.search(r"filter|滤芯|滤网|濾芯|濾網", label):
                state.update(filter_level=_filter_level(raw, state, label), filter_threshold=self._filter_reminders.get(alias))
        elif cfg.type == "binary_sensor" and raw and raw.state in ("on", "off"):
            # Presence sensors can detect a seated person. Motion-only sensors cannot.
            kind = state["device_class"]
            if kind in ("occupancy", "presence") or (
                not kind and re.search(r"(?:^|[._ ])(?:occupancy|presence)(?:$|[._ ])", f"{alias} {cfg.entity}")
            ):
                state["occupied"] = state["active"]
        return {
            "alias": alias,
            "name": self._name_overrides.get(alias, default_name),
            "default_name": default_name,
            "name_overridden": alias in self._name_overrides,
            "room": self.room_of(alias),
            "default_room": cfg.room,
            "room_overridden": alias in self._room_overrides,
            "display_as": self.display_of(alias),
            "default_display_as": cfg.display_as,
            "display_overridden": alias in self._display_overrides,
            "type": cfg.type,
            **({"protect_power": True} if self.power_protected(alias) else {}),
            "favorite": self.favorite_of(alias),
            "favorite_order": self.favorite_order_of(alias),
            "discovered": alias in self._discovered,
            "parent": self._parents.get(alias),
            "icon": icon,
            "options": cfg.options,
            "actions": list(cap.actions_for(raw, cfg.options)),
            **state,
        }


def load_scenes(path: Path | str, mapper: DeviceMapper | None = None) -> list[SceneConfig]:
    """Parse scenes.yaml; with a ``mapper`` every action is also checked like a user-saved scene."""
    path = Path(path)
    if not path.is_file():
        log.warning("scenes file %s not found; no scenes", path)
        return []
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        scenes = [SceneConfig.model_validate(s) for s in data.get("scenes") or []]
    except (yaml.YAMLError, ValidationError) as exc:
        raise ConfigError(f"invalid scenes file {path}: {exc}") from exc
    ids = [s.id for s in scenes]
    if len(set(ids)) != len(ids):
        raise ConfigError("duplicate scene ids")
    if mapper is not None:
        for scene in scenes:
            for act in scene.actions:
                cfg = mapper.get(act.device)
                if cfg is None:
                    raise ConfigError(f"scene '{scene.id}' references unknown device '{act.device}'")
                if act.action not in get_capability(cfg.type).actions:
                    raise ConfigError(
                        f"scene '{scene.id}': device '{act.device}' ({cfg.type}) has no action '{act.action}'"
                    )
        from app.core.scenes import validate_scene  # lazy: scenes imports this module

        for scene in scenes:
            err = validate_scene(mapper, None, scene)
            if err:
                raise ConfigError(f"scene '{scene.id}': {err}")
    return scenes
