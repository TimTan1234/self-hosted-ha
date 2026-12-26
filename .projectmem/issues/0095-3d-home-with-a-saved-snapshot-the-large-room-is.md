# #0095 3D home: with a saved snapshot the large room is always the first one, the occupied or most active room is ignored

- 2026-12-26T10:11:57Z `issue`: 3D home: with a saved snapshot the large room is always the first one, the occupied or most active room is ignored [frontend/src/components/HomeRooms.vue]
- 2026-12-26T11:29:59Z `fix`: First large room is guessed from the saved snapshot and picked once more from the first live snapshot (hasLiveSnapshot); own start script and home3d tests pass [frontend/src/components/HomeRooms.vue]
