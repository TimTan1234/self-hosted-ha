# projectmem - self-hosted-ha

_Last updated: 2026-12-26_

## Project purpose
Replace this placeholder with a concise description of what this project does, who it serves, and the main technologies or runtime assumptions.

## Recent issues
- [OPEN] #0071 scripts/verify-pwa-lighthouse.mjs --desktop fails since the V2 redesign: it waits for .rail-status, which no longer exists [frontend/scripts/verify-pwa-lighthouse.mjs:234] (open)
- [OPEN] #0034 Gaming room purifier filter sensor missing from config.home so filter reminder has no usable sensor [config.home/devices.yaml] (open)
- [OPEN] #0001 ha_client _request drops late subscribe_trigger answers: `not fut.done()` is false after wait_for timeout [backend/app/core/ha_client.py:524,528] (open)
- [DONE] #0099 mobile.spec.ts "phone layout and touch controls" fails: the status pills moved into .home-header and reach 16 px beyond it on phones [frontend/src/views/HomeView.vue] (fixed)
- [DONE] #0098 3D home: a lamp change that arrives while its room is prepared for the first picture is lost, the room shows the old light [frontend/src/components/RoomModel.vue] (fixed)
- [DONE] #0097 Production build loads the 633 kB Three.js chunk on every page since 812d15a: pan.ts pulls shared app code into the spatial chunk [frontend/vite.config.ts] (fixed)
- [DONE] #0096 3D home: swapping two rooms while Home Assistant is away gives each room the lamp light of the other one [frontend/src/composables/useRoomLighting.ts] (fixed)
- [DONE] #0095 3D home: with a saved snapshot the large room is always the first one, the occupied or most active room is ignored [frontend/src/components/HomeRooms.vue] (fixed)
- [DONE] #0094 3D home (uncommitted): aria-label holds only the room name, screen readers no longer get temperature or status of a room [frontend/src/components/HomeRooms.vue:113] (fixed)
- [DONE] #0093 3D home (uncommitted): room labels cut the room name before the status text (游··, Yi Nuo ···) on phone and landscape tablet [frontend/src/components/HomeRooms.vue:153] (fixed)
- [DONE] #0092 3D home (uncommitted): stage capped to first screen on landscape tablet, living room 124 px wide (was 178), names vanish [frontend/src/components/HomeRooms.vue:64] (fixed)
- [DONE] #0091 Room opened directly: 复位视角 can appear although nobody turned the room; syncRotated() runs 240 ms into the 6 degree entrance swing [frontend/src/components/RoomStage.vue:169] (fixed)
- [DONE] #0090 Dashboard (uncommitted): garage3d.spec.ts:251 fails, getByRole link 车库 now matches three links on the home page (needs exact) [frontend/e2e/garage3d.spec.ts:251] (fixed)
- ...and 86 older fixed issues not shown (`pjm search`, or `get_issue(issue_id)` via MCP)

## Decisions
- ...14 earlier decisions not shown (`pjm search`, or `search_events(query)` via MCP)
- Room files store baked light as 8-bit sqrt(value/max) with one max list per plane (planes[].max) and one for furniture (S.max, capped at 4). A single max per layer left walls 38 of 255 steps and showed contour bands in dim light. [frontend/src/spatial/roomFile.ts]
- Browser floor for the V2 front end is Chromium 114 and iOS Safari 17 (was 16.4): sheets, scrims and toasts rely on the Popover API top layer; on iOS 16 the scrim covers the sheet. Documented in FRONTEND_V2_PLAN.md 7.3 and frontend/DESIGN.md. [frontend/]
- Ceiling fan of the gaming room (gaming_room.moes_light_3, a HA light entity) gets display_as: fan in config.home/devices.yaml, because the user said MOES channel 3 drives the fan. Display only; needs the config deployed and the hub restarted. [config.home/devices.yaml]
- One bulb had two entries: config.home keeps bedroom_yinuo.light, bedroom_yinuo.colour_light is removed from devices.yaml and scenes.yaml (user, 2026-12-24) [config.home/devices.yaml]
- 3D rooms up to 959 px wide always use the one-row header (view switch in the title row, readings on one line). Scenes sit beside 其他设备 up to a height of max(800 px, 1.2 x width); the space for scenes grows without a jump. Replaces the 840 px limit. [frontend/src/components/RoomStage.vue]
- Room markers: arrangeMarkers pushes close dots apart per frame along directions fixed at the start of the frame (no swapping while dragging), hit targets stay 44/52 px, a short line links a dot above the wall edge to it. Sweep over the drag range: at most 0.9 px jump per 0.25 degree. [frontend/src/utils/room3d.ts]
- Scenes gaming, gaming_room_off and all_off use bedroom_yinuo.fan (tower fan, now in the gaming room); config.home rooms of the three moved fans match the hub. Bedroom fans stay out of all_off on purpose (user left the choice to us, 2026-12-25). [config.home/scenes.yaml]
- Garage car is the user's own BYD M6 file (Sketchfab, Ddiaz Design, CC BY-NC-SA 4.0): private use only, never in the public repository. Replaces the plan to use the CGTrader BYD Song Plus. Charging port measured at x 1.660 m, y 0.954 m, right side. [.dev-ha/garage/m6/README.md]
- config.home enables the garage: room garage (order 6, 其他 moves to 7), garage.charger (favourite) and garage.car, source feyree. The hub needs FEYREE_URL in .env; when it is empty the garage page still shows the car, but charger and car stay offline. [config.home/devices.yaml]
- Room transitions (user, 2026-12-25): one live canvas per room travels between home page and room page (critically damped, 0.46 s in, 0.40 s out), rooms switch side by side, cards grow out of dots, garage entrance 1.25 s. Replaces "back has no transition". Astra builds it from 2026-12-28. [frontend/DESIGN.md]
- Room transitions, measured on b7fad18: HomeView stays in KeepAlive (starts moving 60 ms earlier on a 4x slower CPU than a rebuild); canvases over 1.7 MP are drawn at about 1.1 MP while the room moves and sharp again at rest (tablet switch gap 67 ms to 33 ms). [frontend/src/spatial/view.ts]
- Room-motion packages MO-2-R1, MO-3 and MO-4 are coded by Gemini Neon high (Paseo antigravity/gemini-4-neon) instead of Astra, because the ChatGPT quota is out until 2026-12-28 (user, 2026-12-25: 让gemini继续做). Main session still reviews, records and runs all tests. [frontend/]
- 3D home page (user, 2026-12-26, after a sample): one large live room plus the other rooms small beside it (tablet) or below it (phone); a tap swaps two rooms, a tap on the large room enters it. Favourites and cards stay. First visit: tablet 3D, phone cards. [frontend/src/components/HomeRooms.vue]
- Home page 3D view: one live canvas per room, not one shared canvas; at most 8 models, other rooms are glass capsules. Layout comes from planStage in homePlan.ts, the choice is kept in ha_home_view. Without a saved choice: 3D from 768 px on, cards on phones. [frontend/src/components/HomeRooms.vue]
- 3D home page starts with the whole home (user, 2026-12-26, after a sample): model "house" is the first large picture, lit by the real lamps; small rooms stay beside it and swap with it; a tap on a room inside the house opens that room. Without a house file the page stays as it is. [frontend/src/components/HomeRooms.vue]

## Notes
- New feature: feat(frontend): show one large live 3D room on the home page [frontend/src/components/AppShell.vue]
- gotcha: fit() in room.ts keeps the camera range at distance ±5.5 m. A model larger than one room (for example a whole home) loses its far floor and near edge; widen near and far with the model size first. [frontend/src/spatial/room.ts:266]
- gotcha: after lean() in the room tool, boxes with shared corner normals bake black, because the light point moves inside the object. Give each face its own corner at hard edges before the bake. [frontend/tools/spatial/kit.mjs]
- Whole-home model for the 3D home page: private files .dev-ha/rooms/house.{bin,json}, scene and commands in .dev-ha/rooms/source/house (see source/README.md). Work order DASH-D1 with a sample patch is in ~/.cache/self-hosted-ha-v2-look/briefs/DASH. Never commit the floor plan while the repository... [frontend/src/assets/rooms/local/]
- gotcha: Playwright `page.clock.setFixedTime()` replaces requestAnimationFrame with timers that are not tied to painting. Never use it when filming or measuring motion: the home page seemed to flash at full opacity on the way back, but only with the fixed clock. [playwright]
- DASH-D1 (whole home on the 3D home page) is written by the Gemini agent in the separate copy ~/.cache/ha-d1, because the user's Astra agent 73e4d66e still has open work in the main checkout. Merge its git diff into frontend/ only after Astra has finished, then run all tests again. [frontend/]
- gotcha: e2e/room3d.spec.ts "另一连接操作后 1 秒内刷新，后台暂停" is at its 1 s limit in the software renderer. Measured on the pushed state too: median 0.84 s, up to 1.9 s at load 8 to 14. On a real graphics card the picture follows after about 5 ms (60 ms with a 6x slowed processor). Repeat it alone before... [frontend/e2e/room3d.spec.ts]
- DASH-D1 (whole home on the 3D home page) is accepted after one rework round: 68 behaviour checks and films on a real graphics card are good. The code is still only in the separate copy ~/.cache/ha-d1 (git diff there). Next: merge after the user's Astra agent 73e4d66e has finished, copy... [frontend/src/components/HomeRooms.vue]
- DASH-D1 (whole home) is merged into the main checkout on top of Astra's open work, not committed yet. Paseo unloaded the idle Astra session 73e4d66e at 15:20 UTC, and paseo-codex-autoswitch only resumes sessions with status "error", so it will not continue by itself. The state before the merge... [frontend/]
- gotcha: soak/spatial.spec.ts failed once in Astra's last run (no answer from the page for 10 s) while several test suites ran at the same time. It passes alone in 3.0 min and with the processor limited to about a third (systemd-run --user --scope -p CPUQuota=250%) in 3.5 min. Run the soak tests... [frontend/soak/spatial.spec.ts]

## Key files
- `config.home/devices.yaml`
- `frontend/src/components/RoomStage.vue`
- `frontend/src/components/HomeRooms.vue`
- `backend/app/core/actions.py`
- `FRONTEND_V2_PLAN.md`
- `frontend/src/styles/base.css`
- `frontend/e2e/family-rooms.spec.ts`
- `frontend/src/components/details/GarageStage.vue`
- `frontend/DESIGN.md`
- `backend/app/api/routes.py`
- `frontend/src/components/kiosk/KioskRoomView.vue`
- `frontend/src/spatial/garage.ts`
- `frontend/src/spatial/view.ts`
- `garage3d.spec.ts`
- `frontend/src/spatial/room.ts`
- `/.cache`
- `DEPLOY.md`
- `frontend/src/components/AppShell.vue`
- `backend/app/core/discovery.py`
- `backend/app/core/capabilities.py`

## Open questions
- None logged yet.
