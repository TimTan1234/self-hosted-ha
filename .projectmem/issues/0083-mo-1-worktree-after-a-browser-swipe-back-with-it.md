# #0083 MO-1 worktree: after a browser swipe-back with its own animation the return flight still plays, and the next room entry has no motion

- 2026-12-25T10:13:11Z `issue`: MO-1 worktree: after a browser swipe-back with its own animation the return flight still plays, and the next room entry has no motion [frontend/src/utils/flight.ts:pop]
- 2026-12-25T13:28:44Z `fix`: router/swipe.ts listens before vue-router and marks a native swipe back; no flight after it, normal flight on the next entry (edge.mjs and home3d.spec.ts) [frontend/src/router/swipe.ts]
