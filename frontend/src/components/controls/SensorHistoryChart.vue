<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { getDeviceHistory } from '@/api/http';
import { useUiStore } from '@/stores/ui';

const props = withDefaults(
  defineProps<{
    alias: string;
    unit?: string | null;
    precision?: number;
    revision?: number;
    spacious?: boolean;
  }>(),
  {
    unit: null,
    precision: 1,
  },
);

const ui = useUiStore();
const hours = ref(24);
const selected = ref<number | null>(null);
const format = (n: number) => n.toFixed(props.precision) + (props.unit ?? '');
const time = (t: number) => new Date(t * 1000).toLocaleTimeString('zh-CN', {
  hour: '2-digit', minute: '2-digit', hour12: false,
});
const hostEl = ref<HTMLElement | null>(null);
const status = ref<'loading' | 'ready' | 'empty' | 'error'>('loading');
const errorMsg = ref('');

let plotInstance: { destroy(): void; setSize(size: { width: number; height: number }): void } | null =
  null;
let resizeObserver: ResizeObserver | null = null;
let loadToken = 0;
let mediaQuery: MediaQueryList | null = null;
let cachedPoints: Array<{ t: number; v: number }> = [];

const chartHeight = (width: number) => props.spacious && width >= 700 ? 245 : 170;
const sampleTime = (t: number) => new Date(t * 1000).toLocaleString('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

function readCssColor(name: string, fallback: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
    return fallback;
  }
  const probe = document.createElement('span');
  probe.style.position = 'absolute';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  probe.style.color = `var(${name})`;
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color.trim();
  probe.remove();
  return resolved && !resolved.includes('light-dark') ? resolved : fallback;
}

function destroyChart(): void {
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

  const accent = readCssColor('--color-accent', '#E85D2A');
  const inkMuted = readCssColor('--color-ink-muted', '#B8AEA1');
  const grid = readCssColor('--color-border', '#38322C');
  const fill = readCssColor('--color-accent-soft', 'rgba(232, 93, 42, 0.16)');

  const width = Math.max(260, hostEl.value.clientWidth || 320);

  plotInstance = new UPlot(
    {
      width,
      height: chartHeight(width),
      cursor: { drag: { x: false, y: false }, y: false, lock: false },
      hooks: { setCursor: [u => { selected.value = u.cursor.idx ?? null; }] },
      legend: { show: false },
      scales: { x: { time: true } },
      axes: [
        {
          values: (_u, vals) => vals.map(time),
          stroke: inkMuted,
          grid: { stroke: grid, width: 1 },
          ticks: { stroke: grid, width: 1 },
          font: '11px sans-serif',
        },
        {
          stroke: inkMuted,
          grid: { stroke: grid, width: 1 },
          ticks: { stroke: grid, width: 1 },
          font: '11px sans-serif',
          size: Math.max(64, ...ys.map(y => format(y).length * 8 + 14)),
          values: (_u, vals) => vals.map(format),
        },
      ],
      series: [
        {},
        {
          stroke: accent,
          width: 2,
          fill,
        },
      ],
    },
    [xs, ys],
    hostEl.value,
  );

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      const nextWidth = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (nextWidth > 120 && plotInstance) {
        plotInstance.setSize({ width: nextWidth, height: chartHeight(nextWidth) });
      }
    });
    resizeObserver.observe(hostEl.value);
  }
}

async function renderChart(): Promise<void> {
  const token = ++loadToken;
  destroyChart();
  cachedPoints = [];
  selected.value = null;
  errorMsg.value = '';
  status.value = 'loading';

  try {
    const history = await getDeviceHistory(props.alias, hours.value);
    if (token !== loadToken) return;

    const rawPoints = Array.isArray(history?.points) ? history.points : [];
    const points = new Map<number, number>();
    for (const point of rawPoints) {
      if (point && Number.isFinite(point.t) && 'v' in point && Number.isFinite(point.v)) {
        points.set(point.t, point.v);
      }
    }
    const numeric = Array.from(points, ([t, v]) => ({ t, v })).sort((a, b) => a.t - b.t);

    if (numeric.length < 2) {
      status.value = 'empty';
      return;
    }

    cachedPoints = numeric;
    await mountUplot(numeric, token);
  } catch {
    if (token !== loadToken) return;
    errorMsg.value = '加载历史趋势失败，请稍后重试';
    status.value = 'error';
  }
}

function redrawWithTheme(): void {
  if (status.value !== 'ready' || cachedPoints.length < 2) return;
  void mountUplot(cachedPoints, loadToken);
}

watch(
  [() => props.alias, hours, () => props.revision],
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
  mediaQuery?.removeEventListener?.('change', redrawWithTheme);
  mediaQuery = null;
  destroyChart();
});
</script>

<template>
  <section class="history-box" :aria-label="hours + ' 小时变化趋势'">
    <header class="history-head">
      <h2>{{ hours }} 小时趋势</h2>
      <div class="ranges" role="group" aria-label="历史范围">
        <button v-for="h in [1, 6, 24]" :key="h" type="button" :aria-pressed="hours === h"
          @click="hours = h">{{ h }} 小时</button>
      </div>
    </header>
    <p v-if="status === 'loading'" class="history-state">正在加载 {{ hours }} 小时历史趋势…</p>
    <p v-else-if="status === 'empty'" class="history-state">暂无历史数据</p>
    <div v-else-if="status === 'error'" class="history-state">
      <p>{{ errorMsg }}</p>
      <button type="button" class="retry-btn" @click="renderChart">重新加载</button>
    </div>
    <div v-if="status === 'ready'" class="stats tabular-nums">
      <span>采样最低<strong>{{ format(Math.min(...cachedPoints.map(p => p.v))) }}</strong></span>
      <span>采样最高<strong>{{ format(Math.max(...cachedPoints.map(p => p.v))) }}</strong></span>
      <span v-if="selected != null && cachedPoints[selected]">
        {{ time(cachedPoints[selected].t) }}<strong>{{ format(cachedPoints[selected].v) }}</strong>
      </span>
      <span v-else>最近采样 <time v-if="spacious">{{ sampleTime(cachedPoints[cachedPoints.length - 1].t) }}</time><strong>{{ format(cachedPoints[cachedPoints.length - 1].v) }}</strong></span>
    </div>
    <div ref="hostEl" class="chart-host" :hidden="status !== 'ready'" />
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
.stats strong { display: block; margin-top: 4px; font-size: 20px; color: var(--color-ink); }
.stats span:last-child strong { color: var(--color-accent-text); }
.chart-host :deep(.u-cursor-x) { border-right-color: var(--color-ink-muted); }
.stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  padding: 16px 0;
  text-align: center;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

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
  .stats { grid-template-columns: repeat(3,minmax(0,1fr)); padding: 10px 0; overflow-wrap: anywhere; }
  .stats strong { font-size: clamp(15px,4.5vw,20px); }
  .stats time { display: block; }
  .stats span { display: flex; flex-direction: column; justify-content: space-between; }
}

</style>
