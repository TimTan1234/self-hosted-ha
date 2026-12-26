# #0072 Room entry: model stands still 150-200 ms after the tap, then covers half the way in 3 frames; the old small model stays visible as a ghost

- 2026-12-25T08:10:30Z `issue`: Room entry: model stands still 150-200 ms after the tap, then covers half the way in 3 frames; the old small model stays visible as a ghost [frontend/src/spatial/room.ts:535]
- 2026-12-25T13:28:32Z `fix`: One canvas per room is lent from the home page to the room page and grows out of its place on a spring. Recording: first change 68 ms, biggest frame 5 % (limit 8), no ghost [frontend/src/spatial/actors.ts]
