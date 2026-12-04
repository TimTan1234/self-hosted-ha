<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';

const props = withDefaults(
  defineProps<{
    on: boolean;
    offline?: boolean;
    percentage?: number | null;
    presetMode?: string | null;
  }>(),
  {
    offline: false,
    percentage: null,
    presetMode: null,
  },
);

const uid = useId();
const svgEl = ref<SVGSVGElement | null>(null);

const active = computed(() => props.on && !props.offline);

const playbackRate = computed(() => {
  const pct =
    typeof props.percentage === 'number' && Number.isFinite(props.percentage)
      ? Math.max(15, Math.min(100, props.percentage))
      : 60;
  return 0.65 + (pct / 100) * 1.6;
});

function syncStreamRate(): void {
  const svg = svgEl.value;
  if (!svg || typeof window === 'undefined') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  for (const el of svg.querySelectorAll('.purifier-stream')) {
    if (typeof el.getAnimations !== 'function') continue;
    for (const anim of el.getAnimations()) {
      if (typeof anim.updatePlaybackRate === 'function') {
        anim.updatePlaybackRate(playbackRate.value);
      }
    }
  }
}

watch([active, playbackRate], () => {
  syncStreamRate();
});

onMounted(() => {
  syncStreamRate();
});

const ringStroke = computed(() => {
  if (props.offline) return '#6f655c';
  if (props.on) return '#4BB57D';
  return '#574F46';
});

const accentGlowOpacity = computed(() => (active.value ? 0.55 : 0));

const caption = computed(() => {
  if (props.offline) return '空气净化器 · 离线';
  if (!props.on) return '空气净化器 · 已关闭';
  const parts = ['空气净化器 · 净化中'];
  if (typeof props.percentage === 'number') {
    parts.push(`${Math.round(props.percentage)}%`);
  } else if (props.presetMode) {
    parts.push(props.presetMode);
  }
  return parts.join(' · ');
});
</script>

<template>
  <div class="hw-stage hw-stage-purifier" :data-on="active || undefined">
    <svg ref="svgEl" viewBox="0 0 320 190" aria-hidden="true">
      <defs>
        <radialGradient :id="`${uid}-air-halo`" cx="50%" cy="38%" r="54%">
          <stop offset="0%" stop-color="#4BB57D" stop-opacity="0.34" />
          <stop offset="55%" stop-color="#4FAEC2" stop-opacity="0.14" />
          <stop offset="100%" stop-color="#141210" stop-opacity="0" />
        </radialGradient>
        <linearGradient :id="`${uid}-body`" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#2c2722" />
          <stop offset="28%" stop-color="#3a332c" />
          <stop offset="76%" stop-color="#28231e" />
          <stop offset="100%" stop-color="#201c18" />
        </linearGradient>
      </defs>

      <!-- 洁净空气扩散光晕 -->
      <ellipse
        cx="160"
        cy="72"
        rx="126"
        ry="70"
        :fill="`url(#${uid}-air-halo)`"
        :opacity="active ? 1 : 0"
      />

      <!-- 顶部上升洁净气流（默认静态隐去，启动后柔和流动） -->
      <g :style="{ opacity: active ? 0.92 : 0 }">
        <path
          class="purifier-stream purifier-out"
          d="M 136 60 C 132 44, 128 30, 120 16"
          :data-running="active"
          stroke="#4FAEC2"
          stroke-width="2"
        />
        <path
          class="purifier-stream purifier-out"
          d="M 160 58 C 160 42, 160 28, 160 12"
          :data-running="active"
          stroke="#4BB57D"
          stroke-width="2.4"
        />
        <path
          class="purifier-stream purifier-out"
          d="M 184 60 C 188 44, 192 30, 200 16"
          :data-running="active"
          stroke="#4FAEC2"
          stroke-width="2"
        />
        <!-- 底部两侧进风轨迹 -->
        <path
          class="purifier-stream purifier-in-left"
          d="M 68 144 C 86 144, 98 138, 112 130"
          :data-running="active"
          stroke="#8c8276"
          stroke-width="1.6"
        />
        <path
          class="purifier-stream purifier-in-right"
          d="M 252 144 C 234 144, 222 138, 208 130"
          :data-running="active"
          stroke="#8c8276"
          stroke-width="1.6"
        />
      </g>

      <!-- 地面线与机身投影 -->
      <rect x="44" y="169" width="232" height="3" rx="1.5" fill="#3a332d" />
      <ellipse cx="160" cy="170" rx="58" ry="6" fill="#0d0b0a" opacity="0.65" />

      <!-- 小米紧致圆柱型机身（关闭/离线状态下仍可辨识清晰轮廓） -->
      <rect
        x="116"
        y="62"
        width="88"
        height="107"
        rx="16"
        :fill="`url(#${uid}-body)`"
        stroke="#574e45"
        stroke-width="1.2"
      />
      <line x1="126" y1="68" x2="126" y2="162" stroke="rgba(255,255,255,0.08)" stroke-width="2" stroke-linecap="round" />

      <!-- 顶部出风栅格与边缘光环 -->
      <ellipse cx="160" cy="65" rx="38" ry="6.5" fill="#181512" stroke="#4d443b" stroke-width="1" />
      <ellipse cx="160" cy="65" rx="28" ry="4" fill="none" stroke="#36302a" stroke-width="1" />
      <ellipse
        cx="160"
        cy="65"
        rx="38"
        ry="6.5"
        fill="none"
        stroke="#4BB57D"
        stroke-width="1.4"
        :opacity="accentGlowOpacity"
      />

      <!-- 前置圆形 OLED 显示屏幕 -->
      <circle cx="160" cy="89" r="14" fill="#151311" stroke="#463d35" stroke-width="1" />
      <circle
        cx="160"
        cy="89"
        r="11.5"
        fill="none"
        :stroke="ringStroke"
        stroke-width="2.2"
      />
      <circle cx="160" cy="89" r="3" :fill="active ? '#4BB57D' : '#4a433c'" />

      <!-- 下部 360° 环绕进气细孔矩阵 -->
      <g :stroke="active ? '#4d453d' : '#3d3731'" stroke-width="2" stroke-linecap="round" stroke-dasharray="2 5">
        <line x1="127" y1="114" x2="193" y2="114" />
        <line x1="127" y1="122" x2="193" y2="122" />
        <line x1="127" y1="130" x2="193" y2="130" />
        <line x1="127" y1="138" x2="193" y2="138" />
        <line x1="127" y1="146" x2="193" y2="146" />
        <line x1="127" y1="154" x2="193" y2="154" />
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
  height: 204px;
  border-radius: var(--radius-md);
  background: radial-gradient(circle at 50% 34%, #24201c 0%, #141210 100%);
  border: 1px solid #2e2924;
  overflow: hidden;
}

.hw-stage svg {
  width: 100%;
  height: 100%;
  display: block;
}

.purifier-stream {
  fill: none;
  stroke-linecap: round;
  stroke-dasharray: 8 10;
  transition: opacity var(--duration-base) var(--ease-out);
}

@media (prefers-reduced-motion: no-preference) {
  .purifier-out {
    animation: purifier-rise 1.6s linear infinite;
  }

  .purifier-in-left,
  .purifier-in-right {
    animation: purifier-draw 1.8s linear infinite;
  }

  .purifier-stream[data-running='false'] {
    animation-play-state: paused;
  }
}

@keyframes purifier-rise {
  from {
    stroke-dashoffset: 0;
  }
  to {
    stroke-dashoffset: 36;
  }
}

@keyframes purifier-draw {
  from {
    stroke-dashoffset: 36;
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
