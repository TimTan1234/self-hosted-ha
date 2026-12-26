# #0092 3D home (uncommitted): stage capped to first screen on landscape tablet, living room 124 px wide (was 178), names vanish

- 2026-12-26T07:26:28Z `issue`: 3D home (uncommitted): stage capped to first screen on landscape tablet, living room 124 px wide (was 178), names vanish [frontend/src/components/HomeRooms.vue:64]
- 2026-12-26T11:29:56Z `fix`: Home stage height comes from the room's own outline and the free height (planStage); large room 341 px at 1280x800, 435 px at 800x1280, 256 px on the phone. Checked by e2e/home3d.spec.ts (19 passed) [frontend/src/utils/homePlan.ts]
