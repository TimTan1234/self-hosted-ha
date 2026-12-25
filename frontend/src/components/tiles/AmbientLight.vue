<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Device, LightDevice } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { rgbStr } from '@/utils/colorTemp';
import { lampColor } from './tileState';

const props = defineProps<{ devices: Device[] }>();
const store = useDevicesStore();
const lights = computed(() => props.devices.filter((d): d is LightDevice =>
  'brightness' in d && d.on && !d.pending && !store.isDeviceOffline(d.alias))
  .sort((a, b) => (b.brightness ?? 100) - (a.brightness ?? 100)).slice(0, 2)
  .map(d => rgbStr(lampColor(d), (d.brightness ?? 100) / 100)));
const lastColors = ref<[string, string]>(['transparent', 'transparent']);
watch(lights, val => {
  if (val.length) lastColors.value = [val[0]!, val[1] ?? 'transparent'];
}, { immediate: true });
</script>

<template>
  <Transition name="ambient">
    <div v-if="lights.length" aria-hidden="true" class="ambient"
      :style="{ '--amb1': lastColors[0], '--amb2': lastColors[1] }" />
  </Transition>
</template>

<style scoped>
.ambient {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: -1;
  transition: --amb1 420ms var(--ease-out), --amb2 420ms var(--ease-out);
}
.ambient-enter-active { transition: opacity 420ms var(--ease-out); }
.ambient-leave-active { transition: opacity 320ms var(--ease-out); }
.ambient-enter-from, .ambient-leave-to { opacity: 0; }
@media (prefers-reduced-motion: reduce) {
  .ambient { transition-duration: 120ms; }
  .ambient-enter-active, .ambient-leave-active { transition-duration: 120ms; }
}
.ambient::before, .ambient::after {
  content: "";
  position: absolute;
  inset: 0;
}
.ambient::after {
  background: url('../../assets/noise.png?inline');
  opacity: .02;
}
.ambient::before {
  opacity: var(--ambient-opacity);
  background:
    radial-gradient(90% 62% at 26% 0, color-mix(in oklab, var(--amb1) 17%, transparent), transparent 74%),
    radial-gradient(70% 60% at 96% 30%, color-mix(in oklab, var(--amb2) 11%, transparent), transparent 72%);
}
@media (min-width: 900px) {
  html:not([data-kiosk="true"]) .ambient {
    -webkit-mask-image: linear-gradient(to left, transparent, black 200px);
    mask-image: linear-gradient(to left, transparent, black 200px);
  }
}
</style>
