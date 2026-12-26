# #0085 Dashboard (uncommitted): opening the app at home cuts the activity page to 10 entries; fetchActivity(10) marks the list as loaded

- 2026-12-26T04:30:31Z `issue`: Dashboard (uncommitted): opening the app at home cuts the activity page to 10 entries; fetchActivity(10) marks the list as loaded [frontend/src/composables/useDashboardTelemetry.ts:561]
- 2026-12-26T05:50:32Z `fix`: The home page no longer requests 10 entries; start at home then activity page shows 120 of 120 (dashcheck.mjs), new test in polish.spec.ts passes [frontend/src/composables/useDashboardTelemetry.ts]
