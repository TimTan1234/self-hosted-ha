# #0022 Group override dropped when its alias is removed; re-adding same entity under new alias does not restore main

- 2026-12-08T07:22:14Z `issue`: Group override dropped when its alias is removed; re-adding same entity under new alias does not restore main [backend/app/core/discovery.py:remove (delete_group_main when entity unmapped)]
- 2026-12-08T07:27:37Z `fix`: By design: removing last alias of overridden main deletes the override; re-added entity is ranked again (test_readded_same_entity_under_new_alias_is_ranked_again passes)
