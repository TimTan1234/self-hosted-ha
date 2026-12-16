<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { mdiChevronDown, mdiTuneVariant } from '@mdi/js';
import MdiIcon from '@/components/MdiIcon.vue';
import { kelvinToRgb, mixRgb, perceptualLum, rgbStr } from '@/utils/colorTemp';
import {
  getLightFixtureMeta,
  LIGHT_FIXTURES,
  type LightFixture,
} from '@/utils/lightFixture';

const props = withDefaults(
  defineProps<{
    on: boolean;
    offline?: boolean;
    brightness: number | null;
    colorTempK: number | null;
    rgb?: [number, number, number] | null;
    fixture?: LightFixture;
    selectable?: boolean;
    overridden?: boolean;
    allowPreviewToggle?: boolean;
  }>(),
  {
    rgb: null,
    fixture: 'ceiling',
    selectable: false,
    overridden: false,
    allowPreviewToggle: false,
  },
);

const emit = defineEmits<{
  selectFixture: [fixture: LightFixture];
  resetFixture: [];
}>();

const uid = useId();
const localFixture = ref<LightFixture>(props.fixture);
const pickerOpen = ref(false);

watch(
  () => props.fixture,
  (next) => {
    localFixture.value = next;
  },
);

const canSelect = computed(() => props.selectable || props.allowPreviewToggle);

function pickFixture(next: LightFixture): void {
  localFixture.value = next;
  emit('selectFixture', next);
  pickerOpen.value = false;
}

function handleResetFixture(): void {
  emit('resetFixture');
  pickerOpen.value = false;
}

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
const stripUp0Opacity = computed(() => (lum.value * 0.76).toFixed(3));
const stripUp1Opacity = computed(() => (lum.value * 0.28).toFixed(3));
const stripSpillOpacity = computed(() => (lum.value * 0.22).toFixed(3));
const diodeOpacity = computed(() => (props.on ? Math.max(0.45, 0.35 + lum.value * 0.65) : 0.22).toFixed(2));

const fixtureMeta = computed(() => getLightFixtureMeta(localFixture.value));

const caption = computed(() => {
  if (props.offline) return fixtureMeta.value.caption + ' · 离线';
  if (!props.on) return `${fixtureMeta.value.caption} · 已关闭`;
  if (props.rgb && props.rgb.length === 3) return `${fixtureMeta.value.caption} · 彩光模式`;
  if (props.colorTempK !== null) {
    return `${fixtureMeta.value.caption} · ${Math.round(props.colorTempK)}K`;
  }
  return fixtureMeta.value.caption;
});
</script>

<template>
  <div class="light-stage-wrap">
    <button
      v-if="canSelect"
      type="button"
      class="hw-model-btn"
      :aria-expanded="pickerOpen"
      :aria-label="fixtureMeta.label + '，更换灯具模型'"
      @click="pickerOpen = !pickerOpen"
    >
      <MdiIcon :path="mdiTuneVariant" :size="15" />
      <span>{{ fixtureMeta.label }}</span>
      <MdiIcon
        class="hw-model-chev"
        :data-open="pickerOpen || undefined"
        :path="mdiChevronDown"
        :size="16"
      />
    </button>

    <div class="hw-stage hw-stage-light" :data-fixture="localFixture">
      <!-- 床头台灯 (bedside) -->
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

      <!-- 屏幕挂灯 (monitor_bar) -->
      <svg v-else-if="localFixture === 'monitor_bar'" viewBox="0 0 320 190" aria-hidden="true">
        <defs>
          <radialGradient :id="`${uid}-wall`" cx="50%" cy="32%" r="60%">
            <stop offset="0%" :stop-color="rgbStr(rgb)" :stop-opacity="wallS0Opacity" />
            <stop offset="56%" :stop-color="rgbStr(rgb)" :stop-opacity="wallS1Opacity" />
            <stop offset="100%" stop-color="rgb(20,18,16)" stop-opacity="0" />
          </radialGradient>
          <linearGradient :id="`${uid}-cone`" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" :stop-color="rgbStr(hotCore)" :stop-opacity="coneS0Opacity" />
            <stop offset="58%" :stop-color="rgbStr(rgb)" :stop-opacity="coneS1Opacity" />
            <stop offset="100%" :stop-color="rgbStr(rgb)" stop-opacity="0" />
          </linearGradient>
          <radialGradient :id="`${uid}-cone-feather`" cx="50%" cy="42%" r="54%">
            <stop offset="0%" stop-color="white" stop-opacity="1" />
            <stop offset="70%" stop-color="white" stop-opacity="0.72" />
            <stop offset="100%" stop-color="white" stop-opacity="0" />
          </radialGradient>
          <mask :id="`${uid}-cone-mask`">
            <rect x="24" y="54" width="272" height="122" :fill="`url(#${uid}-cone-feather)`" />
          </mask>
        </defs>
        <!-- 桌面前缘 -->
        <rect x="36" y="166" width="248" height="3" rx="1.5" fill="#3a332d" />
        <!-- 挂灯背光晕 -->
        <ellipse
          cx="160"
          cy="62"
          rx="126"
          ry="48"
          :fill="`url(#${uid}-wall)`"
          :opacity="on ? 1 : 0"
        />
        <!-- 显示器面板（抗眩光屏幕在光束与桌面投射之上更真实） -->
        <polygon
          points="98,58 222,58 292,172 28,172"
          :fill="`url(#${uid}-cone)`"
          :mask="`url(#${uid}-cone-mask)`"
          :opacity="on ? 0.88 : 0"
        />
        <!-- 支架底座与颈部 -->
        <path d="M126 166 C128 159, 138 157, 160 157 C182 157, 192 159, 194 166 Z" fill="#2a241f" stroke="#4d443b" stroke-width="1" />
        <path d="M153 158 L156 142 L164 142 L167 158 Z" fill="#24201c" stroke="#463e36" stroke-width="1" />
        <rect x="70" y="54" width="180" height="88" rx="5" fill="#28231e" stroke="#534a41" stroke-width="1.2" />
        <rect x="76" y="60" width="168" height="75" rx="2.5" fill="#171412" />
        <path d="M84 68 L112 68 M84 74 L98 74" stroke="rgba(255,255,255,0.08)" stroke-width="1.4" stroke-linecap="round" />
        <!-- 桌面光斑与键盘剪影 -->
        <ellipse cx="160" cy="169" rx="112" ry="12" :fill="rgbStr(rgb)" :opacity="floorOpacity" />
        <rect x="118" y="162" width="84" height="4" rx="1.5" fill="#2d2823" stroke="#564d43" stroke-width="0.9" />
        <!-- 显示器顶部配重夹与铝合金灯管 -->
        <rect x="148" y="40" width="24" height="9" rx="2.5" fill="#2a241f" stroke="#574e45" stroke-width="1" />
        <rect x="98" y="44" width="124" height="10" rx="5" fill="#352f29" stroke="#685e53" stroke-width="1.1" />
        <rect x="103" y="52.5" width="114" height="3" rx="1.5" :fill="rgbStr(activeCore)" />
        <line
          x1="104"
          y1="54"
          x2="216"
          y2="54"
          :stroke="on ? rgbStr(hotCore) : '#4d443b'"
          stroke-width="1.5"
          stroke-linecap="round"
          :opacity="rimOpacity"
        />
      </svg>

      <!-- 氛围灯带 (strip) -->
      <svg v-else-if="localFixture === 'strip'" viewBox="0 0 320 190" aria-hidden="true">
        <defs>
          <linearGradient :id="`${uid}-strip-up`" x1="0%" y1="100%" x2="0%" y2="0%">
            <stop offset="0%" :stop-color="rgbStr(hotCore)" :stop-opacity="stripUp0Opacity" />
            <stop offset="48%" :stop-color="rgbStr(rgb)" :stop-opacity="stripUp1Opacity" />
            <stop offset="100%" :stop-color="rgbStr(rgb)" stop-opacity="0" />
          </linearGradient>
          <radialGradient :id="`${uid}-strip-feather`" cx="50%" cy="92%" r="50%">
            <stop offset="0%" stop-color="white" stop-opacity="1" />
            <stop offset="68%" stop-color="white" stop-opacity="0.6" />
            <stop offset="100%" stop-color="white" stop-opacity="0" />
          </radialGradient>
          <mask :id="`${uid}-strip-mask`">
            <rect x="8" y="12" width="304" height="104" :fill="`url(#${uid}-strip-feather)`" />
          </mask>
        </defs>
        <!-- 向上间接洗墙漫反射光效 -->
        <rect
          x="12"
          y="14"
          width="296"
          height="98"
          :fill="`url(#${uid}-strip-up)`"
          :mask="`url(#${uid}-strip-mask)`"
          :opacity="on ? 1 : 0"
        />
        <!-- 灯槽下方轻微漫溢 -->
        <ellipse
          cx="160"
          cy="132"
          rx="126"
          ry="20"
          :fill="rgbStr(rgb)"
          :opacity="stripSpillOpacity"
        />
        <!-- 建筑灯槽铝型材 -->
        <rect x="28" y="114" width="264" height="11" rx="3" fill="#25211d" stroke="#534a41" stroke-width="1.1" />
        <line x1="32" y1="125" x2="288" y2="125" stroke="#36302a" stroke-width="1" />
        <!-- 乳白硅胶匀光灯带 -->
        <rect
          x="38"
          y="108"
          width="244"
          height="6.5"
          rx="3"
          :fill="rgbStr(activeCore)"
          stroke="#61574c"
          stroke-width="0.9"
        />
        <!-- 贴片灯珠纹理（关闭态亦清晰可辨） -->
        <line
          x1="44"
          y1="111.2"
          x2="276"
          y2="111.2"
          :stroke="on ? rgbStr(hotCore) : '#6d6257'"
          stroke-width="2"
          stroke-linecap="round"
          stroke-dasharray="2 7"
          :opacity="diodeOpacity"
        />
      </svg>

      <!-- 餐桌吊灯 (pendant) -->
      <svg v-else-if="localFixture === 'pendant'" viewBox="0 0 320 190" aria-hidden="true">
        <defs>
          <radialGradient :id="`${uid}-wall`" cx="50%" cy="36%" r="58%">
            <stop offset="0%" :stop-color="rgbStr(rgb)" :stop-opacity="wallS0Opacity" />
            <stop offset="56%" :stop-color="rgbStr(rgb)" :stop-opacity="wallS1Opacity" />
            <stop offset="100%" stop-color="rgb(20,18,16)" stop-opacity="0" />
          </radialGradient>
          <linearGradient :id="`${uid}-cone`" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" :stop-color="rgbStr(hotCore)" :stop-opacity="coneS0Opacity" />
            <stop offset="56%" :stop-color="rgbStr(rgb)" :stop-opacity="coneS1Opacity" />
            <stop offset="100%" :stop-color="rgbStr(rgb)" stop-opacity="0" />
          </linearGradient>
          <radialGradient :id="`${uid}-cone-feather`" cx="50%" cy="40%" r="54%">
            <stop offset="0%" stop-color="white" stop-opacity="1" />
            <stop offset="72%" stop-color="white" stop-opacity="0.72" />
            <stop offset="100%" stop-color="white" stop-opacity="0" />
          </radialGradient>
          <mask :id="`${uid}-cone-mask`">
            <rect x="42" y="92" width="236" height="90" :fill="`url(#${uid}-cone-feather)`" />
          </mask>
        </defs>
        <rect x="64" y="12" width="192" height="2" rx="1" fill="#322c27" />
        <ellipse
          cx="160"
          cy="104"
          rx="132"
          ry="66"
          :fill="`url(#${uid}-wall)`"
          :opacity="on ? 1 : 0"
        />
        <polygon
          points="108,94 212,94 274,174 46,174"
          :fill="`url(#${uid}-cone)`"
          :mask="`url(#${uid}-cone-mask)`"
          :opacity="on ? 1 : 0"
        />
        <ellipse cx="160" cy="170" rx="92" ry="11" :fill="rgbStr(rgb)" :opacity="floorOpacity" />
        <rect x="44" y="168" width="232" height="2.5" rx="1.25" fill="#3a332d" />
        <!-- 吸顶底座与吊线 -->
        <rect x="142" y="12" width="36" height="5" rx="2" fill="#2d2722" stroke="#534a41" stroke-width="1" />
        <line x1="160" y1="17" x2="160" y2="56" stroke="#5a5047" stroke-width="2" />
        <rect x="152" y="54" width="16" height="8" rx="2" fill="#3b342d" stroke="#62584d" stroke-width="1" />
        <!-- 钟形金属灯罩 -->
        <path
          d="M104 95 C106 66, 128 59, 160 59 C192 59, 214 66, 216 95 Z"
          fill="#2a241f"
          stroke="#5c5247"
          stroke-width="1.1"
        />
        <ellipse cx="160" cy="95" rx="54" ry="8" :fill="rgbStr(activeCore)" />
        <ellipse
          cx="160"
          cy="94"
          rx="20"
          ry="5"
          :fill="on ? rgbStr(hotCore) : '#443d36'"
          :opacity="rimOpacity"
        />
      </svg>

      <!-- 落地灯 (floor) -->
      <svg v-else-if="localFixture === 'floor'" viewBox="0 0 320 190" aria-hidden="true">
        <defs>
          <radialGradient :id="`${uid}-wall`" cx="50%" cy="50%" r="54%">
            <stop offset="0%" :stop-color="rgbStr(rgb)" :stop-opacity="wallS0Opacity" />
            <stop offset="56%" :stop-color="rgbStr(rgb)" :stop-opacity="wallS1Opacity" />
            <stop offset="100%" stop-color="rgb(20,18,16)" stop-opacity="0" />
          </radialGradient>
        </defs>
        <ellipse
          cx="160"
          cy="94"
          rx="128"
          ry="78"
          :fill="`url(#${uid}-wall)`"
          :opacity="on ? 1 : 0"
        />
        <ellipse cx="160" cy="166" rx="84" ry="11" :fill="rgbStr(rgb)" :opacity="floorOpacity" />
        <rect x="44" y="166" width="232" height="3" rx="1.5" fill="#3a332d" />
        <!-- 底座与立柱 -->
        <ellipse cx="160" cy="164" rx="26" ry="5" fill="#2a241f" stroke="#534a41" stroke-width="1" />
        <rect x="157.5" y="34" width="5" height="130" rx="2.5" fill="#2d2722" stroke="#544b42" stroke-width="0.9" />
        <!-- 竖向柔光灯柱 -->
        <rect
          x="154"
          y="38"
          width="12"
          height="104"
          rx="6"
          :fill="rgbStr(activeCore)"
          stroke="#645a4e"
          stroke-width="1"
        />
        <line
          x1="160"
          y1="44"
          x2="160"
          y2="136"
          :stroke="on ? rgbStr(hotCore) : '#4d443b'"
          stroke-width="2"
          stroke-linecap="round"
          :opacity="rimOpacity"
        />
        <rect x="152" y="33" width="16" height="5" rx="2" fill="#352f29" stroke="#62584d" stroke-width="1" />
      </svg>

      <!-- 吸顶灯盘 (ceiling) -->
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
        <defs>
          <linearGradient :id="uid+'-rim'" x2="1" y2=".12">
            <stop stop-color="#61707b"/><stop offset=".35" stop-color="#ced8d9"/>
            <stop offset=".82" stop-color="#88979f"/><stop offset="1" stop-color="#536876"/>
          </linearGradient>
        </defs>
        <path d="M48 16H272" stroke="#8494a1" stroke-opacity=".48" stroke-width="2"/>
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
          d="M93 16H227L233 38Q233 47 160 49Q87 47 87 38Z"
          :fill="'url(#'+uid+'-rim)'"
        />
        <ellipse cx="160" cy="43" rx="67" ry="9" :fill="on ? rgbStr(activeCore) : '#95a0ab'" />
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

    <div
      v-if="canSelect && pickerOpen"
      class="hw-picker-tray"
      role="group"
      aria-label="选择灯具模型"
    >
      <button
        v-for="item in LIGHT_FIXTURES"
        :key="item.id"
        type="button"
        class="hw-picker-pill"
        :aria-pressed="localFixture === item.id"
        @click="pickFixture(item.id)"
      >
        {{ item.label }}
      </button>
      <button
        v-if="overridden"
        type="button"
        class="hw-picker-reset"
        @click="handleResetFixture"
      >
        恢复自动
      </button>
    </div>
  </div>
</template>

<style scoped>
.light-stage-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.hw-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 204px;
  border-radius: var(--radius-md);
  background: radial-gradient(circle at 50% 24%, #253441 0%, #0f151c 100%);
  border: 1px solid #34424d;
  overflow: hidden;
}

.hw-stage svg {
  width: 100%;
  height: 100%;
  display: block;
}

.hw-model-btn {
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  white-space: nowrap;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  background: rgba(16, 14, 12, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #e5ddd2;
  font-size: var(--text-xs);
  font-weight: 500;
  line-height: 1.2;
}

.hw-model-btn > span {
  text-box: trim-both cap alphabetic;
}

.hw-model-btn:hover {
  border-color: rgba(255, 255, 255, 0.34);
  color: #f5f0e8;
}

.hw-model-chev {
  transition: transform var(--duration-fast) var(--ease-out);
}

.hw-model-chev[data-open] {
  transform: rotate(180deg);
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
  background: rgba(16, 14, 12, 0.68);
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  text-box: trim-both cap alphabetic;
}

.hw-picker-tray {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

.hw-picker-pill,
.hw-picker-reset {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 500;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.hw-picker-pill[aria-pressed='true'] {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent-ink);
  font-weight: 600;
}

.hw-picker-reset {
  border-style: dashed;
  color: var(--color-ink-muted);
}

@media (prefers-reduced-motion: no-preference) {
  svg [opacity] { transition: opacity 160ms ease-out; }
  svg stop { transition: stop-color 160ms linear, stop-opacity 160ms ease-out; }
  svg [stroke] { transition: stroke 150ms linear; }
}

@media (prefers-reduced-motion: reduce) {
  .hw-model-chev {
    transition: none;
  }
}
</style>
