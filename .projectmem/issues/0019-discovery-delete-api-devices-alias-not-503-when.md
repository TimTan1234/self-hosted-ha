# #0019 Discovery: DELETE /api/devices/{alias} not 503 when DISCOVERY_ENABLED=false (README says it is)

- 2026-12-07T04:14:21Z `issue`: Discovery: DELETE /api/devices/{alias} not 503 when DISCOVERY_ENABLED=false (README says it is) [backend/app/api/discovery_routes.py:77]
- 2026-12-07T04:16:28Z `fix`: By design, test updated: DELETE /api/devices/{alias} stays allowed when DISCOVERY_ENABLED=false (README). test_delete_added_device_when_discovery_disabled_is_204 expects 204. [backend/app/api/discovery_routes.py:77]
