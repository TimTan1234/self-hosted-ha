# #0041 Kiosk light tile name jumps 22 px while a command is pending because the brightness bar is removed

- 2026-12-23T02:12:47Z `issue`: Kiosk light tile name jumps 22 px while a command is pending because the brightness bar is removed [frontend/src/components/kiosk/KioskRoomView.vue]
- 2026-12-23T07:27:28Z `fix`: Unified DeviceTile keeps name and icon in fixed positions while a command is pending; measured in real Chromium: no name moves when data-pending is set [frontend/src/components/tiles/DeviceTile.vue]
