# #0086 Dashboard (uncommitted): 实时功耗 adds MOES switch and charger, curve shows MOES only (7.13 kW above a 34.5 W curve); 128.6 kWh badge is the PC

- 2026-12-26T04:30:32Z `issue`: Dashboard (uncommitted): 实时功耗 adds MOES switch and charger, curve shows MOES only (7.13 kW above a 34.5 W curve); 128.6 kWh badge is the PC [frontend/src/composables/useDashboardTelemetry.ts]
- 2026-12-26T05:50:34Z `fix`: Headline, curve and pill use one named sensor (游戏室 功率 32.5 W, highest 34.49 W), charger power stays in the car card, kWh carries its name, title is 能源 without host data [frontend/src/composables/useDashboardTelemetry.ts]
