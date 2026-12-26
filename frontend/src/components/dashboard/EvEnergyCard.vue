<script setup lang="ts">
import { computed } from 'vue';
import { mdiCarElectricOutline, mdiChevronRight, mdiLightningBolt } from '@mdi/js';
import type { EvTelemetry } from '@/composables/useDashboardTelemetry';
import MdiIcon from '@/components/MdiIcon.vue';

const props = defineProps<{ ev: EvTelemetry }>();

const RADIUS = 48;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const ARC_LENGTH = CIRCUMFERENCE * (240 / 360);

const displayPct = computed(() => props.ev.soc ?? 0);
const filledLength = computed(() => Number(((displayPct.value / 100) * ARC_LENGTH).toFixed(2)));
const targetDot = computed(() => {
  if (props.ev.targetSoc == null) return null;
  const deg = 150 + (props.ev.targetSoc / 100) * 240;
  const rad = (deg * Math.PI) / 180;
  return {
    x: Number((60 + RADIUS * Math.cos(rad)).toFixed(2)),
    y: Number((60 + RADIUS * Math.sin(rad)).toFixed(2)),
  };
});

const tone = computed(() => {
  if (props.ev.state === 'charging') return 'ok';
  if (props.ev.state === 'fault') return 'danger';
  if (props.ev.state === 'plugged' || props.ev.state === 'paused' || props.ev.state === 'finished') return 'cool';
  return 'neutral';
});
</script>

<template>
  <RouterLink :to="'/room/' + encodeURIComponent(ev.roomId)" class="bento-card bento-ev" :data-state="ev.state" :data-tone="tone">
    <div class="bento-head">
      <MdiIcon class="head-icon" :path="mdiCarElectricOutline" :size="20" />
      <h2>车库能源</h2>
      <span class="bento-badge" :data-tone="tone">
        <span class="bento-dot" :class="{ live: ev.charging }" />{{ ev.statusLabel }}
      </span>
      <span class="bento-head-end" aria-hidden="true"><MdiIcon :path="mdiChevronRight" :size="18" /></span>
    </div>

    <div class="ev-body">
      <div class="ev-gauge">
        <svg viewBox="0 0 120 120" class="arc-svg" aria-hidden="true">
          <g transform="rotate(150 60 60)">
            <circle
              class="arc-track"
              cx="60"
              cy="60"
              :r="RADIUS"
              fill="none"
              stroke-width="9"
              stroke-linecap="round"
              :stroke-dasharray="`${ARC_LENGTH.toFixed(2)} ${CIRCUMFERENCE.toFixed(2)}`"
            />
            <circle
              v-if="ev.soc != null && displayPct > 0"
              class="arc-fill"
              cx="60"
              cy="60"
              :r="RADIUS"
              fill="none"
              stroke-width="9"
              stroke-linecap="round"
              :stroke-dasharray="`${filledLength} ${CIRCUMFERENCE.toFixed(2)}`"
            />
          </g>
          <circle
            v-if="targetDot"
            class="arc-target"
            :cx="targetDot.x"
            :cy="targetDot.y"
            r="4.5"
          />
        </svg>
        <div class="ev-center">
          <strong class="ev-soc tabular-nums">
            <template v-if="ev.soc != null">{{ ev.soc }}<small>%</small></template>
            <template v-else-if="ev.charging && ev.powerKw != null">{{ ev.powerKw.toFixed(1) }}<small>kW</small></template>
            <template v-else>--</template>
          </strong>
          <span v-if="ev.rangeKm != null" class="ev-range tabular-nums">{{ ev.rangeKm }} km</span>
        </div>
      </div>

      <dl class="ev-stats">
        <div v-if="ev.powerKw != null">
          <dt><MdiIcon :path="mdiLightningBolt" :size="16" />功率</dt>
          <dd class="tabular-nums">{{ ev.powerKw.toFixed(1) }} kW</dd>
        </div>
        <div v-if="ev.targetSoc != null">
          <dt>目标</dt>
          <dd class="tabular-nums">{{ ev.targetSoc }}%</dd>
        </div>
        <div v-if="ev.sessionKwh != null">
          <dt>本次</dt>
          <dd class="tabular-nums">{{ ev.sessionKwh.toFixed(1).replace(/\.0$/, '') }} kWh</dd>
        </div>
        <div v-if="ev.powerKw == null && ev.targetSoc == null && ev.sessionKwh == null">
          <dt>状态</dt>
          <dd>{{ ev.offline ? '暂未在线' : ev.statusLabel }}</dd>
        </div>
      </dl>
    </div>
  </RouterLink>
</template>

<style scoped src="./bento.css"></style>
<style scoped>
.bento-ev {
  --ev-accent: var(--color-cool);
  --bento-glow: radial-gradient(90% 90% at 14% 20%, color-mix(in oklab, var(--color-cool) 16%, transparent), transparent 68%);
}
.bento-ev[data-tone='ok'] {
  --ev-accent: var(--color-ok);
  --bento-glow: radial-gradient(95% 95% at 16% 18%, color-mix(in oklab, var(--color-ok) 22%, transparent), transparent 66%);
}
.bento-ev[data-tone='danger'] {
  --ev-accent: var(--color-danger);
  --bento-glow: radial-gradient(95% 95% at 16% 18%, color-mix(in oklab, var(--color-danger) 20%, transparent), transparent 66%);
}
.bento-ev[data-tone='neutral'] {
  --ev-accent: var(--color-ink-muted);
  --bento-glow: radial-gradient(90% 90% at 16% 18%, color-mix(in oklab, var(--color-ink) 6%, transparent), transparent 68%);
}
.head-icon { color: var(--ev-accent); flex: none; }

.ev-body {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  align-items: center;
  gap: 16px;
}

.ev-gauge {
  position: relative;
  width: 112px;
  height: 112px;
  flex: none;
}

.arc-svg {
  width: 100%;
  height: 100%;
  overflow: visible;
}

.arc-track {
  stroke: color-mix(in oklab, var(--color-ink) 16%, transparent);
}

.arc-fill {
  stroke: var(--ev-accent);
  filter: drop-shadow(0 0 6px color-mix(in oklab, var(--ev-accent) 48%, transparent));
  transition: stroke-dasharray var(--duration-spring) var(--ease-out);
}

@media (prefers-reduced-motion: no-preference) {
  .bento-ev[data-state='charging'] .arc-fill {
    animation: ev-arc-pulse 2.2s ease-in-out infinite alternate;
  }
}

@keyframes ev-arc-pulse {
  from { opacity: 0.84; }
  to { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .bento-ev .arc-fill { animation: none !important; transition-duration: 120ms; }
}

.arc-target {
  fill: var(--color-ink);
  stroke: var(--color-bg);
  stroke-width: 2;
}

.ev-center {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 2px;
  text-align: center;
}

.ev-soc {
  font: 300 28px/1 var(--font-digits);
  letter-spacing: -0.03em;
}

.ev-soc small {
  font-size: 15px;
  font-weight: 400;
  margin-left: 1px;
  color: var(--color-ink-muted);
}

.ev-range {
  font: 500 15px/1.1 var(--font-digits);
  color: var(--color-ink-muted);
}

.ev-stats {
  margin: 0;
  display: grid;
  gap: 10px;
  min-width: 0;
}

.ev-stats > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--color-border);
}

.ev-stats > div:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}

.ev-stats dt {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  white-space: nowrap;
}

.ev-stats dd {
  margin: 0;
  font: 500 17px/1.1 var(--font-digits);
  color: var(--color-ink);
  white-space: nowrap;
}
</style>
