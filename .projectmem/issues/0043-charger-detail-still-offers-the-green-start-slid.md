# #0043 Charger detail still offers the green start slider in fault state; only offline disables it, header still says online

- 2026-12-23T02:12:49Z `issue`: Charger detail still offers the green start slider in fault state; only offline disables it, header still says online [frontend/src/components/details/EVChargerDetailPanel.vue:173]
- 2026-12-23T19:59:44Z `fix`: GarageStage shows the fault text and no start slider in the fault state, and offline shows dashes instead of values; checked in rendered fault and offline states on phone and wall [frontend/src/components/details/GarageStage.vue]
