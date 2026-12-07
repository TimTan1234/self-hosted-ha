# #0018 Discovery: add without name stores no name, suggested registry name ignored

- 2026-12-07T04:14:21Z `issue`: Discovery: add without name stores no name, suggested registry name ignored [backend/app/core/discovery.py:339]
- 2026-12-07T04:16:27Z `fix`: Fixed: add without name stores the suggested name; explicit null stores no name (HA friendly name). Verified by test_add_without_name_uses_suggested_name and test_add_with_explicit_null_name_shows_ha_friendly_name, test_discovery.py 65 passed. [backend/app/core/discovery.py:339]
