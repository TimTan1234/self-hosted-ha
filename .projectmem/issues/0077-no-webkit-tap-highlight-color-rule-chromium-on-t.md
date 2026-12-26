# #0077 No -webkit-tap-highlight-color rule: Chromium on touch screens paints a blue box over the tapped room model, tab and switch

- 2026-12-25T08:10:35Z `issue`: No -webkit-tap-highlight-color rule: Chromium on touch screens paints a blue box over the tapped room model, tab and switch [frontend/src/styles/base.css:14]
- 2026-12-25T13:28:37Z `fix`: html { -webkit-tap-highlight-color: transparent } in base.css; no blue box in the touch recordings [frontend/src/styles/base.css]
