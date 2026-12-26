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
- ...13 earlier decisions not shown (`pjm search`, or `search_events(query)` via MCP)
- Garage car replacement: npm run car converts any .glb plus car.json to one packed file (max 3 MB, 8 draws), src/assets/models/local/car.bin overrides the default MPV and stays out of git. Guide: frontend/tools/car/README.md [frontend/tools/car/]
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

## Notes
- gotcha: Chromium calls window popstate listeners in registration order (capture does not help) and runs microtasks between them, so vue-router's afterEach fires before later listeners. Register a listener that must come first before createWebHistory(). [frontend/src/router/index.ts]
- gotcha: a DevTools screencast at tablet size (1885x1234) stalls the display for 250 to 950 ms while the garage draws. Judge smoothness there with a trace of SkiaRenderer::SwapBuffers, use the screencast only for picture jumps. [frontend/src/spatial/garage.ts]
- gotcha: page parts that mount later than the page (async RoomStage) miss the animations started in the Transition enter hook and pop in. pageEnter in flight.ts watches for them for 310 ms with a MutationObserver. [frontend/src/utils/flight.ts]
- Merge: feat(frontend): make the room transitions continuous
- gotcha: the real charger service now requires a token (/api/health says auth_required true); a hub with empty FEYREE_TOKEN gets HTTP 403 on /ws and the garage stays offline. Use that service's API_TOKEN, not MYTNB_API_TOKEN. DEPLOY.md and .env.example corrected. [DEPLOY.md]
- gotcha: users can turn a 3D room to azimuth 6-84 and elevation 16-68 degrees; check every new room model at these limits. A window hole without a display-only pane shows there as a black slit, and wall pieces need 1 mm overlap against hairline cracks. [frontend/src/spatial/room.ts]
- New feature: feat(frontend): add Spatial Command Bento dashboard and garage 3D room view [frontend/src/components/dashboard/ClimateAirCard.vue]
- gotcha: garage3d.spec.ts:127 (floor follows night at 22:00) fails on a loaded computer. The floor turns dark after about 10 s at load 8, but after 32 to 41 s at load 13 and more, also on 812d15a; the test waits 30 s. Repeat it alone when the load is below 9. [frontend/e2e/garage3d.spec.ts]
- gotcha: agents copy values from the git-ignored frontend/src/assets/rooms/local/*.json into tests. Room sizes are private and the repository is public: search every change for sizes and names of real rooms before a commit. [frontend/src/__tests__/home3d.spec.ts]
- New feature: feat(frontend): show one large live 3D room on the home page [frontend/src/components/AppShell.vue]

## Key files
- `config.home/devices.yaml`
- `frontend/src/components/RoomStage.vue`
- `frontend/src/components/HomeRooms.vue`
- `backend/app/core/actions.py`
- `FRONTEND_V2_PLAN.md`
- `frontend/src/styles/base.css`
- `frontend/src/components/details/GarageStage.vue`
- `frontend/DESIGN.md`
- `frontend/e2e/family-rooms.spec.ts`
- `backend/app/api/routes.py`
- `frontend/src/components/kiosk/KioskRoomView.vue`
- `frontend/src/spatial/garage.ts`
- `frontend/src/spatial/view.ts`
- `garage3d.spec.ts`
- `DEPLOY.md`
- `backend/app/core/discovery.py`
- `backend/app/core/capabilities.py`
- `frontend/src/utils/deviceMeta.ts`
- `frontend/src/components/details/LightDetailPanel.vue`
- `frontend/src/spatial/room.ts`

## Open questions
- None logged yet.
