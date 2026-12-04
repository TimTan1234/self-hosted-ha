# #0015 Household asker's pending action logged under confirmer origin (ai:<confirmer>) instead of ai:<token name>

- 2026-12-04T03:49:03Z `issue`: Household asker's pending action logged under confirmer origin (ai:<confirmer>) instead of ai:<token name> [backend/app/assistant/pending.py:144-145]
- 2026-12-04T04:08:06Z `fix`: Household asker's proposal now keeps asker token name as origin (origin column); tests XPASS strict, xfail removed [backend/app/assistant/pending.py:144-146]
