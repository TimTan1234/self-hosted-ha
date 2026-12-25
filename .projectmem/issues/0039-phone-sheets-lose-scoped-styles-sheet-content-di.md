# #0039 Phone sheets lose scoped styles: .sheet-content dialogs render with transparent background and no padding

- 2026-12-23T02:06:40Z `issue`: Phone sheets lose scoped styles: .sheet-content dialogs render with transparent background and no padding [frontend/src/components/tiles/SceneDetailDialog.vue:79]
- 2026-12-23T19:59:44Z `fix`: All phone sheets use the shared Sheet.vue with its own background and padding; SceneDetailDialog and the editors were checked in rendered phone and tablet screenshots [frontend/src/components/Sheet.vue]
