<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { getDeviceHistory } from '@/api/http';
import { useUiStore } from '@/stores/ui';

const props = withDefaults(
  defineProps<{
    alias: string;
    unit?: string | null;
    precision?: number;
  }>(),
  {
    unit: null,
    precision: 1,
  },
);

const ui = useUiStore();
const hostEl = ref<HTMLElement | null>(null);
const status = ref<'loading' | 'ready' | 'empty' | 'error'>('loading');
const errorMsg = ref('');

let plotInstance: { destroy(): void; setSize(size: { width: number; height: number }): void } | null =
  null;
let resizeObserver: ResizeObserver | null = null;
let loadToken = 0;
let mediaQuery: MediaQueryList | null = null;
let cachedPoints: Array<{ t: number; v: number }> = [];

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
      height: 170,
      cursor: { show: false },
      legend: { show: false },
      scales: { x: { time: true } },
      axes: [
        {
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
          values: (_u, vals) =>
            vals.map((v) =>
              v === null || v === undefined
                ? ''
                : `${Number(v).toFixed(props.precision)}${props.unit ?? ''}`,
            ),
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
        plotInstance.setSize({ width: nextWidth, height: 170 });
      }
    });
    resizeObserver.observe(hostEl.value);
  }
}

async function renderChart(): Promise<void> {
  const token = ++loadToken;
  destroyChart();
  cachedPoints = [];
  errorMsg.value = '';
  status.value = 'loading';

  try {
    const history = await getDeviceHistory(props.alias, 24);
    if (token !== loadToken) return;

    const rawPoints = Array.isArray(history?.points) ? history.points : [];
    const numeric = rawPoints.filter(
      (pt): pt is { t: number; v: number } =>
        typeof (pt as { v?: unknown }).v === 'number' && Number.isFinite((pt as { v: number }).v),
    );

    if (numeric.length < 2) {
      status.value = 'empty';
      return;
    }

    cachedPoints = numeric;
    await mountUplot(numeric, token);
  } catch (err) {
    if (token === loadToken) {
      if ((err as { status?: number } | null)?.status === 502) {
        status.value = 'empty';
      } else {
        errorMsg.value = '加载历史趋势失败，请稍后重试';
        status.value = 'error';
      }
    }
  }
}

function redrawWithTheme(): void {
  if (status.value !== 'ready' || cachedPoints.length < 2) return;
  void mountUplot(cachedPoints, loadToken);
}

watch(
  () => props.alias,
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
  <section class="history-box" aria-label="24 小时变化趋势">
    <header class="history-head">
      <h2>24 小时趋势</h2>
      <span v-if="unit" class="history-unit">{{ unit }}</span>
    </header>
    <p v-if="status === 'loading'" class="history-state">正在加载 24 小时历史趋势…</p>
    <p v-else-if="status === 'empty'" class="history-state">暂无历史数据</p>
    <div v-else-if="status === 'error'" class="history-state">
      <p>{{ errorMsg }}</p>
      <button type="button" class="retry-btn" @click="renderChart">重新加载</button>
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

.history-unit {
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
</style>
