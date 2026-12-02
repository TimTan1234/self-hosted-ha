---
version: 1
slug: "wireframes-m0-prototype-html"
primary_target: "wireframes/m0-prototype.html"
related_targets: ["DESIGN.md","src/styles/tokens.css"]
---

# Surface Brief: Smart Home Control Panel (M0 Prototype & System)

- **Mode:** Operate
- **Scope:** Mobile PWA (375px portrait), Tablet (1024px landscape), and Wall-mounted Kiosk (1280px landscape locked-room + screensaver) for household smart-home daily control.
- **Audience & Job:** Non-technical household members checking home status within 1s and executing reliable device/scene controls within 300ms day and night.
- **Constraints:** Simplified Chinese; Vue 3 + `@ui-sdk/vue`; WCAG AA contrast; ≤150KB gzip main bundle; live backend covers 11 devices / 4 rooms / 4 scenes; 4 extended modules (schedules, energy analysis, scene authoring, room atmosphere backdrops) explicitly labeled `模拟数据 · 后端待扩`.

## Direction contract

- **THESIS:** A calm domestic instrument inspired by warm walnut, acoustic felt, and matte stoneware that replaces cluttered smart-home admin grids with immediate household state readability, circadian night comfort, and unmistakable optimistic feedback.
- **OWN-WORLD:** Deep walnut-charcoal dark surfaces (`#151311` / `#221F1C` / `#2B2622`) and warm oat-stoneware light surfaces (`#F3EFE7` / `#FDFBF7` / `#FFF6F1`) with a single kiln-terracotta active accent (`#E85D2A` dark / `#C2410C` light), functional physical state inks (cooling slate-cyan, active moss green, fault vermilion), fixed-coordinate state cells, and calibrated tick-scale controls (`tabular-nums`).
- **STORY:** Any family member opens the panel and within 1 second verifies live connectivity, climate, active lights, and energy summary, taps the dedicated 44×44px circular power button on any controllable tile for instant 300ms optimistic toggling, or taps the card body to enter its full secondary detail page (`/device/:alias`) with live Scheme A hardware optics and back navigation.
- **FIRST VIEWPORT:** Top circadian status bar (greeting, clock, outdoor temperature/humidity pills, 3-state connection pill, night-mode schedule tag), horizontal 4-scene quick strip (+ new-scene slot), 2-column favorite device tiles (`吸顶灯`, `空调`, `床头灯`, active loads lifted against quiet off-state tiles with top-right 44×44px circular power buttons), room overview cards with subtle atmosphere backdrops, and home energy summary card (`模拟数据 · 后端待扩`), framed by a 5-tab mobile bottom bar (left navigation rail ≥ 900px; nav hidden with enlarged locked-room grid + anti-burn-in screensaver in Kiosk mode; bottom tabs hidden on mobile secondary device pages).
- **FORM:** Candidate 7 (Warm Timber, Acoustic Felt & Stoneware) — list position 7, raised by Saville active-trace emphasis, Timetable fixed-cell state glyphs, Ticket Wallet explicit fault/offline stamps, and Variable Font Specimen live-coupled tabular numerals; seed:92b7268a261c9686.
- **FINISH:** unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
