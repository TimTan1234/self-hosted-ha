"""Evening scene at sunset."""

from app.automations import on_time, only_between


# No presence device is mapped in devices.yaml yet. When one exists add e.g.
# @only_home("living_room.presence") below.
@on_time(sun="sunset", offset_minutes=-15)
@only_between("sunset-30", "23:00")
async def evening_scene(ctx):
    """15 minutes before sunset run the 'home' scene (only between sunset-30min and 23:00)."""
    await ctx.scenes.run("home")
