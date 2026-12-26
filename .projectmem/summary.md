# projectmem - self-hosted-ha

_Last updated: 2026-12-26_

## Project purpose
Replace this placeholder with a concise description of what this project does, who it serves, and the main technologies or runtime assumptions.

## Recent issues
- [OPEN] #0090 Dashboard (uncommitted): garage3d.spec.ts:251 fails, getByRole link 车库 now matches three links on the home page (needs exact) [frontend/e2e/garage3d.spec.ts:251] (open)
- [OPEN] #0087 Dashboard (uncommitted): the 24 h curve is loaded once and never again while the app stays open, and not retried after an error [frontend/src/components/dashboard/EnergyNasCard.vue] (open)
  - Partial attempt: DASH-R1: curve loads again when the page is shown after 10 minutes and after an error. Partial: a page that stays visible never loads it again and draws a flat line to now [frontend/src/components/dashboard/EnergyNasCard.vue]
- [OPEN] #0084 Dashboard (uncommitted): untouched pages draw 60 frames/s (was 0): aurora drift, fan-spin and ping dots; also wall panel and room page with a running fan [frontend/src/components/tiles/AmbientLight.vue, frontend/src/components/tiles/DeviceTile.vue] (open)
  - Partial attempt: DASH-R1: one switch data-motion-idle stops the loops 10 s after the last touch, wall panel never plays them. Partial: the 60 s clock in ui.ts calls wakeMotion, so home and room page draw 60 fps for 10 s of every minute [frontend/src/stores/ui.ts:386]
- [OPEN] #0071 scripts/verify-pwa-lighthouse.mjs --desktop fails since the V2 redesign: it waits for .rail-status, which no longer exists [frontend/scripts/verify-pwa-lighthouse.mjs:234] (open)
- [OPEN] #0034 Gaming room purifier filter sensor missing from config.home so filter reminder has no usable sensor [config.home/devices.yaml] (open)
- [OPEN] #0001 ha_client _request drops late subscribe_trigger answers: `not fut.done()` is false after wait_for timeout [backend/app/core/ha_client.py:524,528] (open)
- [DONE] #0091 Room opened directly: 复位视角 can appear although nobody turned the room; syncRotated() runs 240 ms into the 6 degree entrance swing [frontend/src/components/RoomStage.vue:169] (fixed)
- [DONE] #0089 Dashboard (uncommitted): phone room strip starts at x=0 instead of 16 (no scroll-padding), pills are 36 px high (rule 44), tiles fade twice at the view switch [frontend/src/components/dashboard/RoomsMatrixCard.vue, frontend/src/views/HomeView.vue] (fixed)
- [DONE] #0088 Dashboard (uncommitted): family-rooms.spec.ts:289 fails, the home page curve adds a third history request (expected 2) [frontend/e2e/family-rooms.spec.ts:289] (fixed)
- [DONE] #0086 Dashboard (uncommitted): 实时功耗 adds MOES switch and charger, curve shows MOES only (7.13 kW above a 34.5 W curve); 128.6 kWh badge is the PC [frontend/src/composables/useDashboardTelemetry.ts] (fixed)
- [DONE] #0085 Dashboard (uncommitted): opening the app at home cuts the activity page to 10 entries; fetchActivity(10) marks the list as loaded [frontend/src/composables/useDashboardTelemetry.ts:561] (fixed)
- [DONE] #0083 MO-1 worktree: after a browser swipe-back with its own animation the return flight still plays, and the next room entry has no motion [frontend/src/utils/flight.ts:pop] (fixed)
- [DONE] #0082 MO-1 worktree: on entering a room the device dots stay hidden behind the flying model until about 860 ms, then pop in all at once [frontend/src/components/RoomStage.vue:show()] (fixed)
- [DONE] #0081 Commit b7fad18 fails one browser test on a clean checkout: family-rooms.spec.ts counts 7 and 37 tiles, which needs the garage devices that are only in the uncommitted config.home/devices.yaml [frontend/e2e/family-rooms.spec.ts:132] (fixed)
- [DONE] #0080 Phone 更多 menu can open again by itself: the native toggle event of <details> arrives after a quick close, sees open=true with menuOpen=false and sets menuOpen back to true (1 of 6 browser runs under load) [frontend/src/components/AppShell.vue:95] (fixed)
- [DONE] #0079 Garage: first visit shows a blank page for about 70 ms, the car follows about 280 ms after the numbers, no entrance motion [frontend/src/components/details/GarageCanvas.vue:12] (fixed)
- ...and 75 older fixed issues not shown (`pjm search`, or `get_issue(issue_id)` via MCP)

## Decisions
- ...12 earlier decisions not shown (`pjm search`, or `search_events(query)` via MCP)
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
- config.home enables the garage: room garage (order 6, 其他 moves to 7), garage.charger (favourite) and garage.car, source feyree. The hub needs FEYREE_URL in .env; when it is empty the garage page still shows the car, but charger and car stay offline. [config.home/devices.yaml]
- Room transitions (user, 2026-12-25): one live canvas per room travels between home page and room page (critically damped, 0.46 s in, 0.40 s out), rooms switch side by side, cards grow out of dots, garage entrance 1.25 s. Replaces "back has no transition". Astra builds it from 2026-12-28. [frontend/DESIGN.md]
- Room transitions, measured on b7fad18: HomeView stays in KeepAlive (starts moving 60 ms earlier on a 4x slower CPU than a rebuild); canvases over 1.7 MP are drawn at about 1.1 MP while the room moves and sharp again at rest (tablet switch gap 67 ms to 33 ms). [frontend/src/spatial/view.ts]
- Room-motion packages MO-2-R1, MO-3 and MO-4 are coded by Gemini Neon high (Paseo antigravity/gemini-4-neon) instead of Astra, because the ChatGPT quota is out until 2026-12-28 (user, 2026-12-25: 让gemini继续做). Main session still reviews, records and runs all tests. [frontend/]

## Notes
- gotcha: the 3D car is drawn only on the garage page and needs both an ev_charger and a vehicle device in one room; without them the 车库 entry is missing from the navigation, even if car.bin is in the web build. [frontend/src/components/details/GarageStage.vue]
- New feature: feat(config): enable the garage room, charger and car [config.home/devices.yaml]
- Merge: docs(design): set the rules for the room transitions
- gotcha: Chromium calls window popstate listeners in registration order (capture does not help) and runs microtasks between them, so vue-router's afterEach fires before later listeners. Register a listener that must come first before createWebHistory(). [frontend/src/router/index.ts]
- gotcha: a DevTools screencast at tablet size (1885x1234) stalls the display for 250 to 950 ms while the garage draws. Judge smoothness there with a trace of SkiaRenderer::SwapBuffers, use the screencast only for picture jumps. [frontend/src/spatial/garage.ts]
- gotcha: page parts that mount later than the page (async RoomStage) miss the animations started in the Transition enter hook and pop in. pageEnter in flight.ts watches for them for 310 ms with a MutationObserver. [frontend/src/utils/flight.ts]
- Merge: feat(frontend): make the room transitions continuous
- gotcha: the real charger service now requires a token (/api/health says auth_required true); a hub with empty FEYREE_TOKEN gets HTTP 403 on /ws and the garage stays offline. Use that service's API_TOKEN, not MYTNB_API_TOKEN. DEPLOY.md and .env.example corrected. [DEPLOY.md]
- gotcha: users can turn a 3D room to azimuth 6-84 and elevation 16-68 degrees; check every new room model at these limits. A window hole without a display-only pane shows there as a black slit, and wall pieces need 1 mm overlap against hairline cracks. [frontend/src/spatial/room.ts]
- New feature: feat(frontend): add Spatial Command Bento dashboard and garage 3D room view [frontend/src/components/dashboard/ClimateAirCard.vue]

## Key files
- `config.home/devices.yaml`
- `frontend/src/components/RoomStage.vue`
- `backend/app/core/actions.py`
- `FRONTEND_V2_PLAN.md`
- `frontend/src/styles/base.css`
- `frontend/src/components/details/GarageStage.vue`
- `frontend/e2e/family-rooms.spec.ts`
- `frontend/DESIGN.md`
- `backend/app/api/routes.py`
- `frontend/src/components/kiosk/KioskRoomView.vue`
- `frontend/src/spatial/garage.ts`
- `frontend/src/spatial/view.ts`
- `DEPLOY.md`
- `backend/app/core/discovery.py`
- `backend/app/core/capabilities.py`
- `frontend/src/utils/deviceMeta.ts`
- `frontend/src/components/details/LightDetailPanel.vue`
- `family-rooms.spec.ts`
- `config.home/scenes.yaml`
- `frontend/src/stores/devices.ts`

## Open questions
- None logged yet.
