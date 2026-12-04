# #0014 Live quota: LIVE_MAX_SESSION_S below 5 always gives quota because MIN_GRANT_S applies to the session cap (xfail test_session_cap_below_five_seconds_still_starts)

- 2026-12-03T12:26:08Z `issue`: Live quota: LIVE_MAX_SESSION_S below 5 always gives quota because MIN_GRANT_S applies to the session cap (xfail test_session_cap_below_five_seconds_still_starts) [backend/app/assistant/store.py:147-148]
- 2026-12-03T12:45:42Z `fix`: LIVE_MAX_SESSION_S below 5 no longer forces quota: test_session_cap_below_five_seconds_still_starts passes (full suite 900 passed) [backend/app/assistant/store.py:reserve_live_seconds]
