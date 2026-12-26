# #0082 MO-1 worktree: on entering a room the device dots stay hidden behind the flying model until about 860 ms, then pop in all at once

- 2026-12-25T10:13:10Z `issue`: MO-1 worktree: on entering a room the device dots stay hidden behind the flying model until about 860 ms, then pop in all at once [frontend/src/components/RoomStage.vue:show()]
- 2026-12-25T13:28:43Z `fix`: Dots fade in for 180 ms while the model settles, header and buttons 110 ms after the page change; checked frame by frame, nothing pops in [frontend/src/components/RoomStage.vue]
