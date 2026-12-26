# #0073 Leaving a room: hard cut, home page rebuilds every model, 100 ms empty, then rooms appear one by one until about 390 ms

- 2026-12-25T08:10:31Z `issue`: Leaving a room: hard cut, home page rebuilds every model, 100 ms empty, then rooms appear one by one until about 390 ms [frontend/src/App.vue:102]
- 2026-12-25T13:28:33Z `fix`: The home page is kept alive and the model shrinks back into its place. Recording: biggest frame 13 % (limit 15), no empty page, no rebuild of the other rooms [frontend/src/utils/flight.ts]
