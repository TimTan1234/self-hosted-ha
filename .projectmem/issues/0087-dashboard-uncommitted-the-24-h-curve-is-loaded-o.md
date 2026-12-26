# #0087 Dashboard (uncommitted): the 24 h curve is loaded once and never again while the app stays open, and not retried after an error

- 2026-12-26T04:30:33Z `issue`: Dashboard (uncommitted): the 24 h curve is loaded once and never again while the app stays open, and not retried after an error [frontend/src/components/dashboard/EnergyNasCard.vue]
- 2026-12-26T05:50:31Z `attempt`: DASH-R1: curve loads again when the page is shown after 10 minutes and after an error. Partial: a page that stays visible never loads it again and draws a flat line to now [frontend/src/components/dashboard/EnergyNasCard.vue] (partial)
- 2026-12-26T06:21:54Z `fix`: EnergyNasCard loads the 24 h curve again every 10 min while the page is visible, on return and after an error, and not while the page is away. Checked with a fast-forwarded clock on ecb6fa4. [frontend/src/components/dashboard/EnergyNasCard.vue]
