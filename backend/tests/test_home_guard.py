"""Guard rules of the real-home control script, unit-tested offline (no network).

The control script is never used by the normal suite to send anything: these tests only check the
allowlist, the denylist and the refusals.
"""

from __future__ import annotations

import pytest
import yaml

import real_home_control as rhc
from real_home_control import (
    ALLOWED_ENTITIES,
    ALLOWLIST,
    CONFIRM_PHRASE,
    NotAllowed,
    build_home_config,
    check_confirmation,
    check_home_url,
    denied_reason,
    require_allowed,
)

APPROVED = {
    "light.yeelight_colore_0x25162221",
    "light.smart_light_strip",
    "light.moes_matter_switch_light_1",
}
CHARGER = "switch.feyree_4_3_switch"  # the user's 7 kW EV charger: never controllable


def test_allowlist_is_exactly_the_three_approved_lights():
    assert set(ALLOWED_ENTITIES) == APPROVED
    assert {v["entity"] for v in ALLOWLIST.values()} == APPROVED
    assert len(ALLOWLIST) == 3
    assert {v["type"] for v in ALLOWLIST.values()} == {"light"}


@pytest.mark.parametrize("entity", sorted(APPROVED))
def test_approved_lights_pass(entity):
    assert denied_reason(entity) is None
    require_allowed(entity)


def test_ev_charger_switch_is_explicitly_refused():
    assert CHARGER not in ALLOWED_ENTITIES
    assert denied_reason(CHARGER) == "feyree"
    with pytest.raises(NotAllowed, match="denylisted"):
        require_allowed(CHARGER)


@pytest.mark.parametrize(
    "entity",
    [
        "switch.feyree_4_3_switch",
        "switch.feyree_socket",
        "light.feyree_lamp",
        "sensor.charger_power",
        "sensor.charging_state",
        "switch.recharge_mode",
        "switch.evse_outlet",
        "sensor.wallbox_status",
        "sensor.vehicle_range",
        "switch.ev_socket",
        "sensor.car_ev_power",
        "sensor.ev",
    ],
)
def test_charger_and_ev_names_are_denylisted(entity):
    assert denied_reason(entity) is not None
    with pytest.raises(NotAllowed, match="denylisted"):
        require_allowed(entity)


@pytest.mark.parametrize(
    "entity",
    [
        "fan.living_room_fan",  # fans are read-only
        "light.bed_light",  # demo light, not on the home allowlist
        "switch.dian_nao_socket_1",  # a real switch, not approved
        "light.yeelight_colore_0x2516222",  # near miss
        "cover.kitchen_window",
        "lock.front_door",
        "",
    ],
)
def test_everything_else_is_refused(entity):
    with pytest.raises(NotAllowed):
        require_allowed(entity)


def test_denylist_wins_even_if_the_allowlist_is_widened(monkeypatch):
    """Someone adds the charger to the allowlist set: the denylist still refuses it."""
    widened = frozenset(set(ALLOWED_ENTITIES) | {CHARGER})
    monkeypatch.setattr(rhc, "ALLOWED_ENTITIES", widened)
    assert CHARGER in rhc.ALLOWED_ENTITIES
    with pytest.raises(NotAllowed, match="denylisted"):
        require_allowed(CHARGER)


def test_module_refuses_to_load_with_a_denied_entity_in_the_allowlist(monkeypatch):
    """Import-time guard: a denylisted entity in ALLOWLIST makes the check raise."""
    bad = dict(ALLOWLIST)
    bad["home.charger"] = {"entity": CHARGER, "type": "switch", "color": "no"}
    monkeypatch.setattr(rhc, "ALLOWLIST", bad)
    with pytest.raises(RuntimeError, match="denylist"):
        rhc._assert_allowlist_is_not_denied()


def test_control_only_against_the_home_url():
    check_home_url("http://192.168.3.34:8123")
    check_home_url("http://192.168.3.34:8123/")
    for url in ("http://127.0.0.1:8123", "http://192.168.3.34:8124", "https://192.168.3.34:8123", "http://192.168.3.34"):
        with pytest.raises(NotAllowed):
            check_home_url(url)


def test_confirmation_phrase_is_required():
    check_confirmation(CONFIRM_PHRASE)
    for value in (None, "", "yes", "approved", "approved-4-entities-2026-12-02"):
        with pytest.raises(NotAllowed):
            check_confirmation(value)


def test_temporary_backend_config_contains_only_the_three_lights(tmp_path):
    cfg = build_home_config(tmp_path)
    data = yaml.safe_load((cfg / "devices.yaml").read_text(encoding="utf-8").split("\n", 1)[1])
    assert {d["entity"] for d in data["devices"].values()} == APPROVED
    assert {d["type"] for d in data["devices"].values()} == {"light"}
    assert CHARGER not in (cfg / "devices.yaml").read_text(encoding="utf-8")
    assert (cfg / "scenes.yaml").read_text(encoding="utf-8").strip() == "scenes: []"
