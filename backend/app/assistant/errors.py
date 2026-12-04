"""Assistant errors. The API renders them as ``{"code": ..., "message": ...}`` with ``status``."""

from __future__ import annotations


class AssistantError(Exception):
    def __init__(self, code: str, message: str, status: int = 500) -> None:
        super().__init__(message)
        self.code, self.message, self.status = code, message, status
