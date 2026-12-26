# #0090 Dashboard (uncommitted): garage3d.spec.ts:251 fails, getByRole link 车库 now matches three links on the home page (needs exact)

- 2026-12-26T04:33:48Z `issue`: Dashboard (uncommitted): garage3d.spec.ts:251 fails, getByRole link 车库 now matches three links on the home page (needs exact) [frontend/e2e/garage3d.spec.ts:251]
- 2026-12-26T06:21:55Z `fix`: The test looks for the 车库 and 首页 links only inside the main navigation. garage3d.spec.ts:251 passes on ecb6fa4. [frontend/e2e/garage3d.spec.ts:254]
