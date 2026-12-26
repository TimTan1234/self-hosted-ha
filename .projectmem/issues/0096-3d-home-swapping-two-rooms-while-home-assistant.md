# #0096 3D home: swapping two rooms while Home Assistant is away gives each room the lamp light of the other one

- 2026-12-26T10:11:58Z `issue`: 3D home: swapping two rooms while Home Assistant is away gives each room the lamp light of the other one [frontend/src/composables/useRoomLighting.ts]
- 2026-12-26T11:30:00Z `fix`: Room models are keyed by room, so a swap without a connection keeps each room's own lamp light; picture difference 4.3/8.2 before, 0 after [frontend/src/components/RoomModel.vue]
