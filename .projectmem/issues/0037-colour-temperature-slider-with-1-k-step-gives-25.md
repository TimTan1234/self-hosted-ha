# #0037 Colour temperature slider with 1 K step gives 2504K at the left end instead of 2500K

- 2026-12-22T08:57:16Z `issue`: Colour temperature slider with 1 K step gives 2504K at the left end instead of 2500K [frontend/src/components/details/LightDetailPanel.vue]
- 2026-12-22T09:12:08Z `fix`: Colour temperature slider step is 50 K; e2e tap at the left end sends exactly 2500 [frontend/src/components/details/LightDetailPanel.vue:233]
