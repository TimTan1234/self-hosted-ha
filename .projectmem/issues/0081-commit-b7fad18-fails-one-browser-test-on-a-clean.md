# #0081 Commit b7fad18 fails one browser test on a clean checkout: family-rooms.spec.ts counts 7 and 37 tiles, which needs the garage devices that are only in the uncommitted config.home/devices.yaml

- 2026-12-25T09:00:44Z `issue`: Commit b7fad18 fails one browser test on a clean checkout: family-rooms.spec.ts counts 7 and 37 tiles, which needs the garage devices that are only in the uncommitted config.home/devices.yaml [frontend/e2e/family-rooms.spec.ts:132]
- 2026-12-25T09:39:19Z `fix`: Garage devices committed in config.home/devices.yaml (54447a6, pushed to main). Verified on the exact tree: family-rooms.spec.ts and the 30 other browser tests that use the home configuration pass, 1318 backend tests pass.
- 2026-12-25T13:28:41Z `fix`: Commit 54447a6 contains the garage devices, so family-rooms.spec.ts passes on a copy without uncommitted files (46 of 46 in that group) [config.home/devices.yaml]
