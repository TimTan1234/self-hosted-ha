# #0038 Insights shows raw charger_free: feyree HA enum states are missing from CHARGER_STATUS_LABELS

- 2026-12-22T08:57:17Z `issue`: Insights shows raw charger_free: feyree HA enum states are missing from CHARGER_STATUS_LABELS [frontend/src/utils/deviceMeta.ts:536]
- 2026-12-22T09:12:09Z `fix`: All eight charger_* states have Chinese labels in insights and sensor tiles; deviceMeta.spec.ts and insights.spec.ts pass [frontend/src/utils/deviceMeta.ts:568]
