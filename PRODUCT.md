# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Vue 3 (`<script setup>` + TypeScript strict), Vite, Pinia, Vue Router, `@ui-sdk/core` + `@ui-sdk/vue` (`0.1.0-beta.23`), `vite-plugin-pwa`, `@mdi/js`, `uPlot`, Vitest, Playwright. All frontend dependencies live in `frontend/package.json`. Styling is driven by CSS custom properties (`frontend/src/styles/tokens.css`); whether to layer Tailwind CSS on top is decided during M0 based on `@ui-sdk/vue` styling compatibility.

## Users

- Primary users: non-technical household family members controlling shared home devices every day.
- Usage scene 1 — Mobile PWA (portrait, one-handed): quick status checks and toggles throughout the day and in dim bedrooms at night.
- Usage scene 2 — Wall-mounted Tablet Kiosk (landscape, always-on): locked to a single room, legible from 2–3 meters away, quick single-tap actions by anyone passing by.

## Product Purpose

Replace Home Assistant's technical admin interface for everyday household use with a lightweight, reliable, Simplified Chinese smart-home control panel. Success means seeing truthful home state within 1 second of opening, receiving clear visual feedback within 300ms of tapping, and never misleading the user about device or hub state.

## Positioning

Complete decoupling of hardware driver and household experience: Home Assistant runs headlessly strictly as a hardware driver layer, while a custom FastAPI backend exposes unified business aliases and a capability model. The frontend never talks directly to Home Assistant and never hardcodes any entity ID, device alias, room, or scene.

## Operating Context

- Accessed over home LAN or remotely via Tailscale, deployed same-origin behind a reverse proxy (local dev uses Vite proxy to `backend/tests/dev_stack.py`).
- Three distinct connectivity states must stay clear at all times: Connected (browser + backend + HA), Hub Offline (backend connected, `ha_connected=false`, controllable tiles disabled), and Local Offline (browser disconnected from backend, showing last cached snapshot with stale-data banner).
- Kiosk mode (`?kiosk=1&room=<id>`) hides navigation, locks one room, requests Wake Lock to keep the screen awake, enters an anti-burn-in screensaver after 60s of inactivity, dims automatically at night (22:00–07:00), and absorbs the wake-up touch without triggering any control.
- Interface language: Simplified Chinese (`zh-CN`), browser local timezone, relative timestamps via `Intl.RelativeTimeFormat('zh-CN')`.

## Capabilities and Constraints

- Confirmed live backend capabilities (M1–M4 first implementation, all data fetched dynamically from REST `/api/*` and WebSocket `/ws`):
  - 11 configured devices across 4 rooms (客厅、主卧、厨房、室外) covering `light`, `switch`, `climate`, `cover`, `sensor`, `binary_sensor` (with safe read-only fallback for unknown types).
  - 4 scenes (回家、离家、睡眠、观影) executed via REST with partial-failure reporting.
  - Per-device optimistic update state machine (`idle` / `pending` / `offline`, 5s timeout, automatic rollback on error, `superseded` handling, 200ms slider throttling without incoming state stomping active drag).
  - 24-hour sensor history chart (`uPlot`) with graceful degradation when unavailable.
  - Real-time activity timeline (max 200 items, grouped by date, failing actions highlighted) and `/health` diagnostics in Settings.
  - Bearer token login (`?token=` bootstrap for Kiosk, cleared from URL after saving).
- Extended UI modules included in M0 design system & interactive prototype (confirmed as `模拟数据 · 后端待扩`; M1–M4 implements live backend features first while reserving clean structural slots for future backend expansion and `PLAN.md` update):
  - Device schedules / timers (weekly light schedule, AC scheduled turn-off, night-mode time range).
  - Home energy overview & per-device consumption analysis (summary metric + trend bar chart / per-device ranking).
  - Scene creation and editing entry flow.
  - Room card atmospheric / photo backdrop support.
- Out of scope for this build: full camera streaming controls, smart door lock controls, full media player controls, multi-user / multi-home management, and any changes to `backend/` or `config/`.
- Technical & delivery constraints:
  - Main bundle ≤ 150KB gzip (`uPlot` and Settings lazy-loaded); mid-range mobile cold start to interactive < 1.5s; INP < 200ms; CLS < 0.1.
  - Service Worker caches static assets cache-first; `/api` and `/ws` are never cached; updates prompt the user rather than force-reloading silently.
  - iOS Safari standalone PWA support including `env(safe-area-inset-*)`.
  - M0 design direction & wireframes must stop for explicit user approval before writing Vue application code.

## Brand Commitments

- User supplied 8 smart-home UI reference images as craft-level and interaction benchmarks (not a locked visual mandate): explore distinct visual directions via Impeccable first so the user can choose, while carrying forward practical precision controls and finish discipline inspired by the references.
- Working PWA display name: 「家」 (open to refinement at M0 approval).
- Tone: calm, plain Simplified Chinese, active verbs, zero technical jargon (`entity_id` never exposed in UI).

## Evidence on Hand

- Authoritative project specs: `PLAN.md`, `FRONTEND_BRIEF.md`, `CLAUDE.md`.
- Live device/room/scene definitions and runnable dev stack: `config/devices.yaml`, `config/scenes.yaml`, `backend/tests/dev_stack.py`.
- 8 user-uploaded smart-home reference images (craft & interaction benchmarks).
- Confirmed absences (must never be presented as live backend capabilities): no backend APIs yet for schedules, energy analytics, scene authoring, or room photo uploads; no real household photography assets provided. All such slots in M0 prototypes must be explicitly labeled `模拟数据 · 后端待扩`.

## Product Principles

- One screen, one intent: Home answers only "how is the house right now?" and "what do I do most often?".
- Tap the device card body to open its dedicated secondary detail page (`/device/:alias`) with live hardware visualization and fine-grained controls; tap the dedicated `44×44px` circular power button in the top-right corner of controllable tiles for instant one-tap toggling without leaving the current view.
- State is always trustworthy: normal, pending, hub-offline, local-offline, and failed-rollback states are visually unmistakable.
- Generous ergonomics across distances: minimum 88×88 CSS px tiles, ≥ 44×44 CSS px touch targets, scaled for 2–3m legibility in Kiosk mode.
- Dark-first, comfortable day and night: follows system color scheme by default with full dark and light themes plus automatic nighttime dimming.

## Accessibility & Inclusion

- WCAG AA color contrast across both dark and light themes (≥ 4.5:1 text, ≥ 3:1 large text, control borders, focus rings, and state fills).
- Never rely on color alone to communicate device or connection state; always pair color with text or icon cues.
- Full keyboard navigation, visible focus indicators, sibling accessible controls (card navigation button + dedicated power button, never nested buttons), and screen-reader announcements of complete Chinese device status; `aria-live` announces meaningful state transitions without spamming periodic sensor drift.
- Respect `prefers-reduced-motion` everywhere; Kiosk wake-from-screensaver tap must never accidentally activate a device control.
