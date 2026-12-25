# #0044 Failure toast shows the raw code home_assistant_error to the user and covers the failed tile on the wall panel

- 2026-12-23T02:12:50Z `issue`: Failure toast shows the raw code home_assistant_error to the user and covers the failed tile on the wall panel [frontend/src/stores/devices.ts]
- 2026-12-23T07:27:30Z `fix`: Failure toast shows Chinese text (设备没有执行) through failureDetail instead of home_assistant_error, and no longer covers the failed tile; verified by phone, tablet and wall renders with a forced failure [frontend/src/components/ToastHost.vue]
