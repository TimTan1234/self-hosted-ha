# #0026 Scene play reported unconfirmed when player buffers longer than 1.5 s

- 2026-12-22T04:13:52Z `issue`: Scene play reported unconfirmed when player buffers longer than 1.5 s [backend/app/core/actions.py:89]
- 2026-12-22T04:24:50Z `fix`: play accepts buffering as confirmation; test_scene_play_is_confirmed_by_buffering_not_by_idle passes [backend/app/core/actions.py:100]
