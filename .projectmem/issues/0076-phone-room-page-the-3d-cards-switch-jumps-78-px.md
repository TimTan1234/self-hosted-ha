# #0076 Phone room page: the 3D/cards switch jumps 78 px down when tapped, because the one-row header applies only to the 3D view

- 2026-12-25T08:10:34Z `issue`: Phone room page: the 3D/cards switch jumps 78 px down when tapped, because the one-row header applies only to the 3D view [frontend/src/views/RoomView.vue:97]
- 2026-12-25T13:28:36Z `fix`: The one-row header now applies to both views of a room with a model; e2e test in room3d.spec.ts checks that the switch keeps its y position [frontend/src/views/RoomView.vue]
