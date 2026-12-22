"""Application settings (pydantic-settings).

Precedence (high to low): explicit kwargs > environment / .env > config/settings.yaml > defaults.
Use :meth:`Settings.load` to include settings.yaml; constructing ``Settings(...)`` directly
only uses kwargs, env and defaults (convenient for tests).
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import yaml
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

log = logging.getLogger(__name__)

DEFAULT_CONFIG_DIR = Path(__file__).resolve().parents[2] / "config"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore", case_sensitive=False
    )

    # --- Home Assistant connection ---
    ha_url: str = "http://localhost:8123"  # http(s):// or ws(s)://
    ha_token: str = Field(default="", repr=False)
    ha_ping_interval: float = 30.0
    ha_pong_timeout: float = 10.0
    ha_call_timeout: float = 5.0
    ha_connect_timeout: float = 10.0
    ha_backoff_base: float = 1.0
    ha_backoff_max: float = 60.0
    ha_rest_fallback: bool = False

    # --- Feyree EV charger service (PLAN.md Phase 3.5); empty FEYREE_URL = driver disabled ---
    feyree_url: str = ""
    feyree_token: str = Field(default="", repr=False)
    feyree_call_timeout: float = 8.0
    feyree_backoff_base: float = 1.0
    feyree_backoff_max: float = 60.0

    # --- paths ---
    config_dir: Path = DEFAULT_CONFIG_DIR
    devices_file: Path | None = None  # default: <config_dir>/devices.yaml
    scenes_file: Path | None = None  # default: <config_dir>/scenes.yaml
    db_path: str = "data/hub.db"  # ":memory:" allowed

    # --- frontend auth ---
    auth_enabled: bool = True
    api_tokens: str = Field(default="", repr=False)  # "name:token,name2:token2" (or bare tokens)
    auth_tokens: list[dict[str, Any]] = Field(default_factory=list, repr=False)  # from settings.yaml
    tailscale_auth_enabled: bool = False
    tailscale_trusted_proxies: str = ""  # comma-separated direct peer IP addresses

    # --- automations ---
    automations_enabled: bool = True
    automations_demo_rules: bool = False
    automations_dir: Path | None = None  # optional extra folder with rule *.py files
    automations_reload: bool = False
    automations_timeout: float = 30.0

    # --- wallpapers (kiosk screensaver) ---
    wallpaper_max_bytes: int = 10 * 1024 * 1024  # env WALLPAPER_MAX_BYTES

    # --- AI assistant (Google Gemini); empty GEMINI_API_KEY = feature disabled. Never log these. ---
    gemini_api_key: str = Field(default="", repr=False)
    gemini_base_url: str = "https://generativelanguage.googleapis.com"
    gemini_model: str = "gemini-4-hydrogen"  # model ids change often; stable fallback: gemini-3.5-flash-lite
    gemini_tts_model: str = "gemini-3.8-flash-tts"  # fallback: gemini-3.8-flash-lite-tts
    gemini_tts_voice: str = "Kore"
    assistant_daily_request_limit: int = 500  # Gemini HTTP requests per local day
    assistant_name: str = "管家"
    assistant_language: str = "zh-CN"
    assistant_voice_max_bytes: int = 5 * 1024 * 1024
    # Gemini Live (real-time voice). gemini-4-live is in preview; stable fallback: gemini-3.8-live.
    gemini_live_model: str = "gemini-4-live"
    gemini_live_fallback_model: str = "gemini-3.8-live"
    gemini_live_url: str = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
    gemini_live_voice: str = ""  # empty = model default voice
    live_idle_timeout_s: float = 10.0  # silence after the model finished
    live_first_speech_s: float = 8.0  # no user activity within this time after ready: end as idle
    live_max_session_s: float = 300.0
    live_max_concurrent: int = 2
    live_daily_seconds: int = 3600  # live audio seconds per local day (reserved at start, unused part refunded at close)
    wakeword_uri: str = ""  # Wyoming openWakeWord server, e.g. tcp://wakeword:10400; empty disables /ws/assistant/wake
    wakeword_names: str = "hey_jarvis"  # comma separated model names asked from the server
    wakeword_max_streams: int = 6  # concurrent /ws/assistant/wake audio streams hub wide
    wakeword_cooldown_s: float = 3.0  # minimum seconds between two wake messages to the same stream
    allowed_origins: str = ""  # extra browser Origins allowed on the WebSockets, comma separated (e.g. http://localhost:5173)
    hub_public_url: str = ""  # e.g. http://192.168.1.10:8007; lets home speakers fetch assistant audio

    # --- device auto-discovery (HA registries -> candidates an admin confirms) ---
    discovery_enabled: bool = True
    discovery_poll_seconds: float = 300.0  # periodic scan, used only when the registry event subscription fails

    # --- misc ---
    timezone: str = "Asia/Kuala_Lumpur"
    log_level: str = "INFO"
    log_json: bool = True

    # ------------------------------------------------------------------
    @property
    def devices_path(self) -> Path:
        return self.devices_file or self.config_dir / "devices.yaml"

    @property
    def wallpaper_dir(self) -> Path | None:
        """``<folder of DB_PATH>/wallpapers`` (None for an in-memory DB: the service then uses a temp folder)."""
        return None if self.db_path == ":memory:" else Path(self.db_path).parent / "wallpapers"

    @property
    def assistant_audio_dir(self) -> Path | None:
        """``<folder of DB_PATH>/assistant_audio`` (None for an in-memory DB: the service then uses a temp folder)."""
        return None if self.db_path == ":memory:" else Path(self.db_path).parent / "assistant_audio"

    @property
    def scenes_path(self) -> Path:
        return self.scenes_file or self.config_dir / "scenes.yaml"

    @property
    def ha_ws_url(self) -> str:
        url = self.ha_url.strip().rstrip("/")
        if url.startswith("http://"):
            url = "ws://" + url[len("http://"):]
        elif url.startswith("https://"):
            url = "wss://" + url[len("https://"):]
        if not url.endswith("/api/websocket"):
            url += "/api/websocket"
        return url

    @property
    def ha_rest_url(self) -> str:
        url = self.ha_url.strip().rstrip("/")
        if url.endswith("/api/websocket"):
            url = url[: -len("/api/websocket")]
        if url.startswith("ws://"):
            url = "http://" + url[len("ws://"):]
        elif url.startswith("wss://"):
            url = "https://" + url[len("wss://"):]
        return url

    def token_map(self) -> dict[str, str]:
        """Return ``{token: device_name}`` from API_TOKENS and settings.yaml."""
        out: dict[str, str] = {}
        for i, item in enumerate(p.strip() for p in self.api_tokens.split(",") if p.strip()):
            name, sep, token = item.partition(":")
            if not sep:
                name, token = f"device-{i + 1}", item
            if token.strip():
                out[token.strip()] = name.strip() or f"device-{i + 1}"
        for entry in self.auth_tokens:
            token = str(entry.get("token") or "").strip()
            if token:
                out[token] = str(entry.get("name") or "device")
        return out

    # ------------------------------------------------------------------
    @classmethod
    def load(cls, **overrides: Any) -> "Settings":
        """Build settings from env + config/settings.yaml (env wins over the YAML file)."""
        base = cls(**overrides)
        path = base.config_dir / "settings.yaml"
        if not path.is_file():
            return base
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        except yaml.YAMLError:
            log.exception("invalid %s, ignoring", path)
            return base
        flat = _flatten(data)
        explicit = {k: getattr(base, k) for k in base.model_fields_set}
        updates = {k: v for k, v in flat.items() if k in cls.model_fields and k not in explicit}
        return cls(**{**updates, **explicit})


def _flatten(data: dict[str, Any], prefix: str = "") -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in data.items():
        name = f"{prefix}{key}"
        if isinstance(value, dict):
            out.update(_flatten(value, f"{name}_"))
        else:
            out[name] = value
    return out
