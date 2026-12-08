# #0020 GET /api/devices/{alias}/entities: non-string registry name raises TypeError in sort (500), should skip malformed row

- 2026-12-08T07:14:03Z `issue`: GET /api/devices/{alias}/entities: non-string registry name raises TypeError in sort (500), should skip malformed row [backend/app/api/routes.py:352]
- 2026-12-08T07:22:14Z `fix`: non-string registry name coerced to str; test_non_string_registry_name_is_coerced_not_500 passes
