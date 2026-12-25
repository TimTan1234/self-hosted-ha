<script setup lang="ts">
import { watch } from 'vue';
import { useSpatialCanvas } from '@/composables/useSpatialCanvas';
import { rubberBand } from '@/spatial/motion';
import type { garageScene } from '@/utils/garage';
import { useUiStore } from '@/stores/ui';

const props = defineProps<{ scene: ReturnType<typeof garageScene>; wall?: boolean; interactive?: boolean }>();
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

let drag: { id: number; x: number; y: number; turned?: boolean; lastTurn: number; lastTime: number; vel: number } | undefined;
function begin(e: PointerEvent) {
  if (!props.interactive || e.button !== 0 || !e.isPrimary) return;
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, lastTurn: 0, lastTime: e.timeStamp || performance.now(), vel: 0 };
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  if (!drag.turned) {
    if (Math.hypot(dx, dy) < 6) return;
    if (Math.abs(dx) <= Math.abs(dy)) { drag = undefined; return; }
    drag.turned = true;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  const turn = rubberBand(-dx * 34 / innerWidth, 14);
  const now = e.timeStamp || performance.now();
  const dt = now - drag.lastTime;
  if (dt > 0 && dt < 200) {
    const inst = Math.max(-0.2, Math.min(0.2, (turn - drag.lastTurn) / dt));
    drag.vel = drag.vel * 0.45 + inst * 0.55;
  }
  drag.lastTurn = turn;
  drag.lastTime = now;
  current()?.rotate(turn);
}
function finish(e?: Event) {
  if (drag?.turned) {
    const now = e?.timeStamp || performance.now();
    const vel = now - drag.lastTime > 80 ? 0 : drag.vel;
    current()?.rotate(undefined, vel);
  }
  drag = undefined;
}
</script>

<template>
  <canvas class="garage-canvas" ref="canvas" aria-hidden="true" :class="{ dim: scene.dim, interactive }"
    @pointerdown="begin" @pointermove="move" @pointerup="finish" @pointercancel="finish" @lostpointercapture="finish" />
</template>

<style scoped>
canvas { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; opacity: 0; }
canvas.interactive { pointer-events: auto; touch-action: pan-y; cursor: grab; }
canvas.interactive:active { cursor: grabbing; }
canvas[data-frames] { opacity: 1; }
canvas[data-frames].dim { opacity: .38; filter: grayscale(1); }
@media (prefers-reduced-motion: no-preference) {
  canvas { transition: opacity 300ms var(--ease-out), filter 280ms var(--ease-out); }
}
</style>
