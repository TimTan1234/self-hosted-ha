# #0098 3D home: a lamp change that arrives while its room is prepared for the first picture is lost, the room shows the old light

- 2026-12-26T10:55:04Z `issue`: 3D home: a lamp change that arrives while its room is prepared for the first picture is lost, the room shows the old light [frontend/src/components/RoomModel.vue]
- 2026-12-26T11:30:03Z `fix`: RoomModel applies one light update right after makeActor or moveSlot, so a lamp change during preparation is shown; picture difference 3.3/4.6 before, 0 after [frontend/src/components/RoomModel.vue]
