# #0046 Cooling status text on the AC tile has 4.1:1 contrast at 14 px on large screens, below WCAG AA 4.5:1

- 2026-12-23T02:20:51Z `issue`: Cooling status text on the AC tile has 4.1:1 contrast at 14 px on large screens, below WCAG AA 4.5:1 [frontend/src/components/tiles/DeviceTileShell.vue:325]
- 2026-12-23T07:27:31Z `fix`: The 14 px cooling status text was removed with the per-type tiles; tiles show state by icon colour and value. axe reports no contrast violations on home, room and wall in both themes [frontend/src/components/tiles/DeviceTile.vue]
