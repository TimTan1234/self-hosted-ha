# #0084 Dashboard (uncommitted): untouched pages draw 60 frames/s (was 0): aurora drift, fan-spin and ping dots; also wall panel and room page with a running fan

- 2026-12-26T04:30:30Z `issue`: Dashboard (uncommitted): untouched pages draw 60 frames/s (was 0): aurora drift, fan-spin and ping dots; also wall panel and room page with a running fan [frontend/src/components/tiles/AmbientLight.vue, frontend/src/components/tiles/DeviceTile.vue]
- 2026-12-26T05:50:30Z `attempt`: DASH-R1: one switch data-motion-idle stops the loops 10 s after the last touch, wall panel never plays them. Partial: the 60 s clock in ui.ts calls wakeMotion, so home and room page draw 60 fps for 10 s of every minute [frontend/src/stores/ui.ts:386] (partial)
