"""Strip network addresses and secrets from strings before they leave the hub (to Gemini, logs, activity, API errors)."""

from __future__ import annotations

import re
from typing import Any

_URL = re.compile(r"\b[a-z][a-z0-9+.\-]{1,15}://[^\s\"'<>]*", re.I)
_IPV4 = re.compile(r"(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d])")
_H = r"[0-9a-f]{1,4}"
_IPV6 = re.compile(
    rf"(?<![\w:])(?:(?:{_H}:){{7}}{_H}|(?:{_H}(?::{_H}){{0,6}})?::(?:{_H}(?::{_H}){{0,6}})?)(?![\w:])", re.I)
_MAC = re.compile(r"\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b", re.I)
_HEX = re.compile(r"\b[0-9a-f]{24,}\b", re.I)
_B64 = re.compile(r"(?<![A-Za-z0-9_\-+/=])[A-Za-z0-9_\-+/=]{32,}(?![A-Za-z0-9_\-+/=])")


def _b64(m: re.Match[str]) -> str:
    s = m.group(0)
    return "[token]" if any(c.isdigit() for c in s) and any(c.isalpha() for c in s) else s


def redact_text(text: str) -> str:
    text = _URL.sub("[url]", text)
    text = _MAC.sub("[mac]", text)
    text = _IPV4.sub("[ip]", text)
    text = _IPV6.sub("[ip]", text)
    text = _HEX.sub("[token]", text)
    return _B64.sub(_b64, text)


def redact(value: Any) -> Any:
    """Recursively redact every string value (dict keys are kept)."""
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, dict):
        return {k: redact(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [redact(v) for v in value]
    return value
