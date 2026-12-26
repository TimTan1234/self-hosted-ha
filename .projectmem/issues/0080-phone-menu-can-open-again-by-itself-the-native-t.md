# #0080 Phone 更多 menu can open again by itself: the native toggle event of <details> arrives after a quick close, sees open=true with menuOpen=false and sets menuOpen back to true (1 of 6 browser runs under load)

- 2026-12-25T09:00:44Z `issue`: Phone 更多 menu can open again by itself: the native toggle event of <details> arrives after a quick close, sees open=true with menuOpen=false and sets menuOpen back to true (1 of 6 browser runs under load) [frontend/src/components/AppShell.vue:95]
- 2026-12-25T13:28:40Z `fix`: Removed the native toggle handler of the 更多 menu; unit test "keeps More closed when a late toggle follows Escape" passes [frontend/src/components/AppShell.vue]
