# #0057 3D room: hollow markers have about 1.6:1 contrast on white walls by day (dark theme) and on dark blue walls at night (light theme)

- 2026-12-24T03:34:29Z `issue`: 3D room: hollow markers have about 1.6:1 contrast on white walls by day (dark theme) and on dark blue walls at night (light theme) [frontend/src/components/RoomStage.vue]
- 2026-12-24T04:03:09Z `attempt`: Hollow markers now have a 1.5 px contrast outline inside and outside and read clearly in both themes by day and night. Selection ring still white on white walls (dark theme, day), sent as round 2 (partial)
- 2026-12-24T08:12:54Z `fix`: Hollow markers, selection ring and pending ring carry a 1.5 px contrast outline on both sides; checked at 200 % in both themes by day and night. centroid varyings removed the speckles on curtain folds (635 to 49 pixels) [frontend/src/components/RoomStage.vue]
