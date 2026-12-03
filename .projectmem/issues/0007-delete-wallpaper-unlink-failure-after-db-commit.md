# #0007 delete_wallpaper unlink failure after DB commit: DELETE 500, no WS kiosk broadcast, layout and wallpaper ids cache stale until restart

- 2026-12-03T07:46:38Z `issue`: delete_wallpaper unlink failure after DB commit: DELETE 500, no WS kiosk broadcast, layout and wallpaper ids cache stale until restart [backend/app/core/kiosk.py (delete_wallpaper)]
- 2026-12-03T07:50:35Z `fix`: Default readings no longer depend on live availability; test_default_readings_do_not_depend_on_live_availability passes without xfail [backend/app/core/kiosk.py:_default]
