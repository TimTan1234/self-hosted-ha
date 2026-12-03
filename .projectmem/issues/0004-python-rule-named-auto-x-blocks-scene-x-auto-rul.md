# #0004 Python rule named auto:x blocks scene x auto rule registration (replace_rule ignores load_error)

- 2026-12-03T07:15:48Z `issue`: Python rule named auto:x blocks scene x auto rule registration (replace_rule ignores load_error) [backend/app/automations/engine.py:252-256 (replace_rule); backend/app/core/scenes.py:194]
- 2026-12-03T07:19:20Z `fix`: replace_rule evicts load_error'd Python rule named auto:x so scene x auto registers; test_python_rule_named_auto_is_rejected_and_scene_x_still_runs passes [backend/app/automations/engine.py]
