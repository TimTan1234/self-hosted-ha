# projectmem - self-hosted-ha

_Last updated: 2026-12-25_

## Project purpose
Replace this placeholder with a concise description of what this project does, who it serves, and the main technologies or runtime assumptions.

## Recent issues
- [OPEN] #0071 scripts/verify-pwa-lighthouse.mjs --desktop fails since the V2 redesign: it waits for .rail-status, which no longer exists [frontend/scripts/verify-pwa-lighthouse.mjs:234] (open)
- [OPEN] #0034 Gaming room purifier filter sensor missing from config.home so filter reminder has no usable sensor [config.home/devices.yaml] (open)
- [OPEN] #0001 ha_client _request drops late subscribe_trigger answers: `not fut.done()` is false after wait_for timeout [backend/app/core/ha_client.py:524,528] (open)
- [DONE] #0070 App icons and favicon still use the old warm black and terracotta look instead of the V2 style [frontend/public/icons] (fixed)
- [DONE] #0069 Default car misses the plan: 4.55 m long instead of 4.71, wheelbase 3.20 m instead of 2.80, headlights are black glass without a lamp part [frontend/tools/car/mpv.json] (fixed)
- [DONE] #0068 Air conditioner end caps show polygon corners in all four private room models (red line in FRONTEND_V2_PLAN.md 6.4) [.dev-ha/rooms/source] (fixed)
- [DONE] #0067 bedroom_yinuo model: basket contents cut through the basket wall in three places; blanket looks like a slab [.dev-ha/rooms/source/bedroom-yinuo] (fixed)
- [DONE] #0066 Gaming room model: bottom and left window trim bars have inverted normals and render dark grey [.dev-ha/rooms/source/gaming/gaming.mjs] (fixed)
- [DONE] #0065 Living room at night is flat grey and about 60 % brighter than other rooms; a test render without `night` in its layout matches them [.dev-ha/rooms/living_room.json] (fixed)
- [DONE] #0064 Inputs for re-baking the private rooms exist only in ~/.cache/self-hosted-ha-v2-look; clearing that cache makes a re-bake impossible [.dev-ha/rooms/source/gaming/kit.mjs:14] (fixed)
- [DONE] #0063 On a real graphics card the car shows rows of tiny bright dots along body creases (not visible with software rendering) [frontend/src/spatial/garage.ts] (fixed)
- [DONE] #0062 Room-off reports a curtain as unconfirmed one second after the command while it is still closing [frontend/src/composables/useRoomOff.ts:19] (fixed)
- [DONE] #0061 Garage shows a vehicle that is offline like a normal one: charge and range keep their normal colour, nothing says offline [frontend/src/components/details/GarageStage.vue:75] (fixed)
- ...and 58 older fixed issues not shown (`pjm search`, or `get_issue(issue_id)` via MCP)

## Decisions
- ...8 earlier decisions not shown (`pjm search`, or `search_events(query)` via MCP)
- Weekly schedule name is optional: a blank name saves an automatic one (device + action, device cut to 20 chars, max 40), and the field shows blank when the stored name equals the automatic one. The running/all device list uses real DeviceTiles in a sheet. [frontend/src/components/controls/ScheduleEditorDialog.vue]
- V2 3D views fall back to the card view when WebGL2 is missing or only software rendering exists (renderer name swiftshader/llvmpipe/software/basic render). Measured: one garage frame costs 0.4-1.6 s in software. failIfMajorPerformanceCaveat alone is not enough, headless Chromium ignores it. [frontend/src/spatial/]
- Charging port of the user's BYD M6 is at the rear right (user, 2026-12-24). Default car.bin uses port right x=1.62 y=0.98; camera stands on the port side, cable leaves toward the car end nearest the port, horizontal offset is not mirrored. [frontend/src/spatial/garage.ts]
- Wall panel is a HUAWEI MatePad 11.5 (user, 2026-12-24), about 3:2. Wall layouts must hold 12 tiles without scrolling from 1100x620 to 1280x830; below 752 px height the header becomes one row. [frontend/src/components/kiosk/KioskRoomView.vue]
- Room names in config.home are Chinese (user, 2026-12-24): 客厅, 游戏室, Yi Nuo 卧室, Poo Yee 卧室, 阳台, 其他; ids unchanged. Browser tests that read config.home use these names. Takes effect after deploying the config and restarting the hub. [config.home/devices.yaml]
- Garage car replacement: npm run car converts any .glb plus car.json to one packed file (max 3 MB, 8 draws), src/assets/models/local/car.bin overrides the default MPV and stays out of git. Guide: frontend/tools/car/README.md [frontend/tools/car/]
- Room files store baked light as 8-bit sqrt(value/max) with one max list per plane (planes[].max) and one for furniture (S.max, capped at 4). A single max per layer left walls 38 of 255 steps and showed contour bands in dim light. [frontend/src/spatial/roomFile.ts]
- Home page 3D view uses one small canvas per room (reuses room() and useSpatialCanvas), loaded one after the other, max 8 models, rest as glass capsules; not one shared canvas. Default stays cards, own choice in ha_home_view. Placement algorithm homePlan.ts. [frontend/src/views/HomeView.vue]
- Browser floor for the V2 front end is Chromium 114 and iOS Safari 17 (was 16.4): sheets, scrims and toasts rely on the Popover API top layer; on iOS 16 the scrim covers the sheet. Documented in FRONTEND_V2_PLAN.md 7.3 and frontend/DESIGN.md. [frontend/]
- Ceiling fan of the gaming room (gaming_room.moes_light_3, a HA light entity) gets display_as: fan in config.home/devices.yaml, because the user said MOES channel 3 drives the fan. Display only; needs the config deployed and the hub restarted. [config.home/devices.yaml]
- One bulb had two entries: config.home keeps bedroom_yinuo.light, bedroom_yinuo.colour_light is removed from devices.yaml and scenes.yaml (user, 2026-12-24) [config.home/devices.yaml]
- 3D rooms up to 959 px wide always use the one-row header (view switch in the title row, readings on one line). Scenes sit beside 其他设备 up to a height of max(800 px, 1.2 x width); the space for scenes grows without a jump. Replaces the 840 px limit. [frontend/src/components/RoomStage.vue]
- Room markers: arrangeMarkers pushes close dots apart per frame along directions fixed at the start of the frame (no swapping while dragging), hit targets stay 44/52 px, a short line links a dot above the wall edge to it. Sweep over the drag range: at most 0.9 px jump per 0.25 degree. [frontend/src/utils/room3d.ts]
- Scenes gaming, gaming_room_off and all_off use bedroom_yinuo.fan (tower fan, now in the gaming room); config.home rooms of the three moved fans match the hub. Bedroom fans stay out of all_off on purpose (user left the choice to us, 2026-12-25). [config.home/scenes.yaml]
- Garage car is the user's own BYD M6 file (Sketchfab, Ddiaz Design, CC BY-NC-SA 4.0): private use only, never in the public repository. Replaces the plan to use the CGTrader BYD Song Plus. Charging port measured at x 1.660 m, y 0.954 m, right side. [.dev-ha/garage/m6/README.md]

## Notes
- gotcha: real cards for 3D checks on this laptop: sg render -c with VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/intel_icd.json (or radeon_icd.json) plus --use-angle=vulkan --ignore-gpu-blocklist --enable-gpu --enable-features=Vulkan. Never run the e2e suite that way: it expects software rendering =... [frontend/src/spatial/view.ts]
- Home data 2026-12-24: the user moved gaming_room.fan to Poo Yee's bedroom and bedroom_yinuo.fan to the gaming room in the hub, but the scenes gaming, gaming_room_off and all_off still use gaming_room.fan. Ask before changing config.home/scenes.yaml. [config.home/scenes.yaml]
- gotcha: the hub reads scenes.yaml only on the first start; afterwards scenes live in its database. Removing a device from devices.yaml leaves stored scenes with one failed action (unknown_device) per run until the scene is edited on the scene page. [config.home/scenes.yaml]
- Gaming room wiring from the 24 h recording: bulb_1 and bulb_2 go offline about 70 s after MOES 1 turns off, light_strip stays online. User: strip runs round the desk, wall lamp is on MOES 1, strip too (contradicts the recording, asked again). [config.home/devices.yaml]
- gotcha: a 3D room file is used only if its id equals the room id and at least one alias in the layout belongs to that room; the home page skips rooms without devices. A finished model without a bound hub device therefore never shows. [frontend/src/utils/roomLayouts.ts]
- New feature: feat(frontend): rebuild the UI with glass cards, 3D rooms and a 3D garage [frontend/e2e/homeSample.ts]
- Correction (user, 2026-12-25): the gaming-room light strip is NOT powered through MOES 1; only the ceiling bulbs and the wall lamp are. The bedroom of the second 3D model has no devices yet, so it stays hidden. [config.home/devices.yaml]
- Correction to issue #0067: the source of the bedroom_yinuo model is .dev-ha/rooms/source/bedroom/bedroom.mjs, not the folder bedroom-yinuo. [.dev-ha/rooms/source/bedroom/bedroom.mjs]
- gotcha: single-layer cloth in the room scripts needs { sheet: true, two: true }; with two alone the bake drops back-facing triangles and close-ups show jagged holes. [.dev-ha/rooms/source/bedroom/bedroom.mjs]
- gotcha: Playwright's software renderer shows z-fighting on the sample living-room rug at home-page size (0.5 mm gap); real Intel and AMD chips do not. Take 3D pictures for docs with sg render and a real chip. [frontend/tools/spatial/living_room.mjs]

## Key files
- `backend/app/core/actions.py`
- `FRONTEND_V2_PLAN.md`
- `config.home/devices.yaml`
- `frontend/src/components/details/GarageStage.vue`
- `backend/app/api/routes.py`
- `frontend/src/styles/base.css`
- `frontend/src/components/kiosk/KioskRoomView.vue`
- `frontend/src/components/RoomStage.vue`
- `backend/app/core/discovery.py`
- `backend/app/core/capabilities.py`
- `frontend/src/utils/deviceMeta.ts`
- `frontend/src/components/details/LightDetailPanel.vue`
- `frontend/src/spatial/garage.ts`
- `frontend/src/spatial/view.ts`
- `config.home/scenes.yaml`
- `frontend/src/stores/devices.ts`
- `frontend/DESIGN.md`
- `backend/app/api/ws.py`
- `backend/app/automations/base.py`
- `DEPLOY.md`

## Open questions
- None logged yet.
