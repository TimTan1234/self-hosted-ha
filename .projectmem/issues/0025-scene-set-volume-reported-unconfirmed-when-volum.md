# #0025 Scene set_volume reported unconfirmed when volume is unreported or rounded; review allowlist lacks volume

- 2026-12-22T04:13:52Z `issue`: Scene set_volume reported unconfirmed when volume is unreported or rounded; review allowlist lacks volume [backend/app/core/actions.py:90]
- 2026-12-22T04:24:49Z `fix`: Volume confirmed within 2 points, skipped when unreported, added to review allowlist; test_scene_set_volume_allows_two_points_and_unknown_readings passes [backend/app/core/actions.py:100]
