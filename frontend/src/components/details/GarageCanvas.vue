<script setup lang="ts">
import { watch } from 'vue';
import { useSpatialCanvas } from '@/composables/useSpatialCanvas';
import type { garageScene } from '@/utils/garage';
import { useUiStore } from '@/stores/ui';

const props = defineProps<{ scene: ReturnType<typeof garageScene>; wall?: boolean }>();
const emit = defineEmits<{ fallback: [persist: boolean] }>();
const ui = useUiStore();
const { canvas, current } = useSpatialCanvas(async (el, signal) => {
  const { garage, load } = await import('@/spatial/garage');
  const data = await load(signal);
  signal.throwIfAborted();
  return garage(el, !!props.wall, data, props.scene, !ui.displayDark);
}, persist => emit('fallback', persist));
watch([() => props.scene, () => ui.displayDark, () => ui.isNight], ([scene, dark, night], [previous, wasDark, wasNight]) => {
  if (night === wasNight && dark === wasDark && scene.tone === previous.tone && scene.level === previous.level &&
      scene.target === previous.target && scene.wired === previous.wired && scene.dim === previous.dim) return;
  current()?.update(scene, !dark);
}, { flush: 'post' });
</script>

<template>
  <canvas class="garage-canvas" ref="canvas" aria-hidden="true" :class="{ dim: scene.dim }" />
</template>

<style scoped>
canvas { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; opacity: 0; }
canvas[data-frames] { opacity: 1; }
canvas[data-frames].dim { opacity: .38; filter: grayscale(1); }
@media (prefers-reduced-motion: no-preference) {
  canvas { transition: opacity 300ms, filter 280ms; }
}
</style>
