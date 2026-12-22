# #0028 set_volume on player without reported volume shows false "reverted" toast after success

- 2026-12-22T04:13:54Z `issue`: set_volume on player without reported volume shows false "reverted" toast after success [frontend/src/components/details/MediaPlayerDetailPanel.vue:33]
- 2026-12-22T04:24:52Z `fix`: sendOnly ends set_volume on a successful receipt when volume is unreported; new media.spec.ts cases pass [frontend/src/stores/devices.ts:659]
