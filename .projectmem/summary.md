# projectmem - self-hosted-ha

_Last updated: 2026-12-08_

## Project purpose
Replace this placeholder with a concise description of what this project does, who it serves, and the main technologies or runtime assumptions.

## Recent issues
- [OPEN] #0001 ha_client _request drops late subscribe_trigger answers: `not fut.done()` is false after wait_for timeout [backend/app/core/ha_client.py:524,528] (open)
- [DONE] #0023 Held real press released only after all auto calls finish: overlapping call C delays release past call A's completion (test_overlapping_auto_calls_do_not_delay_a_held_press_past_the_first_call) [backend/app/core/origins.py:finish (_auto_pending check)] (fixed)
- [DONE] #0022 Group override dropped when its alias is removed; re-adding same entity under new alias does not restore main [backend/app/core/discovery.py:remove (delete_group_main when entity unmapped)] (fixed)
- [DONE] #0021 Grouped sibling add sends device_update for new alias before device_added (spec: none) [backend/app/core/discovery.py:add (store.add_alias before device_added)] (fixed)
- [DONE] #0020 GET /api/devices/{alias}/entities: non-string registry name raises TypeError in sort (500), should skip malformed row [backend/app/api/routes.py:352] (fixed)
- [DONE] #0019 Discovery: DELETE /api/devices/{alias} not 503 when DISCOVERY_ENABLED=false (README says it is) [backend/app/api/discovery_routes.py:77] (fixed)
- [DONE] #0018 Discovery: add without name stores no name, suggested registry name ignored [backend/app/core/discovery.py:339] (fixed)
- [DONE] #0017 Discovery: two candidates with same slug in one room get the same suggested alias (not unique) [backend/app/core/discovery.py:255] (fixed)
- [DONE] #0016 Prompt person sanitizer does not strip line breaks (service.py regex lacks \n, \r) [backend/app/assistant/service.py:236] (fixed)
- [DONE] #0015 Household asker's pending action logged under confirmer origin (ai:<confirmer>) instead of ai:<token name> [backend/app/assistant/pending.py:144-145] (fixed)
- [DONE] #0014 Live quota: LIVE_MAX_SESSION_S below 5 always gives quota because MIN_GRANT_S applies to the session cap (xfail test_session_cap_below_five_seconds_still_starts) [backend/app/assistant/store.py:147-148] (fixed)
- ...and 12 older fixed issues not shown (`pjm search`, or `get_issue(issue_id)` via MCP)

## Decisions
- M0 visual direction locked to Warm Timber, Acoustic Felt & Stoneware (seed:92b7268a261c9686) in frontend/DESIGN.md and tokens.css
- Frontend styling skips Tailwind CSS; uses tokens.css custom properties + @ui-sdk/vue token bridge + Vue Scoped CSS
- M0 scope includes 4 extended UI modules (schedules, energy analysis, scene authoring, room backdrops) explicitly marked '模拟数据 · 后端待扩'; M1-M4 implements live backend APIs first
- Adopted Scheme A (layered architectural SVG + real-time Kelvin/luminance/drape/airflow optics) for Light, Cover, and Climate fine-control panels in DESIGN.md and M0 prototype
- Adopted Mi Home interaction model: tap device card enters full secondary detail page (/device/:alias) with back bar; top-right 44x44px circular power button executes instant optimistic toggle
- Gemini Live proxy: backend/app/assistant/live.py, WS /ws/assistant/live, POST /api/assistant/live/wake; live seconds quota reserved at start, refunded at close (assistant_live_usage); API key sent in x-goog-api-key header (docs only show ?key=)
- Device discovery (option A): unmapped HA entities become admin-confirmed candidates; added devices stored in SQLite discovered_devices and hot-added (no restart); devices.yaml wins conflicts; DELETE /api/devices/{alias} allowed even when discovery disabled; WS discovery topic admin-only. [backend/app/core/discovery.py]

## Notes
- Open-source references noted by user for future backend/HA work: danielrosehill/Headless-Home-Assistant and designer-living/py-ha-ws-client (no changes made to backend/ during M0 UI work).
- gotcha: WS action_result omits alias and sends only request_id; devices store indexes requestId->alias map for matching results [backend/app/api/ws.py:122]
- gotcha: Playwright chromium binary downloaded but launch fails with missing shared library libatk-1.0.so.0 (requires sudo/system deps install for screenshots/E2E) [frontend/scripts/capture-m2.mjs:39]
- gotcha: asyncio.wait_for cancels the awaited future on timeout, so `fut.done()` is True in the except branch; test abandoned-state via fut.cancelled() or the pending map instead. [backend/app/core/ha_client.py]
- gotcha: vite preview ignores server.proxy; configure preview.proxy in vite.config.ts when verifying production PWA builds against local backend [frontend/vite.config.ts]
- gotcha: mounting @ui-sdk/vue Dialog inside closed list items eagerly initializes sheet-presentation and spikes Lighthouse TBT; lazy-load dialogs with defineAsyncComponent + v-if [frontend/src/components/tiles/SceneChip.vue]
- New feature: Add real-home config (config.home) selectable via CONFIG_PATH [config.home/devices.yaml]
- gotcha: websockets.client logs handshake headers (x-goog-api-key) at DEBUG; app/api/auth.py CredentialLogFilter on that logger is what prevents the leak. Keep the filter if the logger setup changes. [backend/app/api/auth.py:168-172]
- gotcha: frontend/public files keep NAS checkout modes in the image; strict umask made nginx 403 icons/worklets and broke PWA install. Dockerfile now runs chmod -R a+rX on html dir [frontend/Dockerfile]
- New feature: Add frontend device auto-discovery, batch add, and removal flow [frontend/src/api/http.ts]

## Key files
- `backend/app/core/discovery.py`
- `tokens.css`
- `backend/app/automations/base.py`
- `backend/app/api/routes.py`
- `backend/app/api/limits.py`
- `backend/app/api/assistant_routes.py:get_audio`
- `backend/app/assistant/service.py:refresh_suggestions`
- `backend/app/api/assistant_routes.py:ChatBody`
- `backend/app/assistant/live.py:51-57, 216-238`
- `backend/app/assistant/live.py:170-198, 300-313`
- `backend/app/assistant/service.py`
- `backend/app/api/discovery_routes.py`
- `test_discovery.py`
- `frontend/DESIGN.md`
- `DESIGN.md`
- `backend/app/api/ws.py`
- `frontend/scripts/capture-m2.mjs`
- `backend/app/core/ha_client.py:524,528`
- `backend/app/core/ha_client.py`
- `vite.config.ts`

## Open questions
- None logged yet.
