# #0010 Suggestions refresh: raw[:5] cap applied before validation, invalid entries use up slots (3 kept, 5 expected)

- 2026-12-03T09:05:51Z `issue`: Suggestions refresh: raw[:5] cap applied before validation, invalid entries use up slots (3 kept, 5 expected) [backend/app/assistant/service.py:refresh_suggestions]
- 2026-12-03T11:32:17Z `fix`: Suggestions cap applied after validation; test_invalid_entries_do_not_use_up_the_five_slots passes without xfail [backend/app/assistant/service.py:refresh_suggestions]
