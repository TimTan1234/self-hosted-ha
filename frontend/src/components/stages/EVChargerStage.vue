<script setup lang="ts">
import { computed } from 'vue';
import { formatChargerStatus } from '@/utils/deviceMeta';

const props = defineProps<{
  status: string | null;
  powerKw: number | null;
  currentA: number | null;
  faults: string[];
  offline: boolean;
}>();

const isCharging = computed(() => props.status === 'charging' && !props.offline);
const hasFault = computed(() => props.faults.length > 0 && !props.offline);
const ledColor = computed(() => {
  if (props.offline) return '#6f655c';
  if (hasFault.value) return '#F57B72';
  if (isCharging.value) return '#4BB57D';
  if (props.status === 'plugged_in' || props.status === 'waiting') return '#ECA043';
  return '#B8AEA1';
});

const caption = computed(() => {
  if (props.offline) return '充电桩服务离线';
  if (hasFault.value) return `告警：${props.faults[0]}`;
  const label = formatChargerStatus(props.status);
  if (isCharging.value && typeof props.powerKw === 'number') {
    return `${label} · ${props.powerKw.toFixed(1)} kW`;
  }
  return label;
});
</script>

<template>
  <div class="hw-stage hw-stage-charger">
    <svg viewBox="0 0 320 120" aria-hidden="true">
      <rect
        x="72"
        y="16"
        width="64"
        height="88"
        rx="12"
        fill="#27221d"
        stroke="#4f463d"
        stroke-width="1.4"
      />
      <rect x="86" y="28" width="36" height="22" rx="4" fill="#14110f" stroke="#3c352e" />
      <circle cx="104" cy="64" r="5" :fill="ledColor" />
      <path
        d="M 136 82 C 176 82, 178 44, 218 44 C 244 44, 250 62, 250 74"
        fill="none"
        stroke="#3c352e"
        stroke-width="7"
        stroke-linecap="round"
      />
      <path
        class="charger-flow"
        :data-charging="isCharging"
        d="M 136 82 C 176 82, 178 44, 218 44 C 244 44, 250 62, 250 74"
        fill="none"
        :stroke="ledColor"
        stroke-width="3"
        stroke-linecap="round"
        :style="{ opacity: isCharging ? 0.95 : 0.25 }"
      />
      <rect
        x="236"
        y="72"
        width="28"
        height="18"
        rx="6"
        fill="#2d2722"
        stroke="#5a5047"
        stroke-width="1.2"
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
  height: 128px;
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

.charger-flow {
  stroke-dasharray: 10 12;
  transition: opacity var(--duration-base) var(--ease-out);
}

@media (prefers-reduced-motion: no-preference) {
  .charger-flow[data-charging='true'] {
    animation: ev-cable-flow 1.4s linear infinite;
  }
}

@keyframes ev-cable-flow {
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
  background: rgba(16, 14, 12, 0.72);
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  text-box: trim-both cap alphabetic;
}
</style>
