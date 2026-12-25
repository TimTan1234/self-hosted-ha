# #0054 Garage card view hides other devices and readings behind the 其他 pill and leaves a large empty area (regression from M1)

- 2026-12-24T02:00:37Z `issue`: Garage card view hides other devices and readings behind the 其他 pill and leaves a large empty area (regression from M1) [frontend/src/components/details/GarageStage.vue]
- 2026-12-24T02:23:33Z `fix`: Card view shows other devices and readings on the page again; only the 3D view uses the 其他 pill. New garage3d.spec.ts case passes; rendered on phone, wall and tablet. [frontend/src/components/details/GarageStage.vue]
