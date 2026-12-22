# #0029 Light brightness +1 step stalls (57% sent, lamp reports 56%): HA rounds brightness_pct down and lamp truncates

- 2026-12-22T07:54:11Z `issue`: Light brightness +1 step stalls (57% sent, lamp reports 56%): HA rounds brightness_pct down and lamp truncates [backend/app/core/capabilities.py:269]
- 2026-12-22T08:14:35Z `fix`: Hub sends 0-255 brightness rounded up; test_every_brightness_percent_reaches_ha_as_the_same_percent passes (not yet checked on the real lamp) [backend/app/core/capabilities.py:192]
