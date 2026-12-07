# #0017 Discovery: two candidates with same slug in one room get the same suggested alias (not unique)

- 2026-12-07T04:14:21Z `issue`: Discovery: two candidates with same slug in one room get the same suggested alias (not unique) [backend/app/core/discovery.py:255]
- 2026-12-07T04:16:27Z `fix`: Fixed: suggested aliases unique across candidates (second gets _2). Verified by test_candidate_suggested_aliases_are_unique, test_discovery.py 65 passed. [backend/app/core/discovery.py:255]
