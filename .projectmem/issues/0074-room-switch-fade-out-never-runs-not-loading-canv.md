# #0074 Room switch fade-out never runs: :not(.loading) canvas[data-frames] outranks .switching canvas; the old room also loses its lamp light first (uncommitted code)

- 2026-12-25T08:10:32Z `issue`: Room switch fade-out never runs: :not(.loading) canvas[data-frames] outranks .switching canvas; the old room also loses its lamp light first (uncommitted code) [frontend/src/components/RoomStage.vue:599]
- 2026-12-25T13:28:34Z `fix`: Room switch is now a 560 ms pan of both real rooms side by side; both keep their lamp light. Recording: biggest frame 7 to 8 % (limit 10) [frontend/src/spatial/pan.ts]
