<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';

const props = defineProps<{
  on: boolean;
  percentage: number | null;
  oscillating: boolean | null;
  direction: 'forward' | 'reverse' | null;
  presetMode: string | null;
}>();

const rotorEl = ref<SVGGElement | null>(null);

const playbackRate = computed(() => {
  const pct = Math.max(10, Math.min(100, props.percentage ?? 50));
  const rate = 0.65 + (pct / 100) * 2.15;
  return props.direction === 'reverse' ? -rate : rate;
});

function syncRotorRate(): void {
  const el = rotorEl.value;
  if (!el || typeof window === 'undefined' || typeof el.getAnimations !== 'function') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  for (const anim of el.getAnimations()) {
    if (typeof anim.updatePlaybackRate === 'function') {
      anim.updatePlaybackRate(playbackRate.value);
    }
  }
}

watch([() => props.on, playbackRate], () => {
  syncRotorRate();
});

onMounted(() => {
  syncRotorRate();
});

const caption = computed(() => {
  if (!props.on) return '已关闭 · 扇叶静止';
  const parts: string[] = [];
  if (props.percentage !== null) parts.push(`风速 ${props.percentage}%`);
  else if (props.presetMode) parts.push(props.presetMode);
  else parts.push('运行中');
  if (props.oscillating) parts.push('摇头');
  if (props.direction === 'reverse') parts.push('反转');
  return parts.join(' · ');
});
</script>

<template>
  <div class="hw-stage hw-stage-fan">
    <svg viewBox="0 0 240 160" aria-hidden="true">
      <circle
        cx="120"
        cy="78"
        r="54"
        fill="#1e1b18"
        :stroke="on ? '#E85D2A' : '#4a433c'"
        stroke-width="2"
      />
      <circle cx="120" cy="78" r="46" fill="none" stroke="#352f29" stroke-width="1" />
      <path
        v-if="oscillating"
        d="M 56 48 A 72 72 0 0 1 184 48"
        fill="none"
        :stroke="on ? '#F48358' : '#574F46'"
        stroke-width="1.5"
        stroke-dasharray="4 4"
      />
      <g
        ref="rotorEl"
        class="fan-rotor"
        :data-spinning="on ? 'true' : 'false'"
      >
        <path
          d="M120 78 C112 56, 120 38, 134 40 C142 42, 138 64, 120 78 Z"
          :fill="on ? '#F5F0E8' : '#73685D'"
        />
        <path
          d="M120 78 C142 84, 154 98, 146 110 C138 118, 122 104, 120 78 Z"
          :fill="on ? '#E5DDD2' : '#655b51'"
        />
        <path
          d="M120 78 C100 94, 86 98, 82 86 C78 74, 98 66, 120 78 Z"
          :fill="on ? '#EFE8DC' : '#5a5148'"
        />
        <circle cx="120" cy="78" r="8" fill="#2b2622" stroke="#E85D2A" stroke-width="1.5" />
      </g>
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
  height: 176px;
  border-radius: var(--radius-md);
  background: radial-gradient(circle at 50% 42%, #24201c 0%, #141210 100%);
  border: 1px solid #2e2924;
  overflow: hidden;
}

.hw-stage svg {
  width: 100%;
  height: 100%;
  display: block;
}

.fan-rotor {
  transform-box: view-box;
  transform-origin: 120px 78px;
}

@media (prefers-reduced-motion: no-preference) {
  .fan-rotor {
    animation: fan-spin 1.8s linear infinite;
  }

  .fan-rotor[data-spinning='false'] {
    animation-play-state: paused;
  }
}

@keyframes fan-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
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
