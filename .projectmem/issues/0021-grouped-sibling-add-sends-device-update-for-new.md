# #0021 Grouped sibling add sends device_update for new alias before device_added (spec: none)

- 2026-12-08T07:22:14Z `issue`: Grouped sibling add sends device_update for new alias before device_added (spec: none) [backend/app/core/discovery.py:add (store.add_alias before device_added)]
- 2026-12-08T07:46:38Z `fix`: StateStore._emit skips aliases not yet in _devices; discovery.load registers DB aliases via add_alias. test_add_grouped_sibling_announces_final_parent passes; full suite 1128 passed, 15 skipped. [backend/app/core/state_store.py]
