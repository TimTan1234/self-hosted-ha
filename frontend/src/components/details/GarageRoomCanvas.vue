<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { mdiRestore } from '@mdi/js';
import type { Device } from '@/api/types';
import { useSpatialCanvas } from '@/composables/useSpatialCanvas';
import { useRoomLighting } from '@/composables/useRoomLighting';
import { useUiStore } from '@/stores/ui';
import { calm } from '@/utils/flight';
import { daylight, lighting, type Layout } from '@/utils/room3d';
import MdiIcon from '../MdiIcon.vue';

const props = defineProps<{
  source: { layout: Layout; url: string };
  devices: Device[];
  wall?: boolean;
  interactive?: boolean;
  dim?: boolean;
}>();
const emit = defineEmits<{ fallback: [persist: boolean] }>();
const ui = useUiStore();
const { header, lights } = useRoomLighting(props);
const rotated = ref(false);
let free = new DOMRect(0, 0, 1, 1);
let observer: ResizeObserver | undefined;
let observed: Element[] = [];
let disposed = false;

function measure() {
  const el = host.value;
  if (!el) return;
  const hostRect = el.getBoundingClientRect();
  const w = el.clientWidth;
  const h = el.clientHeight;
  if (!w || !h) return;
  const garageEl = el.closest('.garage');
  const heroRect = garageEl?.querySelector('.hero')?.getBoundingClientRect();
  const toolsRect = garageEl?.querySelector('.tools')?.getBoundingClientRect();
  const controlsRect = garageEl?.querySelector('.controls')?.getBoundingClientRect();
  const heroBottom = heroRect ? heroRect.bottom - hostRect.top : 140;
  const resetTop = Math.round((toolsRect ? toolsRect.bottom - hostRect.top : heroBottom) + 12);
  el.parentElement?.style.setProperty('--reset-top', `${resetTop}px`);
  const controlsTop = controlsRect ? controlsRect.top - hostRect.top : h - 160;
  let left: number;
  let top: number;
  let right: number;
  let bottom: number;
  if (props.wall) {
    left = Math.min(w * 0.28, 370);
    top = Math.max(116, resetTop);
    right = w - 44;
    bottom = controlsTop - 16;
  } else if (w < 960 && w < h) {
    left = 10;
    top = heroBottom + 6;
    right = w - 10;
    bottom = controlsTop - 12;
  } else if (w < 960) {
    left = Math.min(w * 0.28, 220);
    top = 8;
    right = w - 120;
    bottom = controlsTop - 10;
  } else {
    left = Math.max(136, Math.min(w * 0.25, 340));
    const toolsLeft = toolsRect ? toolsRect.left - hostRect.left : w - 280;
    if (toolsLeft - 16 - left >= 480) {
      top = 28;
      right = toolsLeft - 16;
    } else {
      top = Math.max(32, resetTop + 4);
      right = w - 28;
    }
    bottom = controlsTop - 16;
  }
  const width = Math.max(120, right - left);
  const height = Math.max(140, bottom - top);
  const changed = left !== free.x || top !== free.y || width !== free.width || height !== free.height;
  free = new DOMRect(left, top, width, height);
  const stage = current();
  if (!stage) return;
  if (changed) stage.reframe();
  else stage.position();
}

function syncRotated() {
  const a = current()?.angles();
  rotated.value = !!a && (Math.abs(a.turn) > 1.5 || Math.abs(a.tilt) > 1.5);
}

function resetCamera() {
  current()?.resetView();
  rotated.value = false;
}

const { host, current } = useSpatialCanvas(async (el, signal) => {
  // Let the numeric HUD paint before initializing the WebGL context.
  const page = new Promise(painted => requestAnimationFrame(() => setTimeout(painted)));
  const [{ loadRoom, room }] = await Promise.all([import('@/spatial/room'), page]);
  signal.throwIfAborted();
  const data = await loadRoom(props.source.url, signal);
  signal.throwIfAborted();
  measure();
  const stage = room(el, !!props.wall, () => free);
  const initial = lighting(data.S, props.source.layout, props.devices, daylight(new Date()), ui.displayDark);
  stage.set(data, props.source.layout, initial);
  return { ...stage, header: data.S, start: stage.prepare };
}, persist => emit('fallback', persist), stage => {
  header.value = stage.header;
  stage.bind(() => free);
  measure();
  if (lights.value) stage.update(lights.value, true);
  stage.redraw();
  syncRotated();
  if (!calm()) host.value?.firstElementChild?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-out' });
}, props.interactive ? (props.wall ? 'garage-room-wall' : 'garage-room-page') : undefined);

function attachObservers() {
  if (!observer) return;
  for (const el of observed) observer.unobserve(el);
  observed = [];
  const el = host.value;
  if (!el) return;
  const garageEl = el.closest('.garage');
  for (const target of [el, garageEl?.querySelector('.hero'), garageEl?.querySelector('.tools'), garageEl?.querySelector('.controls')]) {
    if (target) {
      observer.observe(target);
      observed.push(target);
    }
  }
}

onMounted(() => {
  observer = new ResizeObserver(measure);
  attachObservers();
  window.addEventListener('resize', measure);
  measure();
});

onBeforeUnmount(() => {
  disposed = true;
  observer?.disconnect();
  window.removeEventListener('resize', measure);
  clearTimeout(syncTimer);
});

watch(lights, next => {
  if (next) current()?.update(next, false);
}, { flush: 'post' });

watch(() => props.source.url, async url => {
  const stage = current();
  if (!stage) return;
  try {
    const { loadRoom } = await import('@/spatial/room');
    const data = await loadRoom(url, new AbortController().signal);
    if (disposed || current() !== stage || props.source.url !== url) return;
    header.value = data.S;
    stage.header = data.S;
    const nextLight = lighting(data.S, props.source.layout, props.devices, daylight(new Date()), ui.displayDark);
    stage.set(data, props.source.layout, nextLight);
    measure();
    syncRotated();
  } catch {
    if (!disposed) emit('fallback', false);
  }
});

let lastTap = 0;
let syncTimer: number | undefined;
let drag: {
  id: number;
  x: number;
  y: number;
  startTurn: number;
  startTilt: number;
  turned?: boolean;
  lastTurn: number;
  lastTilt: number;
  lastTime: number;
  velTurn: number;
  velTilt: number;
  pointerType: string;
} | undefined;

function begin(e: PointerEvent) {
  if (!props.interactive || e.button !== 0 || !e.isPrimary) return;
  const a = current()?.angles() ?? { turn: 0, tilt: 0 };
  drag = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    startTurn: a.turn,
    startTilt: a.tilt,
    lastTurn: a.turn,
    lastTilt: a.tilt,
    lastTime: e.timeStamp || performance.now(),
    velTurn: 0,
    velTilt: 0,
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
  if (!drag.turned && Math.hypot(dx, dy) < threshold) return;
  drag.turned = true;
  const turnScale = 150 / Math.min(innerWidth, 640);
  const tiltScale = 110 / Math.min(innerHeight, 640);
  const nextTurn = drag.startTurn - dx * turnScale;
  const nextTilt = drag.startTilt + dy * tiltScale;
  const now = e.timeStamp || performance.now();
  const dt = now - drag.lastTime;
  if (dt > 0 && dt < 200) {
    const instTurn = Math.max(-0.45, Math.min(0.45, (nextTurn - drag.lastTurn) / dt));
    const instTilt = Math.max(-0.35, Math.min(0.35, (nextTilt - drag.lastTilt) / dt));
    drag.velTurn = drag.velTurn * 0.45 + instTurn * 0.55;
    drag.velTilt = drag.velTilt * 0.45 + instTilt * 0.55;
  }
  drag.lastTurn = nextTurn;
  drag.lastTilt = nextTilt;
  drag.lastTime = now;
  current()?.orbit(nextTurn, nextTilt);
  syncRotated();
}

function finish(e?: Event) {
  const active = drag;
  drag = undefined;
  if (!active) return;
  if (active.turned) {
    const now = e?.timeStamp || performance.now();
    const stale = now - active.lastTime > 80;
    current()?.releaseOrbit(stale ? 0 : active.velTurn, stale ? 0 : active.velTilt);
    clearTimeout(syncTimer);
    syncTimer = window.setTimeout(syncRotated, 30);
    return;
  }
  if (e?.type === 'pointerup') {
    const now = e.timeStamp || performance.now();
    if (now - lastTap < 320) {
      lastTap = 0;
      resetCamera();
    } else {
      lastTap = now;
    }
  }
}
</script>

<template>
  <div class="garage-room-layer" :class="{ wall }">
    <div class="garage-canvas garage-room-canvas" ref="host" aria-hidden="true"
      :class="{ dim, interactive }"
      @pointerdown="begin" @pointermove="move" @pointerup="finish" @pointercancel="finish" @lostpointercapture="finish" />
    <Transition name="reset-pill">
      <button v-if="interactive && rotated" type="button" class="reset-view glass-float"
        @pointerdown.stop @pointerup.stop @click.stop="resetCamera">
        <MdiIcon :path="mdiRestore" :size="18" />复位视角
      </button>
    </Transition>
  </div>
</template>

<style scoped>
.garage-room-layer { position: fixed; inset: 0; pointer-events: none; }
:global(.device-drawer .detail) .garage-room-layer { position: absolute; }
.garage-canvas { position: absolute; inset: 0; z-index: 0; pointer-events: none; }
:global(.device-drawer .detail) .garage-canvas { z-index: -1; }
.interactive { pointer-events: auto; touch-action: none; cursor: grab; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
.interactive:active { cursor: grabbing; }
.garage-canvas :deep(canvas) { display: block; width: 100%; height: 100%; opacity: 0; }
.garage-canvas :deep(canvas[data-frames]) { opacity: 1; }
.dim { opacity: .38; filter: grayscale(1); }
.reset-view {
  position: absolute; top: var(--reset-top, 176px); right: 16px; z-index: 2; pointer-events: auto;
  display: inline-flex; align-items: center; gap: 6px; min-height: 44px; padding-inline: 14px;
  border-radius: var(--radius-pill); font-size: var(--text-sm); font-weight: 500;
  color: var(--color-ink);
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-liquid), var(--glass-liquid)) padding-box,
    var(--liquid-rim) border-box;
}
@media (min-width: 960px) {
  .reset-view { right: 24px; }
}
.wall .reset-view { top: auto; bottom: 144px; right: 44px; min-height: 52px; padding-inline: 20px; }
@media (prefers-reduced-transparency: reduce) {
  .reset-view {
    background: var(--color-surface-elevated);
    border-color: var(--color-border-control);
  }
}
.reset-pill-enter-active { transition: opacity 200ms var(--ease-out), scale 240ms var(--ease-spring-snappy); }
.reset-pill-leave-active { transition: opacity 150ms var(--ease-in), scale 150ms var(--ease-in); }
.reset-pill-enter-from, .reset-pill-leave-to { opacity: 0; scale: .9; }
@media (prefers-reduced-motion: no-preference) {
  .garage-canvas { transition: opacity 300ms var(--ease-out), filter 280ms var(--ease-out); }
}
@media (prefers-reduced-motion: reduce) {
  .reset-pill-enter-active, .reset-pill-leave-active { transition: opacity 120ms ease-out; }
  .reset-pill-enter-from, .reset-pill-leave-to { scale: none; }
}
</style>
