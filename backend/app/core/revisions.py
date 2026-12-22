"""Compare a household edit with the definition that its author saw."""
from __future__ import annotations

import hashlib
import json
from typing import Any

from pydantic import BaseModel


class RunScope(BaseModel):
    rooms: dict[str, str | None]
    scene_version: str | None = None  # for a schedule whose start action invokes a scene

    def matches(self, mapper: Any, aliases: set[str]) -> bool:
        return aliases == self.rooms.keys() and all(
            mapper.get(alias) and self.rooms[alias] == (mapper.room_of(alias) or None) for alias in aliases
        )


def fingerprint(data: Any) -> str:
    return hashlib.sha256(json.dumps(data, sort_keys=True, default=str).encode()).hexdigest()[:16]


def scene_version(scene: Any) -> str:
    return fingerprint(scene.model_dump(exclude={"auto_status", "order"}))


def scene_outcome(scene: Any, results: list[Any]) -> dict[str, Any]:
    """Only record device/action and failure codes. Never copy driver responses into the snapshot."""
    return {
        "definition": fingerprint([a.model_dump() for a in scene.actions]),
        "failures": [
            {"alias": result.alias, "action": result.action, "error": result.error or "failed"}
            for result in results if not result.ok
        ],
    }
