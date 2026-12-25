# #0056 3D room (M3-1): readings hidden under the view switch, room overlaps the dock below 700 px height, off-screen markers pile up at the edge when zoomed

- 2026-12-24T03:34:29Z `issue`: 3D room (M3-1): readings hidden under the view switch, room overlaps the dock below 700 px height, off-screen markers pile up at the edge when zoomed [frontend/src/components/RoomStage.vue]
- 2026-12-24T04:03:09Z `attempt`: M3-1 rework round 1: measured free area, wrapped readings, hidden off-screen markers. Checked at 320x568, 390x664, 390x844, 1100x620, 1100x720, 1257x823, 1280x800: nothing overlaps; room3d.spec.ts passes (worked)
- 2026-12-24T04:03:13Z `fix`: Room stage measures the free area between header, readings and dock; readings wrap beside the switch; markers outside the visible area hide while zoomed. Rendered at 7 sizes, no overlap; browser tests 103/103 [frontend/src/components/RoomStage.vue]
