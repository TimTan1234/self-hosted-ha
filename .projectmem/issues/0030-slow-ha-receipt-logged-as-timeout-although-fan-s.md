# #0030 Slow HA receipt logged as timeout although fan state changed to the requested value

- 2026-12-22T07:54:11Z `issue`: Slow HA receipt logged as timeout although fan state changed to the requested value [backend/app/core/actions.py:390]
- 2026-12-22T08:14:36Z `fix`: Late HA receipt counts as success when the reading confirms the target; test_receipt_timeout_* pass (not yet checked on the real fan) [backend/app/core/actions.py:340]
