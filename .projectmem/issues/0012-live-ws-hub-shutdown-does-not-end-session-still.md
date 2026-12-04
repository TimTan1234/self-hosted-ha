# #0012 Live WS: hub shutdown does not end session still waiting for start (xfail test_hub_shutdown_ends_a_session_waiting_for_start)

- 2026-12-03T12:26:07Z `issue`: Live WS: hub shutdown does not end session still waiting for start (xfail test_hub_shutdown_ends_a_session_waiting_for_start) [backend/app/assistant/live.py:51-57, 216-238]
- 2026-12-03T12:45:42Z `fix`: Hub shutdown ends sessions awaiting start: test_hub_shutdown_ends_a_session_waiting_for_start passes (full suite 900 passed) [backend/app/assistant/live.py:51-57, 216-238]
