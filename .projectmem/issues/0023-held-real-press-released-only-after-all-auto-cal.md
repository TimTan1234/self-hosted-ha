# #0023 Held real press released only after all auto calls finish: overlapping call C delays release past call A's completion (test_overlapping_auto_calls_do_not_delay_a_held_press_past_the_first_call)

- 2026-12-08T09:51:04Z `issue`: Held real press released only after all auto calls finish: overlapping call C delays release past call A's completion (test_overlapping_auto_calls_do_not_delay_a_held_press_past_the_first_call) [backend/app/core/origins.py:finish (_auto_pending check)]
- 2026-12-08T09:51:53Z `fix`: Not a bug: held press behind two overlapping auto calls waits for both; the call that starts after the press must not hold it. Test rewritten to that order (test_call_started_after_a_held_press_does_not_delay_its_release passes)
