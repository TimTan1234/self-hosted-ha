# #0013 Live WS: binary frames sent between start and ready are forwarded upstream after ready; README says dropped (xfail test_mic_frames_sent_during_setup_are_dropped)

- 2026-12-03T12:26:07Z `issue`: Live WS: binary frames sent between start and ready are forwarded upstream after ready; README says dropped (xfail test_mic_frames_sent_during_setup_are_dropped) [backend/app/assistant/live.py:170-198, 300-313]
- 2026-12-03T12:45:42Z `fix`: Mic frames sent between start and ready are dropped: test_mic_frames_sent_during_setup_are_dropped passes (full suite 900 passed) [backend/app/assistant/live.py:170-198, 300-313]
