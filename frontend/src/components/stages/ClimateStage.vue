<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { formatFanMode, formatHvacMode } from '@/utils/deviceMeta';

const props = defineProps<{
  mode: string | null;
  fanMode: string | null;
  currentTemp: number | null;
  targetTemp: number | null;
  hvacAction: string | null;
}>();

const stageSvgEl = ref<SVGSVGElement | null>(null);

const effectiveMode = computed(() => {
  if (props.mode === 'auto' && props.targetTemp !== null && props.currentTemp !== null) {
    return props.targetTemp < props.currentTemp ? 'cool' : 'heat';
  }
  if (props.mode === 'heat_cool' && props.hvacAction === 'heating') return 'heat';
  if (props.mode === 'heat_cool') return 'cool';
  return props.mode ?? 'off';
});

const airColor = computed(() => {
  const map: Record<string, string> = {
    cool: '#4FAEC2',
    heat: '#E85D2A',
    dry: '#5FB4A9',
    fan_only: '#B8AEA1',
    off: '#574F46',
  };
  return map[effectiveMode.value] ?? '#4FAEC2';
});

const blowing = computed(() => Boolean(props.mode && props.mode !== 'off'));

const fanLevel = computed(() => {
  const f = (props.fanMode ?? 'auto').toLowerCase();
  if (f.includes('high')) return 'high';
  if (f.includes('low') || f.includes('quiet')) return 'low';
  return 'mid';
});

const louverOpening = computed(() => {
  if (!blowing.value) return 0;
  if (fanLevel.value === 'high') return 5;
  if (fanLevel.value === 'low') return 2;
  return 3.5;
});

const louverOffsetPx = computed(() => (louverOpening.value * 0.85).toFixed(2));
const ventCavityHeight = computed(() => (4 + louverOpening.value).toFixed(1));

const playbackRate = computed(() => {
  if (fanLevel.value === 'high') return 1.85;
  if (fanLevel.value === 'low') return 0.65;
  return 1;
});

function syncStreamRate(): void {
  const svg = stageSvgEl.value;
  if (!svg || typeof window === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const lines = svg.querySelectorAll('.ac-airflow');
  for (const el of lines) {
    if (typeof el.getAnimations !== 'function') continue;
    for (const anim of el.getAnimations()) {
      if (typeof anim.updatePlaybackRate === 'function') {
        anim.updatePlaybackRate(playbackRate.value);
      }
    }
  }
}

watch([blowing, playbackRate], () => {
  syncStreamRate();
});

onMounted(() => {
  syncStreamRate();
});

const centerStrokeWidth = computed(() =>
  fanLevel.value === 'high' ? '3.0' : fanLevel.value === 'low' ? '1.6' : '2.2',
);

const sideStrokeWidth = computed(() =>
  fanLevel.value === 'high' ? '2.6' : fanLevel.value === 'low' ? '1.3' : '1.9',
);

const caption = computed(() => {
  if (!blowing.value) return '已关闭 · 导风板闭合';
  return `${formatHvacMode(props.mode)} · ${formatFanMode(props.fanMode)}`;
});
</script>

<template>
  <div class="hw-stage hw-stage-climate">
    <svg ref="stageSvgEl" viewBox="0 0 320 116" aria-hidden="true">
      <rect x="44" y="14" width="232" height="44" rx="10" fill="#2c2722" stroke="#534a41" stroke-width="1.2" />
      <line x1="62" y1="24" x2="258" y2="24" stroke="#1e1a17" stroke-width="2" stroke-linecap="round" />
      <circle cx="256" cy="38" r="3" :fill="airColor" :opacity="blowing ? 1 : 0.3" />
      <rect x="64" y="49" width="192" :height="ventCavityHeight" rx="2.5" fill="#14110f" />
      <rect
        class="ac-louver"
        x="66"
        y="52"
        width="188"
        height="3.5"
        rx="1.75"
        :style="{ transform: `translateY(${louverOffsetPx}px)` }"
        :fill="blowing ? '#8c7e70' : '#574e45'"
      />
      <path
        class="ac-airflow"
        d="M 106 60 C 98 78, 86 92, 74 106"
        :data-blowing="blowing"
        :stroke="airColor"
        :stroke-width="sideStrokeWidth"
        :style="{ opacity: blowing ? 0.92 : 0 }"
      />
      <path
        class="ac-airflow"
        d="M 160 60 C 160 78, 160 92, 160 108"
        :data-blowing="blowing"
        :stroke="airColor"
        :stroke-width="centerStrokeWidth"
        :style="{ opacity: blowing ? 0.92 : 0 }"
      />
      <path
        class="ac-airflow"
        d="M 214 60 C 222 78, 234 92, 246 106"
        :data-blowing="blowing"
        :stroke="airColor"
        :stroke-width="sideStrokeWidth"
        :style="{ opacity: blowing ? 0.92 : 0 }"
      />
    </svg>
    <span class="hw-stage-caption tabular-nums">{{ caption }}</span>
  </div>
</template>

<style scoped>
.hw-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 122px;
  border-radius: var(--radius-md);
  background: linear-gradient(180deg, #1d1a17 0%, #151311 100%);
  border: 1px solid #2e2924;
  overflow: hidden;
}

.hw-stage svg {
  width: 100%;
  height: 100%;
  display: block;
}

.ac-airflow {
  fill: none;
  stroke-linecap: round;
  stroke-dasharray: 12 10;
  transition:
    opacity var(--duration-base) var(--ease-out),
    stroke var(--duration-base) var(--ease-out);
}

@media (prefers-reduced-motion: no-preference) {
  .ac-louver {
    transition: transform var(--duration-base) var(--ease-out);
  }

  .ac-airflow {
    animation: ac-stream 1.9s linear infinite;
  }

  .ac-airflow[data-blowing='false'] {
    animation-play-state: paused;
  }
}

@keyframes ac-stream {
  from {
    stroke-dashoffset: 44;
  }
  to {
    stroke-dashoffset: 0;
  }
}

.hw-stage-caption {
  position: absolute;
  left: 12px;
  bottom: 10px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-xs);
  line-height: 1.2;
  color: #e5ddd2;
  background: rgba(16, 14, 12, 0.7);
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  text-box: trim-both cap alphabetic;
}
</style>
