<script lang="ts">
let sparkGradSeq = 0;
</script>

<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue';
import { mdiChevronRight, mdiLightningBoltOutline, mdiServerOutline } from '@mdi/js';
import { getDeviceHistory } from '@/api/http';
import { buildSparklinePath, isStepUnit, type EnergyTelemetry } from '@/composables/useDashboardTelemetry';
import { extendHistory, readingNumber } from '@/utils/insights';
import MdiIcon from '@/components/MdiIcon.vue';

const STALE_MS = 10 * 60_000;

const props = defineProps<{ energy: EnergyTelemetry }>();
const gradId = `spark-grad-${++sparkGradSeq}`;

const points = ref<Array<{ t: number; v: number }>>([]);
let controller: AbortController | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let lastLoadedAt = 0;
let lastLoadedAlias: string | undefined;
let lastFailed = false;
let active = true;

function stopRefreshTimer(): void {
  if (refreshTimer !== undefined) {
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
  }
}

function scheduleRefresh(): void {
  stopRefreshTimer();
  const alias = props.energy.sparklineTarget?.alias;
  if (!alias || !active || (typeof document !== 'undefined' && document.hidden)) return;
  const delay = !lastFailed && lastLoadedAt && lastLoadedAlias === alias
    ? Math.max(0, STALE_MS - (Date.now() - lastLoadedAt))
    : STALE_MS;
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined;
    refreshIfStale();
  }, delay);
}

async function loadHistory(alias: string | undefined, options: { keepExisting?: boolean } = {}): Promise<void> {
  stopRefreshTimer();
  controller?.abort();
  controller = null;
  if (!alias) {
    points.value = [];
    lastLoadedAt = 0;
    lastLoadedAlias = undefined;
    lastFailed = false;
    return;
  }
  if (!options.keepExisting) {
    points.value = [];
    lastLoadedAt = 0;
    lastLoadedAlias = undefined;
    lastFailed = false;
  }
  const next = new AbortController();
  controller = next;
  try {
    const res = await getDeviceHistory(alias, 24, next.signal);
    if (controller !== next) return;
    const raw = Array.isArray(res?.points) ? res.points : [];
    const dedup = new Map<number, number>();
    for (const p of raw) {
      if (p && Number.isFinite(p.t) && 'v' in p && Number.isFinite(p.v)) {
        dedup.set(p.t, p.v);
      }
    }
    points.value = Array.from(dedup, ([t, v]) => ({ t, v })).sort((a, b) => a.t - b.t);
    lastLoadedAt = Date.now();
    lastLoadedAlias = alias;
    lastFailed = false;
  } catch {
    if (controller !== next || next.signal.aborted) return;
    lastFailed = true;
    if (!options.keepExisting) points.value = [];
  } finally {
    if (controller === next) {
      controller = null;
      scheduleRefresh();
    }
  }
}

function refreshIfStale(): void {
  const alias = props.energy.sparklineTarget?.alias;
  if (!alias || !active || (typeof document !== 'undefined' && document.hidden) || controller) return;
  const aliasChanged = lastLoadedAlias !== alias;
  const expired = !lastLoadedAt || Date.now() - lastLoadedAt >= STALE_MS;
  if (aliasChanged || lastFailed || expired) {
    void loadHistory(alias, { keepExisting: !aliasChanged && points.value.length > 0 });
  } else {
    scheduleRefresh();
  }
}

function onVisibilityChange(): void {
  if (document.hidden) {
    stopRefreshTimer();
    return;
  }
  if (active) refreshIfStale();
}

watch(() => props.energy.sparklineTarget?.alias, (alias) => {
  if (!active || (typeof document !== 'undefined' && document.hidden)) {
    void loadHistory(undefined);
    return;
  }
  void loadHistory(alias);
}, { immediate: true });

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (!controller) scheduleRefresh();
});

onActivated(() => {
  active = true;
  refreshIfStale();
});

onDeactivated(() => {
  active = false;
  stopRefreshTimer();
  controller?.abort();
  controller = null;
});

onUnmounted(() => {
  active = false;
  stopRefreshTimer();
  document.removeEventListener('visibilitychange', onVisibilityChange);
  controller?.abort();
  controller = null;
});

const spark = computed(() => {
  const target = props.energy.sparklineTarget;
  if (!target || !points.value.length) return null;
  const series = points.value.map((p) => ({ ...p }));
  extendHistory(series, !target.offline);
  return buildSparklinePath(series, 280, 74, 8, { step: isStepUnit(target.rawUnit) });
});
const sparkRange = computed(() => {
  const s = spark.value;
  const t = props.energy.sparklineTarget;
  if (!s || !t) return null;
  const label = (value: number) => readingNumber(value, t.precision, t.unit) + (t.unit ? ' ' + t.unit : '');
  return { min: label(s.min), max: label(s.max) };
});

const nasTempTone = computed(() => {
  const t = props.energy.nas.tempC;
  if (t == null) return 'cool';
  if (t >= 70) return 'danger';
  if (t >= 55) return 'warm';
  return 'cool';
});
const nasTempPct = computed(() => {
  const t = props.energy.nas.tempC;
  return t == null ? 0 : Math.max(4, Math.min(100, Math.round((t / 90) * 100)));
});
const nasCpuPct = computed(() => {
  const c = props.energy.nas.cpuPct;
  return c == null ? 0 : Math.max(4, Math.min(100, Math.round(c)));
});
const nasCpuTone = computed(() => {
  const c = props.energy.nas.cpuPct;
  if (c == null) return 'cool';
  if (c >= 85) return 'danger';
  if (c >= 65) return 'warm';
  return 'ok';
});
const hasNas = computed(() => props.energy.nas.cpuPct != null || props.energy.nas.tempC != null);
</script>

<template>
  <RouterLink :to="energy.to ?? '/insights'" class="bento-card bento-energy">
    <div class="bento-head">
      <MdiIcon class="head-icon" :path="energy.powerText || energy.energyText ? mdiLightningBoltOutline : mdiServerOutline" :size="20" />
      <h2>{{ !hasNas ? '能源' : energy.powerText || energy.energyText ? '能源与主机' : '主机' }}</h2>
      <span v-if="energy.powerText && energy.energyText" class="bento-badge energy-badge tabular-nums">
        <span v-if="energy.energyLabel">{{ energy.energyLabel + ' ' }}</span><span>{{ energy.energyText }}</span>
      </span>
      <span class="bento-head-end" aria-hidden="true"><MdiIcon :path="mdiChevronRight" :size="18" /></span>
    </div>

    <div v-if="energy.powerText || energy.energyText" class="power-headline">
      <strong class="power-value tabular-nums">{{ energy.powerText ?? energy.energyText }}</strong>
      <span class="power-label">{{ energy.powerText ? energy.powerLabel : energy.energyLabel }}</span>
    </div>

    <div v-if="spark && energy.sparklineTarget" class="spark-wrap">
      <svg viewBox="0 0 280 74" class="spark-svg" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient :id="gradId" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="currentColor" stop-opacity="0.34" />
            <stop offset="100%" stop-color="currentColor" stop-opacity="0" />
          </linearGradient>
        </defs>
        <path :d="spark.area" :fill="`url(#${gradId})`" />
        <path :d="spark.line" class="spark-line" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
        <circle :cx="spark.lastX" :cy="spark.lastY" r="4" fill="currentColor" class="spark-dot" />
      </svg>
      <p v-if="sparkRange" class="spark-caption tabular-nums">
        <span>24 小时</span><span>最低 {{ sparkRange.min }}</span><span>最高 {{ sparkRange.max }}</span>
      </p>
    </div>

    <div v-if="hasNas" class="nas-grid">
      <div v-if="energy.nas.cpuPct != null" class="nas-item" :data-tone="nasCpuTone">
        <div class="nas-head">
          <span>NAS CPU</span>
          <strong class="tabular-nums">{{ Math.round(energy.nas.cpuPct) }}%</strong>
        </div>
        <div class="nas-track" aria-hidden="true">
          <i :style="{ width: nasCpuPct + '%' }" />
        </div>
      </div>
      <div v-if="energy.nas.tempC != null" class="nas-item" :data-tone="nasTempTone">
        <div class="nas-head">
          <span>NAS 温度</span>
          <strong class="tabular-nums">{{ Math.round(energy.nas.tempC) }}°C</strong>
        </div>
        <div class="nas-track" aria-hidden="true">
          <i :style="{ width: nasTempPct + '%' }" />
        </div>
      </div>
    </div>
  </RouterLink>
</template>

<style src="./bento.css"></style>
<style scoped>
.bento-energy {
  --bento-glow: radial-gradient(88% 85% at 88% 88%, color-mix(in oklab, var(--color-cool) 16%, transparent), transparent 68%);
}
.head-icon { color: var(--color-cool); flex: none; }
.bento-head {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto;
}
.bento-head-end { grid-area: 1 / -2; }
.energy-badge {
  justify-self: start;
  max-width: 100%;
  flex-wrap: wrap;
  gap: 2px 5px;
  border-radius: var(--radius-input);
}
.energy-badge span:first-child { white-space: normal; overflow-wrap: anywhere; }
@container (width < 320px) {
  .energy-badge { grid-area: 2 / 1 / auto / -1; }
}

.power-headline {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 10px;
  overflow-wrap: anywhere;
}
.power-value { font: 300 34px/1 var(--font-digits); letter-spacing: -0.03em; }
.power-label { font-size: var(--text-sm); color: var(--color-ink-muted); }

.spark-wrap {
  display: grid;
  gap: 6px;
  color: var(--color-cool);
}
.spark-svg {
  width: 100%;
  height: 74px;
  display: block;
  overflow: visible;
}
.spark-line {
  filter: drop-shadow(0 0 6px color-mix(in oklab, var(--color-cool) 45%, transparent));
}
.spark-dot {
  stroke: var(--color-bg);
  stroke-width: 2;
}
.spark-caption {
  display: flex;
  justify-content: space-between;
  gap: 4px 12px;
  flex-wrap: wrap;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.nas-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.nas-item {
  --bar-tone: var(--color-cool);
  display: grid;
  gap: 6px;
  min-width: 0;
}
.nas-item[data-tone='ok'] { --bar-tone: var(--color-ok); }
.nas-item[data-tone='warm'] { --bar-tone: var(--color-warm); }
.nas-item[data-tone='danger'] { --bar-tone: var(--color-danger); }
.nas-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}
.nas-head strong {
  font: 500 15px/1 var(--font-digits);
  color: var(--color-ink);
}
.nas-track {
  height: 7px;
  border-radius: var(--radius-pill);
  background: var(--groove-bg);
  overflow: hidden;
}
.nas-track i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--bar-tone);
  transition: width var(--duration-base) var(--ease-out);
}
</style>
