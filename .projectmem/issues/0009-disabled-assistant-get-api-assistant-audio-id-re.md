# #0009 Disabled assistant: GET /api/assistant/audio/{id} returns 404 not 503 assistant_disabled

- 2026-12-03T09:05:51Z `issue`: Disabled assistant: GET /api/assistant/audio/{id} returns 404 not 503 assistant_disabled [backend/app/api/assistant_routes.py:get_audio]
- 2026-12-03T11:32:17Z `fix`: get_audio returns 503 assistant_disabled when disabled; test_disabled_audio_fetch_is_503 passes without xfail [backend/app/api/assistant_routes.py:get_audio]
