# #0047 Opening another device while the drawer slides out leaves the URL on a device and every later tile tap does nothing

- 2026-12-23T08:47:29Z `issue`: Opening another device while the drawer slides out leaves the URL on a device and every later tile tap does nothing [frontend/src/components/DeviceDrawer.vue]
- 2026-12-23T08:58:04Z `fix`: DeviceDrawer reopens on a device route change while it slides out and returns to its own history origin; 18 timing cases, parent link and two new drawer.spec.ts cases pass [frontend/src/components/DeviceDrawer.vue]
