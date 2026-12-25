<script setup lang="ts">
import { ref, watch } from 'vue';
import type { VehicleDevice } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import ValueSlider from '../controls/ValueSlider.vue';

const props = defineProps<{ device: VehicleDevice; disabled: boolean }>();
const devices = useDevicesStore();
const remembered = ref(80);
watch(() => props.device.target_soc, value => {
  if (value != null) remembered.value = value;
}, { immediate: true });
function setTarget(target_soc: number | null) {
  void devices.dispatchAction(props.device.alias, 'set_target_soc', { target_soc });
}
</script>

<template>
  <div class="target-row">
    <ValueSlider :model-value="device.target_soc ?? remembered" label="目标电量上限" unit="%" orientation="horizontal"
      :min="50" :max="100" commit-only :disabled="devices.isDeviceOffline(device.alias)"
      @drag-start="devices.beginDrag(device.alias)"
      @preview="devices.previewDragState(device.alias, { target_soc: Number($event) })"
      @send="setTarget(Number($event))" @drag-end="devices.endDrag(device.alias)" />
    <button :aria-pressed="device.target_soc === null" :disabled="disabled"
      @click="setTarget(device.target_soc === null ? remembered : null)">不限制</button>
  </div>
</template>

<style scoped>
.target-row { --big-fill: var(--color-ink); --big-ink: var(--color-accent-ink); display: flex; gap: 12px; align-items: center; }
.target-row button { flex: none; }
</style>
