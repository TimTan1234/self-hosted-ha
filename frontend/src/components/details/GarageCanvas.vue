<script setup lang="ts">
import { watch } from 'vue';
import { useSpatialCanvas } from '@/composables/useSpatialCanvas';
import type { garageScene } from '@/utils/garage';
import { useUiStore } from '@/stores/ui';
import { calm } from '@/utils/flight';
import { loadCar } from '@/utils/warm';

const props = defineProps<{ scene: ReturnType<typeof garageScene>; wall?: boolean; interactive?: boolean }>();
const emit = defineEmits<{ fallback: [persist: boolean] }>();
const ui = useUiStore();
const { host, current } = useSpatialCanvas(async (el, signal) => {
  // The page with its numbers comes first. The graphics context blocks the main thread for a moment.
  const page = new Promise(painted => requestAnimationFrame(() => setTimeout(painted)));
  const [{ garage }, data] = await Promise.all([import('@/spatial/garage'), loadCar(), page]);
  signal.throwIfAborted();
  return garage(el, !!props.wall, data, props.scene, !ui.displayDark);
}, persist => emit('fallback', persist), stage => {
  stage.update(props.scene, !ui.displayDark, true);
  if (props.interactive) {
    stage.arrive(calm());
    stage.refit();
  }
  if (!calm()) host.value!.firstElementChild!.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
}, props.interactive ? props.wall ? 'wall' : 'page' : undefined);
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
  <div class="garage-canvas" ref="host" aria-hidden="true" :class="{ dim: scene.dim, interactive }"
    @pointerdown="begin" @pointermove="move" @pointerup="finish" @pointercancel="finish" @lostpointercapture="finish" />
</template>

<style scoped>
.garage-canvas { position: fixed; inset: 0; pointer-events: none; }
.interactive { pointer-events: auto; touch-action: none; cursor: grab; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
.interactive:active { cursor: grabbing; }
.garage-canvas :deep(canvas) { display: block; width: 100%; height: 100%; opacity: 0; }
.garage-canvas :deep(canvas[data-frames]) { opacity: 1; }
.dim { opacity: .38; filter: grayscale(1); }
@media (prefers-reduced-motion: no-preference) {
  .garage-canvas { transition: opacity 300ms var(--ease-out), filter 280ms var(--ease-out); }
}
</style>
