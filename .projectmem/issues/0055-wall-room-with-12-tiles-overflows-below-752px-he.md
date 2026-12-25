# #0055 Wall room with 12 tiles overflows below 752px height (HUAWEI MatePad 11.5 at 1100x720): last row touches the scene dock, dock is cut off

- 2026-12-24T02:00:38Z `issue`: Wall room with 12 tiles overflows below 752px height (HUAWEI MatePad 11.5 at 1100x720): last row touches the scene dock, dock is cut off [frontend/src/components/kiosk/KioskRoomView.vue]
- 2026-12-24T02:23:35Z `attempt`: Compact header, 76px dock and shrinking tiles below 752px: 1100x620, 1100x720, 1257x700 pass. At 752-783px the last row still touches the dock because my threshold was too low; must be 783px. [frontend/src/components/kiosk/KioskRoomView.vue] (partial)
- 2026-12-24T02:41:18Z `fix`: Wall room with 12 tiles fits from 1100x620 up: one dock row below 783px and smaller gaps. Browser test for 1100x620, 1100x720, 1257x700 and 1280x752 passes with at least 12px between tiles and dock [frontend/src/components/kiosk/KioskRoomView.vue]
