# #0016 Prompt person sanitizer does not strip line breaks (service.py regex lacks \n, \r)

- 2026-12-04T03:49:03Z `issue`: Prompt person sanitizer does not strip line breaks (service.py regex lacks \n, \r) [backend/app/assistant/service.py:236]
- 2026-12-04T04:08:06Z `fix`: Prompt person sanitizer now whitelists letters/digits/space/-_. (line breaks removed); test XPASS strict, xfail removed [backend/app/assistant/service.py:236]
