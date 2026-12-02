# projectmem - self-hosted-ha

_Last updated: 2026-12-02_

## Project purpose
Replace this placeholder with a concise description of what this project does, who it serves, and the main technologies or runtime assumptions.

## Recent issues
- [OPEN] #0002 on_state without attr= never matches ev_charger/vehicle: primary_value has no key for those types [backend/app/automations/base.py:52] (open)
- [OPEN] #0001 ha_client _request drops late subscribe_trigger answers: `not fut.done()` is false after wait_for timeout [backend/app/core/ha_client.py:524,528] (open)

## Decisions
- M0 visual direction locked to Warm Timber, Acoustic Felt & Stoneware (seed:92b7268a261c9686) in frontend/DESIGN.md and tokens.css
- Frontend styling skips Tailwind CSS; uses tokens.css custom properties + @ui-sdk/vue token bridge + Vue Scoped CSS
- M0 scope includes 4 extended UI modules (schedules, energy analysis, scene authoring, room backdrops) explicitly marked '模拟数据 · 后端待扩'; M1-M4 implements live backend APIs first
- Adopted Scheme A (layered architectural SVG + real-time Kelvin/luminance/drape/airflow optics) for Light, Cover, and Climate fine-control panels in DESIGN.md and M0 prototype
- Adopted Mi Home interaction model: tap device card enters full secondary detail page (/device/:alias) with back bar; top-right 44x44px circular power button executes instant optimistic toggle

## Notes
- Open-source references noted by user for future backend/HA work: danielrosehill/Headless-Home-Assistant and designer-living/py-ha-ws-client (no changes made to backend/ during M0 UI work).
- gotcha: WS action_result omits alias and sends only request_id; devices store indexes requestId->alias map for matching results [backend/app/api/ws.py:122]
- gotcha: Playwright chromium binary downloaded but launch fails with missing shared library libatk-1.0.so.0 (requires sudo/system deps install for screenshots/E2E) [frontend/scripts/capture-m2.mjs:39]
- gotcha: asyncio.wait_for cancels the awaited future on timeout, so `fut.done()` is True in the except branch; test abandoned-state via fut.cancelled() or the pending map instead. [backend/app/core/ha_client.py]
- gotcha: vite preview ignores server.proxy; configure preview.proxy in vite.config.ts when verifying production PWA builds against local backend [frontend/vite.config.ts]
- gotcha: mounting @ui-sdk/vue Dialog inside closed list items eagerly initializes sheet-presentation and spikes Lighthouse TBT; lazy-load dialogs with defineAsyncComponent + v-if [frontend/src/components/tiles/SceneChip.vue]

## Key files
- `tokens.css`
- `frontend/DESIGN.md`
- `DESIGN.md`
- `backend/app/api/ws.py`
- `frontend/scripts/capture-m2.mjs`
- `backend/app/core/ha_client.py:524,528`
- `backend/app/automations/base.py`
- `backend/app/core/ha_client.py`
- `frontend/vite.config.ts`
- `vite.config.ts`
- `frontend/src/components/tiles/SceneChip.vue`

## Open questions
- None logged yet.
