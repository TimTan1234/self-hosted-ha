# #0075 Room view: device dots show about 45 ms before the room picture, alone on an empty page (cards to 3D, back from a detail page, wall panel)

- 2026-12-25T08:10:33Z `issue`: Room view: device dots show about 45 ms before the room picture, alone on an empty page (cards to 3D, back from a detail page, wall panel) [frontend/src/components/RoomStage.vue:598]
- 2026-12-25T13:28:35Z `fix`: Device dots are revealed only once the room picture is there; checked on phone, tablet size and wall panel (morph.mjs 21 of 21, edge.mjs 14 of 14) [frontend/src/components/RoomStage.vue]
