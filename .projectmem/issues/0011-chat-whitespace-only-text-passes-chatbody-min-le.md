# #0011 Chat whitespace-only text passes ChatBody min_length=1, reaches Gemini instead of 422

- 2026-12-03T09:05:51Z `issue`: Chat whitespace-only text passes ChatBody min_length=1, reaches Gemini instead of 422 [backend/app/api/assistant_routes.py:ChatBody]
- 2026-12-03T11:32:18Z `fix`: Whitespace-only chat text rejected with 422 before Gemini; test passes without xfail [backend/app/api/assistant_routes.py:ChatBody]
