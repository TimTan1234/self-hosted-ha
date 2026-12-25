# #0048 Charge schedule time field sends on the first change event: typing 07:30 sends early, and an iPhone wheel sends on open

- 2026-12-23T15:32:59Z `issue`: Charge schedule time field sends on the first change event: typing 07:30 sends early, and an iPhone wheel sends on open [frontend/src/components/details/EVChargerDetailPanel.vue:32]
- 2026-12-23T19:59:44Z `fix`: The time field only keeps a draft; the confirm button sends one schedule command. Browser check: typing 07:30 sends nothing, confirm sends delay_minutes once; evVehicle.spec.ts passes [frontend/src/components/details/EVChargerDetailPanel.vue:28]
