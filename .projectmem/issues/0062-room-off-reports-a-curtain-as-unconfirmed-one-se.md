# #0062 Room-off reports a curtain as unconfirmed one second after the command while it is still closing

- 2026-12-24T14:46:51Z `issue`: Room-off reports a curtain as unconfirmed one second after the command while it is still closing [frontend/src/composables/useRoomOff.ts:19]
- 2026-12-24T17:48:44Z `fix`: Room-off counts a curtain that is still moving toward closed as confirmed; unit test added, probe shows the close command and no "unconfirmed" message [frontend/src/composables/useRoomOff.ts]
