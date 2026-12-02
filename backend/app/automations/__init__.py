"""Automation engine (PLAN.md section 8). Import the DSL from here or ``app.automations.base``."""

from app.automations.base import (  # noqa: F401
    condition, debounce, on_ha_trigger, on_state, on_time, only_between, only_days, only_home, only_if, rule, throttle,
)
