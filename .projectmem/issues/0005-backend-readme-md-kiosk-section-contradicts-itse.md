# #0005 backend/README.md kiosk section contradicts itself on wallpaper Cache-Control (max-age=86400 vs private, no-cache)

- 2026-12-03T07:42:37Z `issue`: backend/README.md kiosk section contradicts itself on wallpaper Cache-Control (max-age=86400 vs private, no-cache) [backend/README.md:146-147 vs backend/README.md:152; app/api/kiosk_routes.py:118]
- 2026-12-03T07:46:37Z `fix`: README wallpaper Cache-Control now single value (private, no-cache), matching kiosk_routes.py; max-age line removed [backend/README.md:146-152]
