# #0002 on_state without attr= never matches ev_charger/vehicle: primary_value has no key for those types

- 2026-12-02T07:03:10Z `issue`: on_state without attr= never matches ev_charger/vehicle: primary_value has no key for those types [backend/app/automations/base.py:52]
- 2026-12-03T08:16:58Z `fix`: primary_value maps ev_charger→status, vehicle→soc (PRIMARY_KEYS in base.py); on_state without attr matches; covered by full suite 641 passed [backend/app/automations/base.py]
