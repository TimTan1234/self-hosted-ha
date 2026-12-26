<script setup lang="ts">
import { extendHistory, holdHistory, readingNumber } from '@/utils/insights';
import type uPlot from 'uplot';
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { getDeviceHistory } from '@/api/http';
import { useUiStore } from '@/stores/ui';

const props = withDefaults(
  defineProps<{
    alias: string;
    unit?: string | null;
    precision?: number;
    minValidValue?: number;
    revision?: number;
    spacious?: boolean;
    detail?: boolean;
    disabled?: boolean;
    offline?: boolean;
  }>(),
  {
    unit: null,
  },
);

const emit = defineEmits<{ sample: [point: { value: string; time: string } | null] }>();
const ui = useUiStore();
const hours = defineModel<number>('hours', { default: 24 });
const selected = ref<number | null>(null);
const numberText = (n: number) => readingNumber(n, props.precision, props.unit);
const format = (n: number) => numberText(n) + (props.unit ?? '');
const time = (t: number) => new Date(t * 1000).toLocaleTimeString('zh-CN', {
  hour: '2-digit', minute: '2-digit', hour12: false,
});
const hostEl = ref<HTMLElement | null>(null);
const status = ref<'loading' | 'ready' | 'empty' | 'error'>('loading');
const minValue = ref(0);
const maxValue = ref(0);
let activeAbort: AbortController | null = null;

let plotInstance: uPlot | null = null;
let pointer: number | null = null;
function inspect(event: PointerEvent) {
  if (!props.detail || props.disabled || !plotInstance) return;
  const host = event.currentTarget as HTMLElement;
  if (event.type === 'pointerdown' && pointer == null) {
    pointer = event.pointerId;
    host.setPointerCapture(pointer);
  }
  if (pointer !== event.pointerId) return;
  const left = event.clientX - plotInstance.over.getBoundingClientRect().left;
  const idx = plotInstance.posToIdx(left);
  const point = cachedPoints[idx];
  if (point) {
    plotInstance.setCursor({ left: plotInstance.valToPos(point.t, 'x'), top: plotInstance.valToPos(point.v, 'y') });
    emit('sample', { value: numberText(point.v), time: time(point.t) });
  }
}
function release() {
  if (pointer == null) return;
  pointer = null;
  plotInstance?.setCursor({ left: -10, top: -10 });
  emit('sample', null);
}
watch(() => props.disabled, disabled => {
  if (disabled) release();
  else void renderChart();
});
let resizeObserver: ResizeObserver | null = null;
let resizeFrame: number | null = null;
let loadToken = 0;
let mediaQuery: MediaQueryList | null = null;
let cachedPoints: Array<{ t: number; v: number }> = [];

const chartHeight = (width: number) => props.spacious && width >= 800 ? 340 : props.detail ? 230 : 170;
const sampleTime = (t: number) => new Date(t * 1000).toLocaleString('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

function readCssColor(name: string): string {
  const probe = document.createElement('span');
  probe.style.position = 'absolute';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  probe.style.color = `var(${name})`;
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color.trim();
  probe.remove();
  return resolved;
}

function destroyChart(): void {
  release();
  if (resizeFrame !== null) {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = null;
  }
  if (resizeObserver) {
    resizeObserver.disconnect();
    resizeObserver = null;
  }
  if (plotInstance) {
    plotInstance.destroy();
    plotInstance = null;
  }
}

async function mountUplot(numeric: Array<{ t: number; v: number }>, token: number): Promise<void> {
  const [{ default: UPlot }] = await Promise.all([
    import('uplot'),
    import('uplot/dist/uPlot.min.css'),
  ]);
  if (token !== loadToken || !hostEl.value) return;

  destroyChart();
  status.value = 'ready';
  await nextTick();
  if (token !== loadToken || !hostEl.value) return;

  const xs = numeric.map((p) => p.t);
  const ys = numeric.map((p) => p.v);

  const accent = readCssColor('--color-ink');
  const shade = readCssColor('--color-accent-soft');
  const inkMuted = readCssColor('--color-ink-muted');
  const extrema = [...new Set([ys.indexOf(Math.max(...ys)), ys.indexOf(Math.min(...ys))])];
  function labels(u: uPlot) {
    const ctx = u.ctx;
    const ratio = ctx.canvas.width / u.width;
    ctx.save();
    ctx.scale(ratio, ratio);
    ctx.font = '500 15px ' + getComputedStyle(u.root).getPropertyValue('--font-digits');
    ctx.fillStyle = accent;
    ctx.textAlign = 'center';
    extrema.forEach((idx, i) => {
      const value = ys[idx]!;
      const text = numberText(value) + (props.unit === '°C' || props.unit === '°' ? '°' : '');
      const margin = ctx.measureText(text).width / 2 + 2;
      const x = u.bbox.left / ratio + u.valToPos(xs[idx]!, 'x');
      const y = u.bbox.top / ratio + u.valToPos(value, 'y');
      ctx.beginPath();
      ctx.arc(x, y, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillText(text, Math.max(margin, Math.min(u.width - margin, x)), y + (i ? 20 : -10));
    });
    ctx.fillStyle = inkMuted;
    for (let i = 0; i < 5; i++) {
      const t = xs[0]! + (xs[xs.length - 1]! - xs[0]!) * i / 4;
      ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
      ctx.fillText(time(t), u.width * i / 4, u.height - 4);
    }
    ctx.restore();
  }

  const width = Math.max(260, hostEl.value.clientWidth || 320);

  plotInstance = new UPlot(
    {
      width,
      height: chartHeight(width),
      padding: [25, 4, 46, 4],
      cursor: { drag: { x: false, y: false }, y: false, lock: false, bind: props.detail ? { mousemove: () => null, mouseleave: () => null } : {} },
      hooks: { draw: [labels], setCursor: [u => { selected.value = u.cursor.idx ?? null; }] },
      legend: { show: false },
      scales: { x: { time: true } },
      axes: [{ show: false }, { show: false }],
      series: [
        {},
        {
          stroke: accent,
          points: { show: false },
          width: 2,
          fill: u => {
            const gradient = u.ctx.createLinearGradient(0, 0, 0, u.ctx.canvas.height);
            gradient.addColorStop(0, shade);
            gradient.addColorStop(1, 'transparent');
            return gradient;
          },
        },
      ],
    },
    [xs, ys],
    hostEl.value,
  );

  if (typeof ResizeObserver !== 'undefined') {
    const host = hostEl.value;
    resizeObserver = new ResizeObserver(() => {
      // Crossing the wide layout breakpoint also changes the observed host's height.
      // Wait for layout to finish and coalesce resizes before updating the canvas.
      if (resizeFrame !== null) return;
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = null;
        const nextWidth = host.clientWidth;
        if (!plotInstance || nextWidth <= 120 || nextWidth === plotInstance.width) return;
        plotInstance.setSize({ width: nextWidth, height: chartHeight(nextWidth) });
      });
    });
    resizeObserver.observe(host);
  }
}

async function renderChart(): Promise<void> {
  if (props.disabled) return;
  activeAbort?.abort();
  const controller = new AbortController();
  activeAbort = controller;
  const token = ++loadToken;
  destroyChart();
  cachedPoints = [];
  selected.value = null;
  status.value = 'loading';

  try {
    const history = await getDeviceHistory(props.alias, hours.value, controller.signal);
    if (token !== loadToken) return;

    const rawPoints = Array.isArray(history?.points) ? history.points : [];
    const points = new Map<number, number>();
    for (const point of rawPoints) {
      if (point && Number.isFinite(point.t) && 'v' in point && Number.isFinite(point.v) &&
        (props.minValidValue == null || point.v >= props.minValidValue)) {
        points.set(point.t, point.v);
      }
    }
    const numeric = Array.from(points, ([t, v]) => ({ t, v })).sort((a, b) => a.t - b.t);

    extendHistory(numeric, !props.disabled && !props.offline);
    if (numeric.length < 2) {
      status.value = 'empty';
      return;
    }

    cachedPoints = holdHistory(numeric, props.unit, hours.value * 3600);
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of cachedPoints) {
      if (p.v < minV) minV = p.v;
      if (p.v > maxV) maxV = p.v;
    }
    minValue.value = minV;
    maxValue.value = maxV;
    await mountUplot(cachedPoints, token);
  } catch {
    if (token !== loadToken || controller.signal.aborted) return;
    status.value = 'error';
  } finally {
    if (activeAbort === controller) activeAbort = null;
  }
}

function redrawWithTheme(): void {
  if (status.value !== 'ready' || cachedPoints.length < 2) return;
  void mountUplot(cachedPoints, loadToken);
}

watch(
  [() => props.alias, hours, () => props.offline, () => props.minValidValue, () => props.revision],
  () => {
    void renderChart();
  },
);

watch([() => ui.theme, () => ui.isNight], () => {
  redrawWithTheme();
});

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    mediaQuery.addEventListener?.('change', redrawWithTheme);
  }
  void renderChart();
});

onUnmounted(() => {
  loadToken += 1;
  activeAbort?.abort();
  activeAbort = null;
  mediaQuery?.removeEventListener?.('change', redrawWithTheme);
  mediaQuery = null;
  destroyChart();
});
</script>

<template>
  <section class="history-box" :class="{ detail }" :aria-label="hours + ' 小时变化趋势'">
    <header class="history-head">
      <h2 v-if="!detail">{{ hours }} 小时趋势</h2>
      <div class="ranges" role="group" aria-label="历史范围">
        <button v-for="h in [1, 6, 24]" :key="h" type="button" :aria-pressed="hours === h"
          :disabled="disabled" @click="hours = h">{{ h }} 小时</button>
      </div>
    </header>
    <p v-if="status === 'loading'" class="history-state"><span v-if="!disabled" :class="{ 'sr-only': detail }">正在加载 {{ hours }} 小时历史趋势…</span></p>
    <p v-else-if="status === 'empty'" class="history-state">暂无历史数据</p>
    <div v-else-if="status === 'error'" class="history-state">
      <p>历史数据加载失败</p>
      <button type="button" class="retry-btn" :disabled="disabled" @click="renderChart">重试</button>
    </div>
    <div v-if="status === 'ready'" class="stats tabular-nums sr-only">
      <span>采样最低<strong>{{ format(minValue) }}</strong></span>
      <span>采样最高<strong>{{ format(maxValue) }}</strong></span>
      <span v-if="selected != null && cachedPoints[selected]">
        {{ time(cachedPoints[selected].t) }}<strong>{{ format(cachedPoints[selected].v) }}</strong>
      </span>
      <span v-else>最近采样 <time v-if="spacious">{{ sampleTime(cachedPoints[cachedPoints.length - 1].t) }}</time><strong>{{ format(cachedPoints[cachedPoints.length - 1].v) }}</strong></span>
    </div>
    <div ref="hostEl" class="chart-host" data-drawer-no-drag @pointerdown="inspect" @pointermove="inspect" @pointerup="release" @pointercancel="release" @lostpointercapture="release" :hidden="status !== 'ready'" />
  </section>
</template>

<style scoped>
.history-box {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

.history-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.history-head h2 {
  font-size: var(--text-sm);
  font-weight: 600;
}

.ranges { display: flex; gap: 4px; }
.ranges button { color: var(--color-ink-muted); background: transparent; border: 0; cursor: pointer; border-radius: 12px; padding: 9px 14px; font-size: var(--text-sm); }
.ranges button[aria-pressed=true] { background: var(--color-accent-soft); color: var(--color-accent-text); }
.ranges button:hover { color: var(--color-ink); }
.chart-host :deep(.u-cursor-x) { border-right-color: var(--color-ink-muted); }

.history-state {
  min-height: 150px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  text-align: center;
}

.retry-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-sm);
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.chart-host {
  width: 100%;
  overflow: hidden;
}

@media (max-width: 639px) {
  .history-head { display: grid; justify-content: stretch; gap: 8px; }
  .ranges button { flex: 1; min-height: 44px; padding: 6px; white-space: nowrap; }
}

.history-box.detail { padding: 0; border: 0; background: none; margin-top: 34px; width: 100%; display: flex; flex-direction: column; }
.detail .chart-host { touch-action: none; }
.detail .history-state { min-height: 230px; }
.detail .history-head { display: flex; order: 1; justify-content: center; }
[data-offline] .history-box.detail { opacity: .45; }
.detail .ranges { margin-top: 26px; display: flex; gap: 0; padding: 4px; border-radius: 30px; background: var(--glass-chip); box-shadow: inset 0 0 0 1px var(--glass-ring); }
.detail .ranges button { min-width: 84px; height: var(--touch-min); padding: 0; border: 0; border-radius: 26px; background: none; color: var(--color-ink-muted); font-size: var(--detail-size, var(--text-base)); font-weight: 500; }
.detail .ranges button[aria-pressed='true'] { background: var(--color-surface-active); color: var(--color-ink); box-shadow: var(--shadow-tile); }
</style>
