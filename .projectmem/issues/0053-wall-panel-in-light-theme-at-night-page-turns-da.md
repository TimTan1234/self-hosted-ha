# #0053 Wall panel in light theme at night: page turns dark but the 3D garage keeps the light floor, because it follows ui.isDarkActive only

- 2026-12-24T02:00:36Z `issue`: Wall panel in light theme at night: page turns dark but the 3D garage keeps the light floor, because it follows ui.isDarkActive only [frontend/src/components/details/GarageCanvas.vue]
- 2026-12-24T02:23:32Z `fix`: New ui.displayDark (theme dark, or wall panel at night) drives the 3D stage. garage3d.spec.ts crosses 22:00 with a fake clock and passes. [frontend/src/stores/ui.ts]
