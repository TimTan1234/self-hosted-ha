"""EV charger example rules (PLAN.md Phase 3.5). NOT loaded by default.

To use: enable the `garage.charger` / `garage.car` entries (source: feyree) in config/devices.yaml, set
FEYREE_URL/FEYREE_TOKEN, copy this file into the folder AUTOMATIONS_DIR points at, restart the backend.
No notification channel exists yet, so "notify" means `ctx.log.warning` (shows up in the backend log).
"""

from app.automations import condition, on_state, on_time, throttle

CHARGER = "garage.charger"
CAR = "garage.car"


def _is_peak(ctx) -> bool:
    """TNB ToU peak: Mon-Fri 14:00-22:00 (config/tariff.yaml of the charger service; public holidays ignored)."""
    now = ctx.now()
    return now.weekday() < 5 and 14 <= now.hour < 22


@on_time(at="22:00")
@condition(lambda ctx: ctx.devices[CHARGER].status in ("plugged_in", "waiting"))
async def ev_start_offpeak(ctx):
    """22:00 (off-peak starts): start charging if a car is plugged in and waiting."""
    await ctx.devices[CHARGER].start()


@on_state(CHARGER, attr="status", to="charging", ignore_origins=["rule:ev_start_offpeak"])
@condition(_is_peak)
async def ev_peak_charging_notice(ctx):
    """Charging started during peak hours (not by the off-peak rule): log a warning."""
    ctx.log.warning("EV charging started during peak tariff hours (Mon-Fri 14:00-22:00)")


@on_state(CAR, attr="soc")
@condition(lambda ctx: (t := ctx.devices[CAR].target_soc) is not None and (ctx.devices[CAR].soc or 0) >= t)
@throttle(600)
async def ev_target_soc_reached(ctx):
    """Car SoC reached the target SoC: log it (the charger service stops charging by itself)."""
    car = ctx.devices[CAR]
    ctx.log.warning("EV reached target SoC: %s%% (target %s%%)", car.soc, car.target_soc)
