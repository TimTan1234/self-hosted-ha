# #0060 Dragging the target-charge slider sends only the first step and cancels: pending disables the slider during the drag

- 2026-12-24T14:37:16Z `issue`: Dragging the target-charge slider sends only the first step and cancels: pending disables the slider during the drag [frontend/src/components/details/VehicleDetailPanel.vue:20]
- 2026-12-24T17:48:44Z `fix`: Target slider only previews while dragging and sends one command on release (commitOnly in useSliderDrag). Browser check: drag 80 to 95 sends exactly one set_target_soc 95; garage3d.spec.ts slow-drag test passes [frontend/src/components/details/VehicleDetailPanel.vue]
