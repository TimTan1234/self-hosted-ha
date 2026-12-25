# #0058 Tile drag sends the last value twice when the pointer rests before release (e.g. set_brightness 28, 28)

- 2026-12-24T04:00:17Z `issue`: Tile drag sends the last value twice when the pointer rests before release (e.g. set_brightness 28, 28) [frontend/src/components/tiles/useTileDrag.ts]
- 2026-12-24T08:12:55Z `fix`: useTileDrag remembers the last value it sent and skips the resend on release; two new cases in deviceTiles.spec.ts pass (370/370 unit tests) [frontend/src/components/tiles/useTileDrag.ts]
