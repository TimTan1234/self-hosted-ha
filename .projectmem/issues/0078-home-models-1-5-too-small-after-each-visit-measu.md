# #0078 Home models 1.5 % too small after each visit: measure() reads the painted box while the view-enter scale .985 runs (uncommitted code)

- 2026-12-25T08:10:36Z `issue`: Home models 1.5 % too small after each visit: measure() reads the painted box while the view-enter scale .985 runs (uncommitted code) [frontend/src/components/HomeRooms.vue:63]
- 2026-12-25T13:28:38Z `fix`: HomeRooms measures layout sizes (offsetWidth, offsetTop) instead of the painted box, so a running scale no longer changes the plan; models fill the full width again [frontend/src/components/HomeRooms.vue]
