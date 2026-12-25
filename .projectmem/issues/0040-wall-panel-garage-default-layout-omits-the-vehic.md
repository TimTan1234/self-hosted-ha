# #0040 Wall panel garage default layout omits the vehicle: only CONTROLLABLE types become tiles, so SOC never shows

- 2026-12-23T02:12:46Z `issue`: Wall panel garage default layout omits the vehicle: only CONTROLLABLE types become tiles, so SOC never shows [backend/app/core/kiosk.py:214]
- 2026-12-23T07:27:27Z `fix`: Garage wall default layout includes the vehicle tile again (defaultVehicleTiles in KioskRoomView); verified by rendering the garage wall in both themes, kiosk.v2.spec.ts and 76/76 browser tests [frontend/src/components/kiosk/KioskRoomView.vue]
