# #0035 One slider tap sends the command twice: window pointerup ends the drag and clears lastSentKey before valueCommit

- 2026-12-22T08:57:15Z `issue`: One slider tap sends the command twice: window pointerup ends the drag and clears lastSentKey before valueCommit [frontend/src/components/controls/TickSlider.vue]
- 2026-12-22T09:12:06Z `fix`: finishDrag keeps lastSentKey so the later valueCommit does not resend; e2e "one tap on a slider end sends one command" passes [frontend/src/components/controls/TickSlider.vue:128]
