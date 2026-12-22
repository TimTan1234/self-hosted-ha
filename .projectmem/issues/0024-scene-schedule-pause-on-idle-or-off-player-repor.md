# #0024 Scene/schedule pause on idle or off player reported unconfirmed: expected_state only accepts paused

- 2026-12-22T04:13:51Z `issue`: Scene/schedule pause on idle or off player reported unconfirmed: expected_state only accepts paused [backend/app/core/actions.py:88]
- 2026-12-22T04:24:48Z `fix`: matches_expected accepts any known non-playing state for pause; test_scene_pause_is_confirmed_once_the_player_stops passes [backend/app/core/actions.py:100]
