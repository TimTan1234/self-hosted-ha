# #0059 Glow-only room channels never light: lighting() writes k[glow id] (10) but the shader reads k[id - L + 12] (12)

- 2026-12-24T08:44:51Z `issue`: Glow-only room channels never light: lighting() writes k[glow id] (10) but the shader reads k[id - L + 12] (12) [frontend/src/utils/room3d.ts:68]
- 2026-12-24T10:05:50Z `fix`: Glow-only room channels now map through utils/glow.ts (channels >= S.L go to 12+), used by room file reader and lighting(). Verified: unit test for channel 12, real gaming room lamps glow in pictures. [frontend/src/utils/glow.ts]
