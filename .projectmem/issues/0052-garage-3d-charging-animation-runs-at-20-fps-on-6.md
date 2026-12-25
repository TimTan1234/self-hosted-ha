# #0052 Garage 3D charging animation runs at 20 fps on 60 Hz (26.6 on 120 Hz) instead of 30: frame gate has no timer tolerance

- 2026-12-24T02:00:35Z `issue`: Garage 3D charging animation runs at 20 fps on 60 Hz (26.6 on 120 Hz) instead of 30: frame gate has no timer tolerance [frontend/src/spatial/view.ts]
- 2026-12-24T02:23:31Z `fix`: frameDue() accepts frames up to 4 ms early. Measured under a virtual clock: 29.8, 30.1 and 29.9 fps at 60, 90 and 120 Hz; 0 when hidden or under a sheet. [frontend/src/spatial/view.ts]
