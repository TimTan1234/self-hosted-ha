# #0049 Insights range buttons jump 213 px on mouse hover at tablet width: old global .detail:hover filter becomes the containing block

- 2026-12-23T19:53:50Z `issue`: Insights range buttons jump 213 px on mouse hover at tablet width: old global .detail:hover filter becomes the containing block [frontend/src/styles/base.css:247]
- 2026-12-23T20:11:00Z `attempt`: Sent to Astra (package 3b, part A item 1): keep only .tab-link and .ranges button in the old hover filter rule, so .history-box.detail no longer becomes the containing block [frontend/src/styles/base.css:247] (partial)
- 2026-12-23T20:48:04Z `fix`: Removed the global .detail:hover filter from base.css; e2e/family-rooms.spec.ts "insights separates room air, energy and charging" passes again and the range buttons no longer move on hover [frontend/src/styles/base.css]
