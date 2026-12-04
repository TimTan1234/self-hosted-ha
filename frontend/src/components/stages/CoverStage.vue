<script setup lang="ts">
import { computed, useId } from 'vue';

const props = withDefaults(
  defineProps<{
    position: number | null;
    moving: boolean;
    isNight?: boolean;
    dragging?: boolean;
  }>(),
  {
    isNight: false,
    dragging: false,
  },
);

const uid = useId();
const clampedPos = computed(() => Math.max(0, Math.min(100, props.position ?? 50)));
const scaleX = computed(() => Math.max(0.14, (100 - clampedPos.value) / 100).toFixed(4));
const sunOpacity = computed(() => (0.1 + (clampedPos.value / 100) * 0.9).toFixed(2));

const caption = computed(() => {
  if (props.moving) return '窗帘移动中…';
  if (props.position === null) return '窗帘就绪';
  return `开合度 ${clampedPos.value}%`;
});
</script>

<template>
  <div
    class="hw-stage hw-stage-cover"
    :data-moving="moving || undefined"
    :data-dragging="dragging || undefined"
  >
    <svg viewBox="0 0 320 180" aria-hidden="true">
      <defs>
        <linearGradient :id="`${uid}-sky`" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" :stop-color="isNight ? '#131b2b' : '#4b7496'" />
          <stop offset="100%" :stop-color="isNight ? '#232a3c' : '#b8cfdd'" />
        </linearGradient>
        <linearGradient :id="`${uid}-fold`" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#3c342e" />
          <stop offset="20%" stop-color="#5e5248" />
          <stop offset="40%" stop-color="#39312b" />
          <stop offset="60%" stop-color="#61554a" />
          <stop offset="80%" stop-color="#3a322c" />
          <stop offset="100%" stop-color="#5a4f45" />
        </linearGradient>
        <clipPath :id="`${uid}-clip`">
          <rect x="44" y="24" width="232" height="132" rx="4" />
        </clipPath>
      </defs>

      <rect
        x="38"
        y="18"
        width="244"
        height="144"
        rx="6"
        class="window-frame"
        stroke-width="1.5"
      />
      <rect x="44" y="24" width="232" height="132" rx="3" :fill="`url(#${uid}-sky)`" />
      <g :clip-path="`url(#${uid}-clip)`">
        <line x1="160" y1="24" x2="160" y2="156" stroke="rgba(255,255,255,0.22)" stroke-width="2" />
        <line x1="44" y1="90" x2="276" y2="90" stroke="rgba(255,255,255,0.16)" stroke-width="1.5" />
        <polygon
          class="cover-sunbeam"
          points="72,24 248,24 276,156 44,156"
          :fill="isNight ? 'rgba(180,200,255,0.14)' : 'rgba(255,244,214,0.28)'"
          :opacity="sunOpacity"
        />
        <g
          class="drape-wing drape-left"
          :style="{ transform: `scaleX(${scaleX})` }"
        >
          <rect x="44" y="24" width="117" height="132" :fill="`url(#${uid}-fold)`" />
          <line x1="160" y1="24" x2="160" y2="156" stroke="#231e1a" stroke-width="1.5" />
        </g>
        <g
          class="drape-wing drape-right"
          :style="{ transform: `scaleX(${scaleX})` }"
        >
          <rect x="159" y="24" width="117" height="132" :fill="`url(#${uid}-fold)`" />
          <line x1="160" y1="24" x2="160" y2="156" stroke="#231e1a" stroke-width="1.5" />
        </g>
      </g>
      <rect x="30" y="16" width="260" height="4" rx="2" fill="#706458" />
      <rect x="32" y="160" width="256" height="6" rx="2" class="window-sill" />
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
  height: 188px;
  border-radius: var(--radius-md);
  background: linear-gradient(180deg, var(--color-surface) 0%, var(--color-bg-subtle) 100%);
  border: 1px solid var(--color-border);
  overflow: hidden;
}

.window-frame {
  fill: var(--color-surface);
  stroke: var(--color-border-control);
}

.window-sill {
  fill: var(--color-border-control);
}

.hw-stage[data-moving] {
  border-color: var(--color-accent);
}

.hw-stage svg {
  width: 100%;
  height: 100%;
  display: block;
}

.drape-wing {
  transform-box: view-box;
}

.drape-left {
  transform-origin: 44px 0;
}

.drape-right {
  transform-origin: 276px 0;
}

.cover-sunbeam {
  transition: opacity var(--duration-base) var(--ease-out);
}

@media (prefers-reduced-motion: no-preference) {
  .hw-stage:not([data-dragging]) .drape-wing {
    transition: transform var(--duration-base) var(--ease-out);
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
