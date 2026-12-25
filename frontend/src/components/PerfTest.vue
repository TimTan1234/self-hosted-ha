<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';
import { garagePair } from '@/utils/garage';
import { matchLayout } from '@/utils/roomLayouts';
import { browserName, frameStats } from '@/utils/perf';

const route = useRoute();
const ui = useUiStore();
const store = useDevicesStore();
const card = ref<HTMLDialogElement>();
const rows = ref<({ label: string } & NonNullable<ReturnType<typeof frameStats>>)[]>([]);
const browser = browserName(navigator.userAgent);
const screenSize = innerWidth + ' × ' + innerHeight + ' · ' + devicePixelRatio + ' 倍';
const gpu = ref('');
const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));

function renderer(canvas?: HTMLCanvasElement) {
  const gl = (canvas ?? document.createElement('canvas')).getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  const name = info && gl?.getParameter(info.UNMASKED_RENDERER_WEBGL);
  if (!canvas) gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return name || '无法读取显卡';
}

async function ready() {
  if (!ui.spatial) return;
  const start = await frame();
  let changed = start, previous = '';
  while (true) {
    const now = await frame();
    const el = document.querySelector<HTMLCanvasElement>('.room-stage:not(.loading) canvas[data-frames], .garage canvas[data-frames]');
    if (el) {
      if (previous !== el.dataset.frames) {
        previous = el.dataset.frames!;
        changed = now;
      }
      if (now - changed >= 1000 || now - start >= 15000) return el;
    } else if (now - start >= 15000 || document.querySelector('.devices-grid .tile, .room-page .tile')) return;
  }
}

async function measure(label: string, step?: (wave: number) => void) {
  const times = [];
  const start = await frame();
  let elapsed;
  do {
    const now = await frame();
    times.push(now);
    elapsed = now - start;
    step?.(Math.sin(elapsed * Math.PI / 2000));
  } while (elapsed < 10000);
  const result = frameStats(times);
  if (result) rows.value.push({ label, ...result });
}

async function run(canvas: HTMLCanvasElement) {
  const room = ui.kioskRoom ?? route.params.id ?? store.byAlias[String(route.params.alias)]?.room;
  const devices = Object.values(store.byAlias).filter(d => d.room === room);
  if (canvas.closest('.garage')) {
    const charger = garagePair(devices)?.charger;
    if (!charger) return;
    try {
      store.applyDeviceUpdate(charger.alias, { ...charger, status: 'charging' });
      await measure('充电流动');
    } finally {
      store.applyDeviceUpdate(charger.alias, charger);
    }
    return;
  }

  const pointer = (type: string, wave = 0) => canvas.dispatchEvent(new PointerEvent(type, {
    bubbles: true, pointerId: 1, isPrimary: true, clientX: innerWidth * (.5 + wave * .38),
  }));
  canvas.setPointerCapture = () => {};
  try {
    pointer('pointerdown');
    await measure('转动镜头', wave => pointer('pointermove',wave));
  } finally {
    pointer('pointerup');
    Reflect.deleteProperty(canvas,'setPointerCapture');
  }
  const lamp = matchLayout(String(room),devices)?.layout.devices.map(p => store.byAlias[p.alias])
    .find(d => d?.type === 'light' && d.actions.includes('set_brightness'));
  if (!lamp || !('brightness' in lamp)) return;
  try {
    await measure('调节亮度', wave => store.applyDeviceUpdate(lamp.alias, {
      ...lamp, on: true, brightness: Math.round(60 + 40 * wave),
    }));
  } finally {
    store.applyDeviceUpdate(lamp.alias, lamp);
  }
}

onMounted(async () => {
  const canvas = await ready();
  gpu.value = renderer(canvas);
  if (canvas) await run(canvas);
  card.value?.showModal();
});
function finish() {
  const url = new URL(location.href);
  url.searchParams.delete('perf');
  location.replace(url);
}
</script>

<template>
  <div class="shield" />
  <dialog ref="card" class="glass-float" aria-labelledby="perf-title" @cancel.prevent>
    <h2 id="perf-title">流畅度</h2>
    <div v-for="row in rows" :key="row.label" class="result">
      <span>{{ row.label }}</span>
      <strong :style="{color: row.p95 <= 17 ? 'var(--color-ok)' : 'var(--color-warn)'}">{{ row.p95 }} ms</strong>
      <span>最慢 {{ row.worst }} ms</span>
      <span>{{ row.fps }} 帧/秒</span>
    </div>
    <p v-if="!rows.length">没有使用 3D</p>
    <p>{{ gpu }}<br>{{ browser }} · {{ screenSize }}</p>
    <button @click="finish">完成</button>
  </dialog>
</template>

<style scoped>
.shield { position: fixed; inset: 0; z-index: 999; touch-action: none; }
dialog { width: min(540px, 92vw); margin: auto; padding: clamp(16px, 4vw, 30px); border: none;
  border-radius: 26px; color: var(--color-ink); font-variant-numeric: tabular-nums; }
dialog::backdrop { background: var(--color-overlay); }
h2 { margin: 0 0 18px; font-size: 24px; }
.result { display: grid; grid-template-columns: 1fr 1.3fr 1.3fr auto; align-items: center; gap: 8px; margin-block: 12px; }
strong { font: 500 30px/1.2 var(--font-digits); }
p { margin: 20px 0 0; overflow-wrap: anywhere; line-height: 1.55; }
button { display: block; margin: 18px 0 0 auto; min-height: 46px; padding-inline: 24px; border-radius: 24px;
  background: var(--color-ink); color: var(--color-accent-ink); }
@media (max-width: 540px) {
  .result { grid-template-columns: 1fr auto; }
  .result :nth-child(even) { text-align: right; }
}
</style>
