<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { kelvinToRgb, mixRgb, perceptualLum, rgbStr } from '@/utils/colorTemp';

const props = withDefaults(
  defineProps<{
    on: boolean;
    brightness: number | null;
    colorTempK: number | null;
    rgb?: [number, number, number] | null;
    fixture?: 'ceiling' | 'bedside';
    allowPreviewToggle?: boolean;
  }>(),
  {
    rgb: null,
    fixture: 'ceiling',
    allowPreviewToggle: false,
  },
);

const uid = useId();
const localFixture = ref<'ceiling' | 'bedside'>(props.fixture);

watch(
  () => props.fixture,
  (next) => {
    localFixture.value = next;
  },
);

const lum = computed(() => perceptualLum(props.on, props.brightness));
const rgb = computed(() => {
  if (props.rgb && props.rgb.length === 3) {
    return { r: props.rgb[0], g: props.rgb[1], b: props.rgb[2] };
  }
  return kelvinToRgb(props.colorTempK);
});
const hotCore = computed(() =>
  mixRgb(rgb.value, { r: 255, g: 252, b: 245 }, 0.35 + lum.value * 0.45),
);
const activeCore = computed(() => {
  const offCore = { r: 58, g: 52, b: 47 };
  return mixRgb(offCore, hotCore.value, lum.value > 0 ? 0.25 + lum.value * 0.75 : 0);
});

const wallS0Opacity = computed(() => (lum.value * 0.62).toFixed(3));
const wallS1Opacity = computed(() => (lum.value * 0.2).toFixed(3));
const coneS0Opacity = computed(() => (lum.value * 0.68).toFixed(3));
const coneS1Opacity = computed(() => (lum.value * 0.26).toFixed(3));
const floorOpacity = computed(() => (lum.value * 0.32).toFixed(3));
const rimOpacity = computed(() => (0.15 + lum.value * 0.72).toFixed(2));
const coreS0Opacity = computed(() => (0.25 + lum.value * 0.75).toFixed(2));
const coreS1Opacity = computed(() => (0.2 + lum.value * 0.75).toFixed(2));
const coreS2Opacity = computed(() => (0.18 + lum.value * 0.72).toFixed(2));

const caption = computed(() => {
  if (!props.on) return '已关闭';
  const fixtureLabel = localFixture.value === 'bedside' ? '床头台灯' : '吸顶灯盘';
  if (props.rgb && props.rgb.length === 3) return `${fixtureLabel} · 彩光模式`;
  if (props.colorTempK !== null) return `${fixtureLabel} · ${Math.round(props.colorTempK)} K`;
  return fixtureLabel;
});
</script>

<template>
  <div class="hw-stage hw-stage-light">
    <div v-if="allowPreviewToggle" class="hw-fixture-switch" role="group" aria-label="灯具模型外形">
      <button
        type="button"
        class="hw-fix-btn"
        :aria-pressed="localFixture === 'ceiling'"
        @click="localFixture = 'ceiling'"
      >
        吸顶灯盘
      </button>
      <button
        type="button"
        class="hw-fix-btn"
        :aria-pressed="localFixture === 'bedside'"
        @click="localFixture = 'bedside'"
      >
        床头台灯
      </button>
    </div>

    <svg v-if="localFixture === 'bedside'" viewBox="0 0 320 190" aria-hidden="true">
      <defs>
        <radialGradient :id="`${uid}-wall`" cx="50%" cy="46%" r="54%">
          <stop offset="0%" :stop-color="rgbStr(rgb)" :stop-opacity="wallS0Opacity" />
          <stop offset="52%" :stop-color="rgbStr(rgb)" :stop-opacity="wallS1Opacity" />
          <stop offset="100%" stop-color="rgb(20,18,16)" stop-opacity="0" />
        </radialGradient>
        <radialGradient :id="`${uid}-dome`" cx="50%" cy="65%" r="65%">
          <stop
            offset="0%"
            :stop-color="on ? rgbStr(hotCore) : '#4a433c'"
            :stop-opacity="coreS0Opacity"
          />
          <stop
            offset="68%"
            :stop-color="on ? rgbStr(rgb) : '#38322c'"
            :stop-opacity="coreS1Opacity"
          />
          <stop
            offset="100%"
            :stop-color="on ? rgbStr(rgb) : '#2d2824'"
            :stop-opacity="coreS2Opacity"
          />
        </radialGradient>
      </defs>
      <ellipse
        cx="160"
        cy="96"
        rx="138"
        ry="86"
        :fill="`url(#${uid}-wall)`"
        :opacity="on ? 1 : 0"
      />
      <ellipse cx="160" cy="166" rx="108" ry="14" :fill="rgbStr(rgb)" :opacity="floorOpacity" />
      <rect x="44" y="164" width="232" height="3" rx="1.5" fill="#3a332d" />
      <path d="M142 164 L148 118 L172 118 L178 164 Z" fill="#2a241f" stroke="#4d443b" stroke-width="1" />
      <path
        d="M149 118 L145 162 M171 118 L175 162"
        :stroke="on ? rgbStr(hotCore) : '#4d443b'"
        stroke-width="1.4"
        stroke-linecap="round"
        :opacity="rimOpacity"
      />
      <ellipse cx="160" cy="118" rx="46" ry="7" fill="#1e1916" opacity="0.85" />
      <path
        d="M106 116 C106 72, 128 52, 160 52 C192 52, 214 72, 214 116 Z"
        :fill="`url(#${uid}-dome)`"
        stroke="#62584d"
        stroke-width="1"
      />
      <path
        d="M114 114 C114 82, 130 62, 158 58"
        fill="none"
        stroke="rgba(255,255,255,0.28)"
        stroke-width="2"
        stroke-linecap="round"
      />
    </svg>

    <svg v-else viewBox="0 0 320 190" aria-hidden="true">
      <defs>
        <radialGradient :id="`${uid}-wall`" cx="50%" cy="22%" r="65%">
          <stop offset="0%" :stop-color="rgbStr(rgb)" :stop-opacity="wallS0Opacity" />
          <stop offset="58%" :stop-color="rgbStr(rgb)" :stop-opacity="wallS1Opacity" />
          <stop offset="100%" stop-color="rgb(20,18,16)" stop-opacity="0" />
        </radialGradient>
        <linearGradient :id="`${uid}-cone`" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" :stop-color="rgbStr(hotCore)" :stop-opacity="coneS0Opacity" />
          <stop offset="55%" :stop-color="rgbStr(rgb)" :stop-opacity="coneS1Opacity" />
          <stop offset="100%" :stop-color="rgbStr(rgb)" stop-opacity="0" />
        </linearGradient>
        <radialGradient :id="`${uid}-cone-feather`" cx="50%" cy="35%" r="54%">
          <stop offset="0%" stop-color="white" stop-opacity="1" />
          <stop offset="72%" stop-color="white" stop-opacity="0.72" />
          <stop offset="100%" stop-color="white" stop-opacity="0" />
        </radialGradient>
        <mask :id="`${uid}-cone-mask`">
          <rect x="44" y="42" width="232" height="140" :fill="`url(#${uid}-cone-feather)`" />
        </mask>
      </defs>
      <rect x="64" y="14" width="192" height="2" rx="1" fill="#322c27" />
      <ellipse
        cx="160"
        cy="70"
        rx="145"
        ry="74"
        :fill="`url(#${uid}-wall)`"
        :opacity="on ? 1 : 0"
      />
      <polygon
        points="112,44 208,44 274,178 46,178"
        :fill="`url(#${uid}-cone)`"
        :mask="`url(#${uid}-cone-mask)`"
        :opacity="on ? 1 : 0"
      />
      <ellipse cx="160" cy="174" rx="94" ry="11" :fill="rgbStr(rgb)" :opacity="floorOpacity" />
      <path
        d="M104 26 L216 26 L222 38 C222 41 218 44 212 44 L108 44 C102 44 98 41 98 38 Z"
        fill="#2a2520"
        stroke="#534a41"
        stroke-width="1"
      />
      <ellipse cx="160" cy="43" rx="52" ry="7.5" :fill="rgbStr(activeCore)" />
      <path
        d="M104 42 C122 46, 198 46, 216 42"
        fill="none"
        :stroke="on ? rgbStr(hotCore) : '#4d443b'"
        stroke-width="1.6"
        stroke-linecap="round"
        :opacity="rimOpacity"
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
  height: 204px;
  border-radius: var(--radius-md);
  background: radial-gradient(circle at 50% 24%, #24201c 0%, #141210 100%);
  border: 1px solid #2e2924;
  overflow: hidden;
}

.hw-stage svg {
  width: 100%;
  height: 100%;
  display: block;
}

.hw-fixture-switch {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 2;
  display: inline-flex;
  gap: 2px;
  padding: 3px;
  border-radius: var(--radius-pill);
  background: rgba(16, 14, 12, 0.8);
  border: 1px solid rgba(255, 255, 255, 0.14);
}

.hw-fix-btn {
  min-height: var(--touch-min);
  padding: 2px 12px;
  border: none;
  border-radius: var(--radius-pill);
  background: transparent;
  font-size: 12px;
  font-weight: 500;
  color: #c8bfb2;
}

.hw-fix-btn[aria-pressed='true'] {
  background: #f5f0e8;
  color: #151311;
  font-weight: 600;
}

.hw-stage-caption {
  position: absolute;
  left: 12px;
  bottom: 10px;
  z-index: 2;
  font-size: 11px;
  color: #e5ddd2;
  background: rgba(16, 14, 12, 0.68);
  padding: 3px 9px;
  border-radius: var(--radius-pill);
}
</style>
