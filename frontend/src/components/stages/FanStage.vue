<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';

const props = defineProps<{
  on: boolean;
  offline?: boolean;
  percentage: number | null;
  oscillating: boolean | null;
  direction: 'forward' | 'reverse' | null;
  presetMode: string | null;
}>();

const uid = useId();
const rotorEl = ref<SVGGElement | null>(null);

const playbackRate = computed(() => {
  const pct = Math.max(10, Math.min(100, props.percentage ?? 50));
  const rate = 0.65 + (pct / 100) * 2.15;
  return rate;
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
  if (props.offline) return '风扇 · 离线';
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
      <defs>
        <linearGradient :id="uid + 'metal'" x2="1" y2=".4">
          <stop stop-color="#edf1ef"/><stop offset=".28" stop-color="#8da0aa"/>
          <stop offset=".55" stop-color="#d1dadc"/><stop offset="1" stop-color="#53626e"/>
        </linearGradient>
        <linearGradient :id="uid + 'blade'" x2=".8" y2="1">
          <stop stop-color="#e2e9ec"/><stop offset="1" stop-color="#60798e"/>
        </linearGradient>
        <radialGradient :id="uid + 'hub'" cx=".34" cy=".25" r=".8">
          <stop stop-color="#f9fafa"/><stop offset="1" stop-color="#748893"/>
        </radialGradient>
      </defs>
      <ellipse cx="120" cy="145" rx="55" ry="6" fill="#080f16" opacity=".75"/>
      <g :fill="'url(#'+uid+'metal)'">
        <rect x="115" y="94" width="10" height="48" rx="4"/>
        <ellipse cx="120" cy="141" rx="38" ry="5"/>
      </g>
      <g class="fan-head" :data-swing="on && oscillating || undefined">
        <circle cx="120" cy="67" r="57" fill="#13232e" :stroke="'url(#'+uid+'metal)'" stroke-width="5"/>
        <g ref="rotorEl" class="fan-rotor" :data-spinning="on" :data-reverse="direction === 'reverse'">
          <path v-for="i in 5" :key="i" :transform="'rotate('+i*72+' 120 67)'"
            d="M117 65C108 43 108 18 130 17C142 16 154 29 147 36Q132 48 124 68Z"
            :fill="'url(#'+uid+'blade)'" :opacity="on ? .86 : .52"/>
        </g>
        <g stroke="#a5b6bf" stroke-width=".75" opacity=".62">
          <path v-for="i in 48" :key="i" d="M120 55Q116 32 120 12"
            :transform="'rotate('+i*7.5+' 120 67)'"/>
          <circle cx="120" cy="67" r="40" fill="none"/>
        </g>
        <circle cx="120" cy="67" r="15" :fill="'url(#'+uid+'hub)'" stroke="#50646f"/>
        <circle cx="120" cy="67" r="3" :fill="on ? '#0e838e' : '#65737d'"/>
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
  background: radial-gradient(circle at 50% 42%, #344c60 0%, #101820 100%);
  border: 1px solid #34424d;
  overflow: hidden;
}

.hw-stage svg {
  width: 100%;
  height: 100%;
  display: block;
}

.fan-head, .fan-rotor {
  transform-box: view-box;
  transform-origin: 120px 67px;
}

@media (prefers-reduced-motion: no-preference) {
  .fan-rotor {
    animation: fan-spin 1.8s linear infinite;
  }

  .fan-head[data-swing] { animation: sweep 5.6s ease-in-out infinite alternate; }
  .fan-rotor[data-reverse='true'] { animation-direction: reverse; }
  .fan-rotor[data-spinning='false'] {
    animation-play-state: paused;
  }
}

@keyframes sweep {
  from { transform: perspective(320px) rotateY(-32deg); }
  to { transform: perspective(320px) rotateY(32deg); }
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
