"""Backyard motion lighting (demo config aliases)."""

from app.automations import condition, on_state

LIGHTS = "living_room.decor_lights"


@on_state("outdoor.backyard_motion", to=True)
@condition(lambda ctx: ctx.sun.is_down())
async def backyard_motion_light_on(ctx):
    """Motion in the backyard after dark turns the decorative lights on."""
    await ctx.devices[LIGHTS].turn_on()


@on_state("outdoor.backyard_motion", to=False, for_=300)
async def backyard_motion_light_off(ctx):
    """No backyard motion for 5 minutes turns the decorative lights off."""
    # for_=300: fires only if the sensor stayed inactive for 300 s; new motion cancels the timer.
    if ctx.devices[LIGHTS].on:
        await ctx.devices[LIGHTS].turn_off()
