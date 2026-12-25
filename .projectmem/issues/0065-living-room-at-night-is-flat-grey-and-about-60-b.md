# #0065 Living room at night is flat grey and about 60 % brighter than other rooms; a test render without `night` in its layout matches them

- 2026-12-25T00:36:33Z `issue`: Living room at night is flat grey and about 60 % brighter than other rooms; a test render without `night` in its layout matches them [.dev-ha/rooms/living_room.json]
- 2026-12-25T01:26:46Z `fix`: Removed the night line from living_room.json (both copies). Rendered mean brightness at night 83.8 before, 56.3 after; daytime 197.9 both times. [.dev-ha/rooms/living_room.json]
