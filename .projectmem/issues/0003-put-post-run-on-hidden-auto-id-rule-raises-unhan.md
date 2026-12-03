# #0003 PUT/POST/run on hidden auto:<id> rule raises unhandled KeyError instead of 404

- 2026-12-03T07:15:48Z `issue`: PUT/POST/run on hidden auto:<id> rule raises unhandled KeyError instead of 404 [backend/app/api/routes.py:418 (enable), :426 (disable), :434 (run); backend/app/automations/engine.py:478-480, :498-500]
- 2026-12-03T07:19:20Z `fix`: Hidden auto:<id> rules return 404 on enable/disable/run routes; test_hidden_auto_rule_* pass (563 passed) [backend/app/api/routes.py]
