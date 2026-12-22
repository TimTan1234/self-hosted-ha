# projectmem - self-hosted-ha

_Last updated: 2026-12-22_

## Project purpose
Replace this placeholder with a concise description of what this project does, who it serves, and the main technologies or runtime assumptions.

## Recent issues
- [OPEN] #0034 Gaming room purifier filter sensor missing from config.home so filter reminder has no usable sensor [config.home/devices.yaml] (open)
- [OPEN] #0031 Switch thumb misaligned: base.css translate and per-component transform both apply [frontend/src/styles/base.css:124] (open)
- [OPEN] #0001 ha_client _request drops late subscribe_trigger answers: `not fut.done()` is false after wait_for timeout [backend/app/core/ha_client.py:524,528] (open)
- [DONE] #0033 Activity shows slug (bu) for deleted scenes instead of their name [frontend/src/views/ActivityView.vue] (fixed)
- [DONE] #0032 Colour-temperature light shown as colour mode because HA also reports rgb_color in color_temp mode [backend/app/core/capabilities.py:229] (fixed)
- [DONE] #0030 Slow HA receipt logged as timeout although fan state changed to the requested value [backend/app/core/actions.py:390] (fixed)
- [DONE] #0029 Light brightness +1 step stalls (57% sent, lamp reports 56%): HA rounds brightness_pct down and lamp truncates [backend/app/core/capabilities.py:269] (fixed)
- [DONE] #0028 set_volume on player without reported volume shows false "reverted" toast after success [frontend/src/components/details/MediaPlayerDetailPanel.vue:33] (fixed)
- [DONE] #0027 Vacancy scene cannot be renamed or disabled in editor while its presence sensor is offline [backend/app/core/scenes.py:472] (fixed)
- [DONE] #0026 Scene play reported unconfirmed when player buffers longer than 1.5 s [backend/app/core/actions.py:89] (fixed)
- [DONE] #0025 Scene set_volume reported unconfirmed when volume is unreported or rounded; review allowlist lacks volume [backend/app/core/actions.py:90] (fixed)
- [DONE] #0024 Scene/schedule pause on idle or off player reported unconfirmed: expected_state only accepts paused [backend/app/core/actions.py:88] (fixed)
- [DONE] #0023 Held real press released only after all auto calls finish: overlapping call C delays release past call A's completion (test_overlapping_auto_calls_do_not_delay_a_held_press_past_the_first_call) [backend/app/core/origins.py:finish (_auto_pending check)] (fixed)
- ...and 21 older fixed issues not shown (`pjm search`, or `get_issue(issue_id)` via MCP)

## Decisions
- M0 visual direction locked to Warm Timber, Acoustic Felt & Stoneware (seed:92b7268a261c9686) in frontend/DESIGN.md and tokens.css
- Frontend styling skips Tailwind CSS; uses tokens.css custom properties + @ui-sdk/vue token bridge + Vue Scoped CSS
- M0 scope includes 4 extended UI modules (schedules, energy analysis, scene authoring, room backdrops) explicitly marked '模拟数据 · 后端待扩'; M1-M4 implements live backend APIs first
- Adopted Scheme A (layered architectural SVG + real-time Kelvin/luminance/drape/airflow optics) for Light, Cover, and Climate fine-control panels in DESIGN.md and M0 prototype
- Adopted Mi Home interaction model: tap device card enters full secondary detail page (/device/:alias) with back bar; top-right 44x44px circular power button executes instant optimistic toggle
- Gemini Live proxy: backend/app/assistant/live.py, WS /ws/assistant/live, POST /api/assistant/live/wake; live seconds quota reserved at start, refunded at close (assistant_live_usage); API key sent in x-goog-api-key header (docs only show ?key=)
- Device discovery (option A): unmapped HA entities become admin-confirmed candidates; added devices stored in SQLite discovered_devices and hot-added (no restart); devices.yaml wins conflicts; DELETE /api/devices/{alias} allowed even when discovery disabled; WS discovery topic admin-only. [backend/app/core/discovery.py]

## Notes
- gotcha: mounting @ui-sdk/vue Dialog inside closed list items eagerly initializes sheet-presentation and spikes Lighthouse TBT; lazy-load dialogs with defineAsyncComponent + v-if [frontend/src/components/tiles/SceneChip.vue]
- New feature: Add real-home config (config.home) selectable via CONFIG_PATH [config.home/devices.yaml]
- gotcha: websockets.client logs handshake headers (x-goog-api-key) at DEBUG; app/api/auth.py CredentialLogFilter on that logger is what prevents the leak. Keep the filter if the logger setup changes. [backend/app/api/auth.py:168-172]
- gotcha: frontend/public files keep NAS checkout modes in the image; strict umask made nginx 403 icons/worklets and broke PWA install. Dockerfile now runs chmod -R a+rX on html dir [frontend/Dockerfile]
- New feature: Add frontend device auto-discovery, batch add, and removal flow [frontend/src/api/http.ts]
- New feature: Add attached entities, device grouping, event buttons, unassigned room, scroll reset, and editable favorite sorting [backend/app/api/routes.py]
- Merge: Hide mobile room tab scrollbars while preserving scrolling and trim redundant UI hints
- New feature: feat: household protection, schedule review, wake word and family features [backend/app/api/auth.py]
- New feature: feat: household templates, media controls and personal favorites [backend/app/api/routes.py]
- gotcha: test_pong_timeout_triggers_reconnect can fail under heavy parallel load because the reconnect clears last_error before the assertion; passes 5/5 alone [backend/tests/test_ha_client.py:321]

## Key files
- `backend/app/core/actions.py`
- `backend/app/api/routes.py`
- `backend/app/core/discovery.py`
- `backend/app/core/capabilities.py`
- `backend/app/automations/base.py`
- `DEPLOY.md`
- `backend/README.md`
- `frontend/src/views/ActivityView.vue`
- `frontend/src/stores/devices.ts`
- `tokens.css`
- `backend/app/api/ws.py`
- `config.home/devices.yaml`
- `backend/app/automations/engine.py`
- `backend/app/api/limits.py`
- `backend/app/api/assistant_routes.py:get_audio`
- `backend/app/assistant/service.py:refresh_suggestions`
- `backend/app/api/assistant_routes.py:ChatBody`
- `backend/app/assistant/live.py:51-57, 216-238`
- `backend/app/assistant/live.py:170-198, 300-313`
- `backend/app/assistant/service.py`

## Open questions
- None logged yet.
