# #0042 Offline AC tile keeps the active teal look: [data-type=climate][data-mode=cool] outranks [data-disabled=true]

- 2026-12-23T02:12:48Z `issue`: Offline AC tile keeps the active teal look: [data-type=climate][data-mode=cool] outranks [data-disabled=true] [frontend/src/components/tiles/DeviceTileShell.vue]
- 2026-12-23T07:27:29Z `fix`: Offline tiles are neutral: no lamp, cool or warm colour when data-offline is set; verified by HA-offline and server-offline renders on phone and wall [frontend/src/components/tiles/tileState.ts]
