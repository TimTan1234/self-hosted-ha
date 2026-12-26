<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Device, LightDevice } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { rgbStr } from '@/utils/colorTemp';
import { lampColor } from './tileState';

const props = defineProps<{ devices: Device[]; aurora?: boolean }>();
const store = useDevicesStore();
const lights = computed(() => props.devices.filter((d): d is LightDevice =>
  'brightness' in d && d.on && !d.pending && !store.isDeviceOffline(d.alias))
  .sort((a, b) => (b.brightness ?? 100) - (a.brightness ?? 100)).slice(0, 2)
  .map(d => rgbStr(lampColor(d), (d.brightness ?? 100) / 100)));
const lastColors = ref<[string, string]>(['transparent', 'transparent']);
watch(lights, val => {
  if (val.length) lastColors.value = [val[0]!, val[1] ?? 'transparent'];
  else if (props.aurora) lastColors.value = ['transparent', 'transparent'];
}, { immediate: true });
</script>

<template>
  <Transition name="ambient">
    <div v-if="lights.length || aurora" aria-hidden="true" class="ambient" :class="{ aurora, lit: lights.length > 0 }"
      :style="{ '--amb1': lastColors[0], '--amb2': lastColors[1] }" />
  </Transition>
</template>

<style scoped>
.ambient {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: -1;
  overflow: hidden;
  transition: --amb1 420ms var(--ease-out), --amb2 420ms var(--ease-out);
}
.ambient-enter-active { transition: opacity 420ms var(--ease-out); }
.ambient-leave-active { transition: opacity 320ms var(--ease-out); }
.ambient-enter-from, .ambient-leave-to { opacity: 0; }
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
    radial-gradient(92% 64% at 26% 0, color-mix(in oklab, var(--amb1) 21%, transparent), transparent 74%),
    radial-gradient(72% 60% at 96% 30%, color-mix(in oklab, var(--amb2) 13%, transparent), transparent 72%);
}
.ambient.aurora::before {
  inset: -12%;
  background:
    radial-gradient(64% 52% at 18% 6%, color-mix(in oklab, var(--amb1) 28%, transparent), transparent 72%),
    radial-gradient(56% 48% at 88% 22%, color-mix(in oklab, var(--amb2) 20%, transparent), transparent 70%),
    radial-gradient(66% 54% at 14% 12%, var(--aurora-1), transparent 68%),
    radial-gradient(58% 52% at 86% 18%, var(--aurora-2), transparent 68%),
    radial-gradient(70% 56% at 54% 92%, var(--aurora-3), transparent 72%);
}
@media (prefers-reduced-motion: no-preference) {
  :root:not([data-circadian="night"]) .ambient.aurora::before {
    animation: aurora-drift 18s ease-in-out infinite alternate;
    will-change: transform;
  }
}
@keyframes aurora-drift {
  0% { transform: translate3d(-1.5%, -1%, 0) scale(1); }
  50% { transform: translate3d(2%, 1.5%, 0) scale(1.04); }
  100% { transform: translate3d(-0.5%, 2%, 0) scale(1.02); }
}
@media (prefers-reduced-motion: reduce) {
  .ambient { transition-duration: 120ms; }
  .ambient-enter-active, .ambient-leave-active { transition-duration: 120ms; }
  .ambient.aurora::before { animation: none !important; will-change: auto; }
}
@media (min-width: 900px) {
  html:not([data-kiosk="true"]) .ambient:not(.aurora) {
    -webkit-mask-image: linear-gradient(to left, transparent, black 200px);
    mask-image: linear-gradient(to left, transparent, black 200px);
  }
}
</style>
