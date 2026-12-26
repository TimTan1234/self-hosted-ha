# #0091 Room opened directly: 复位视角 can appear although nobody turned the room; syncRotated() runs 240 ms into the 6 degree entrance swing

- 2026-12-26T05:21:34Z `issue`: Room opened directly: 复位视角 can appear although nobody turned the room; syncRotated() runs 240 ms into the 6 degree entrance swing [frontend/src/components/RoomStage.vue:169]
- 2026-12-26T05:30:18Z `attempt`: angles() also returns goal (where a running swing ends) and syncRotated() reads goal instead of turn. With 100-200 ms frames the button appeared before and stays away now. Uncommitted, by Astra 6.3. [frontend/src/spatial/room.ts] (worked)
- 2026-12-26T05:32:00Z `fix`: angles() returns goal and syncRotated() uses it. Trace with 100-200 ms frames: button gone. New unit test; type check, 484 unit tests and the 19 browser tests of room3d.spec.ts pass (one of each only alone, time limits). Not committed. [frontend/src/components/RoomStage.vue:336]
