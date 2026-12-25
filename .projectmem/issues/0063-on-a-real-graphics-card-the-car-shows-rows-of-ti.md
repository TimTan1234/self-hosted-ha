# #0063 On a real graphics card the car shows rows of tiny bright dots along body creases (not visible with software rendering)

- 2026-12-24T17:48:47Z `issue`: On a real graphics card the car shows rows of tiny bright dots along body creases (not visible with software rendering) [frontend/src/spatial/garage.ts]
- 2026-12-24T17:48:52Z `fix`: Geometry roughness in the car shader is eased with smoothstep(.02,.2) so creases no longer sparkle; checked in pictures from Intel UHD 620 and AMD R5 M445 [frontend/src/spatial/garage.ts]
