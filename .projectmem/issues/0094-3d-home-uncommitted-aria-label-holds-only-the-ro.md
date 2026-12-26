# #0094 3D home (uncommitted): aria-label holds only the room name, screen readers no longer get temperature or status of a room

- 2026-12-26T07:26:30Z `issue`: 3D home (uncommitted): aria-label holds only the room name, screen readers no longer get temperature or status of a room [frontend/src/components/HomeRooms.vue:113]
- 2026-12-26T11:29:58Z `fix`: The accessible name is the visible room name, the room state is the description; the name is a sibling of the link or button, so label-content-name-mismatch is gone [frontend/src/components/HomeRooms.vue]
