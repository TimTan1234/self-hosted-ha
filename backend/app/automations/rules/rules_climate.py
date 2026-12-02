"""Night-time air conditioning."""

from app.automations import on_time


@on_time(at="23:30")
async def night_ac_setpoint(ctx):
    """At 23:30, if the AC is cooling, raise the target to 26 degrees."""
    ac = ctx.devices["living_room.hvac"]
    cooling = ac.state.get("hvac_action") == "cooling" or (
        ac.state.get("hvac_action") is None and ac.state.get("mode") == "cool"
    )
    if cooling:
        await ac.set_target_temp(temperature=26)
