# #0027 Vacancy scene cannot be renamed or disabled in editor while its presence sensor is offline

- 2026-12-22T04:13:53Z `issue`: Vacancy scene cannot be renamed or disabled in editor while its presence sensor is offline [backend/app/core/scenes.py:472]
- 2026-12-22T04:24:51Z `fix`: update skips only the live sensor check when auto is disabled or auto and actions are unchanged; test_offline_sensor_blocks_new_vacancy_targets_but_not_safe_edits passes [backend/app/core/scenes.py:475]
