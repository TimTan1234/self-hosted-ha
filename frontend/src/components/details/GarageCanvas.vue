<script setup lang="ts">
import { watch } from 'vue';
import { useSpatialCanvas } from '@/composables/useSpatialCanvas';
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

let lastTap = 0;
let drag: { id: number; x: number; y: number; startTurn: number; turned?: boolean; lastTurn: number; lastTime: number; vel: number; pointerType: string } | undefined;
function begin(e: PointerEvent) {
  if (!props.interactive || e.button !== 0 || !e.isPrimary) return;
  const startTurn = current()?.getTurn() ?? 0;
  drag = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    startTurn,
    lastTurn: startTurn,
    lastTime: e.timeStamp || performance.now(),
    vel: 0,
    pointerType: e.pointerType || 'mouse',
  };
  try {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  } catch {
    // Ignore unsupported capture targets
  }
}
function move(e: PointerEvent) {
  if (!drag || drag.id !== e.pointerId) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  const threshold = drag.pointerType === 'touch' ? 10 : 6;
  if (!drag.turned) {
    if (Math.hypot(dx, dy) < threshold) return;
    if (Math.abs(dx) <= Math.abs(dy) * 0.7) { drag = undefined; return; }
    drag.turned = true;
  }
  const turn = drag.startTurn - dx * (220 / Math.min(innerWidth, 640));
  const now = e.timeStamp || performance.now();
  const dt = now - drag.lastTime;
  if (dt > 0 && dt < 200) {
    const inst = Math.max(-0.55, Math.min(0.55, (turn - drag.lastTurn) / dt));
    drag.vel = drag.vel * 0.45 + inst * 0.55;
  }
  drag.lastTurn = turn;
  drag.lastTime = now;
  current()?.rotate(turn);
}
function finish(e?: Event) {
  const active = drag;
  drag = undefined;
  if (!active) return;
  if (active.turned) {
    const now = e?.timeStamp || performance.now();
    const vel = now - active.lastTime > 80 ? 0 : active.vel;
    current()?.rotate(undefined, vel);
    return;
  }
  if (e?.type === 'pointerup') {
    const now = e.timeStamp || performance.now();
    if (now - lastTap < 320) {
      lastTap = 0;
      current()?.resetView();
    } else {
      lastTap = now;
    }
  }
}
</script>

<template>
  <canvas class="garage-canvas" ref="canvas" aria-hidden="true" :class="{ dim: scene.dim, interactive }"
    @pointerdown="begin" @pointermove="move" @pointerup="finish" @pointercancel="finish" @lostpointercapture="finish" />
</template>

<style scoped>
canvas { position: fixed; inset: 0; width: 100%; height: 100%; pointer-events: none; opacity: 0; }
canvas.interactive { pointer-events: auto; touch-action: none; cursor: grab; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
canvas.interactive:active { cursor: grabbing; }
canvas[data-frames] { opacity: 1; }
canvas[data-frames].dim { opacity: .38; filter: grayscale(1); }
@media (prefers-reduced-motion: no-preference) {
  canvas { transition: opacity 300ms var(--ease-out), filter 280ms var(--ease-out); }
}
</style>
