# #0006 BodyLimitMiddleware: chunked JSON POST over 1 MB returns 400 'error parsing the body', not 413 (FastAPI swallows _TooLarge)

- 2026-12-03T07:46:38Z `issue`: BodyLimitMiddleware: chunked JSON POST over 1 MB returns 400 'error parsing the body', not 413 (FastAPI swallows _TooLarge) [backend/app/api/limits.py]
- 2026-12-03T07:50:35Z `fix`: limits.py: chunked JSON over 1 MB now answers 413; test_json_post_over_1mb_chunked_is_413 passes without xfail [backend/app/api/limits.py]
