<script setup lang="ts">
import { computed } from 'vue';
import { mdiPower } from '@mdi/js';
import type { LightDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import TickSlider from '@/components/controls/TickSlider.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import DeviceVisualStage from '@/components/stages/DeviceVisualStage.vue';
import { useDevicesStore } from '@/stores/devices';
import {
  effectiveDisplayType,
  formatVisualStatus,
  formatVisualToggleLabel,
  resolveColorTempRange,
} from '@/utils/deviceMeta';

const props = defineProps<{
  device: LightDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();

const visualType = computed(() => effectiveDisplayType(props.device));
const canBrightness = computed(() => props.device.actions.includes('set_brightness'));
const canColorTemp = computed(
  () =>
    props.device.actions.includes('set_color_temp') &&
    props.device.color_modes.includes('color_temp'),
);
const canColorRgb = computed(
  () =>
    props.device.actions.includes('turn_on') &&
    props.device.color_modes.some((m) => ['hs', 'rgb', 'rgbw', 'rgbww', 'xy'].includes(m)),
);
const canPowerToggle = computed(() =>
  props.device.actions.some((a) => a === 'toggle' || a === 'turn_on' || a === 'turn_off'),
);
const heroReadout = computed(() => {
  if (canBrightness.value) {
    return props.device.on ? `${props.device.brightness ?? 100}%` : '已关闭';
  }
  return formatVisualStatus(visualType.value, props.device.on, props.offline);
});
const heroSub = computed(() =>
  props.device.on && canColorTemp.value ? `色温 ${activeCt.value}K` : '',
);

const ctRange = computed(() => resolveColorTempRange(props.device));
const activeCt = computed(() => {
  const [minCt, maxCt] = ctRange.value;
  const val = props.device.color_temp_k ?? 3400;
  return Math.max(minCt, Math.min(maxCt, val));
});

const displayBrightness = computed(() => (props.device.on ? (props.device.brightness ?? 100) : 0));

const briPresets = [
  { label: '夜灯 10%', value: 10 },
  { label: '阅读 60%', value: 60 },
  { label: '全亮 100%', value: 100 },
];

const ctPresets = computed(() => {
  const [minCt, maxCt] = ctRange.value;
  const raw = [
    { label: '暖光 2700K', value: 2700 },
    { label: '中性 4000K', value: 4000 },
    { label: '冷白 6000K', value: 6000 },
  ];
  return raw.filter((p) => p.value >= minCt && p.value <= maxCt);
});

const colorSwatches: Array<{ label: string; rgb: [number, number, number] }> = [
  { label: '暖陶橙', rgb: [232, 93, 42] },
  { label: '琥珀黄', rgb: [242, 168, 67] },
  { label: '柔光白', rgb: [248, 236, 218] },
  { label: '晴空蓝', rgb: [118, 194, 224] },
  { label: '青苔绿', rgb: [110, 198, 152] },
  { label: '暮夜紫', rgb: [168, 134, 226] },
];

function handleBrightnessPreview(val: number | [number, number]): void {
  const pct = Array.isArray(val) ? val[0] : val;
  devicesStore.previewDragState(props.device.alias, {
    on: pct > 0,
    brightness: pct > 0 ? pct : null,
  });
}

function handleBrightnessSend(val: number | [number, number]): void {
  const pct = Math.round(Array.isArray(val) ? val[0] : val);
  void devicesStore.dispatchAction(props.device.alias, 'set_brightness', { brightness: pct });
}

function handleCtPreview(val: number | [number, number]): void {
  const ct = Array.isArray(val) ? val[0] : val;
  devicesStore.previewDragState(props.device.alias, {
    on: true,
    color_temp_k: ct,
  });
}

function handleCtSend(val: number | [number, number]): void {
  const ct = Math.round(Array.isArray(val) ? val[0] : val);
  void devicesStore.dispatchAction(props.device.alias, 'set_color_temp', { color_temp_k: ct });
}

function sameRgb(a: [number, number, number] | null, b: [number, number, number]): boolean {
  return Boolean(a && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
}
</script>

<template>
  <div class="detail-layout">
    <section class="hero-card" aria-label="设备状态与主控">
      <DeviceVisualStage :device="device" :offline="offline" />
      <div class="hero-info">
        <p class="hero-readout tabular-nums">{{ heroReadout }}</p>
        <p v-if="heroSub" class="hero-sub tabular-nums">{{ heroSub }}</p>
        <button
          v-if="canPowerToggle"
          type="button"
          class="primary-toggle hero-power-btn"
          :data-on="device.on || undefined"
          :disabled="offline"
          @click="devicesStore.toggleDevicePower(device.alias)"
        >
          <MdiIcon :path="mdiPower" :size="18" />
          <span>{{ formatVisualToggleLabel(visualType, device.on) }}</span>
        </button>
      </div>
    </section>

    <div class="detail-controls-col">
      <TickSlider
        v-if="canBrightness"
        :model-value="displayBrightness"
        label="亮度调节"
        :display-value="`${displayBrightness}%`"
        :min="0"
        :max="100"
        :step="1"
        min-label="0%"
        max-label="100%"
        :disabled="offline"
        @drag-start="devicesStore.beginDrag(device.alias)"
        @preview="handleBrightnessPreview"
        @send="handleBrightnessSend"
        @drag-end="devicesStore.endDrag(device.alias)"
      />

      <div v-if="canBrightness" class="preset-grid" role="group" aria-label="亮度预设">
        <button
          v-for="preset in briPresets"
          :key="preset.value"
          type="button"
          class="preset-btn"
          :aria-pressed="device.on && device.brightness === preset.value"
          :disabled="offline"
          @click="
            devicesStore.dispatchAction(device.alias, 'set_brightness', {
              brightness: preset.value,
            })
          "
        >
          {{ preset.label }}
        </button>
      </div>

      <TickSlider
        v-if="canColorTemp"
        :model-value="activeCt"
        label="色温"
        :display-value="`${activeCt}K`"
        :min="ctRange[0]"
        :max="ctRange[1]"
        :step="100"
        track-variant="color-temp"
        :disabled="offline"
        @drag-start="devicesStore.beginDrag(device.alias)"
        @preview="handleCtPreview"
        @send="handleCtSend"
        @drag-end="devicesStore.endDrag(device.alias)"
      />

      <div
        v-if="canColorTemp && ctPresets.length"
        class="preset-grid"
        role="group"
        aria-label="色温预设"
      >
        <button
          v-for="preset in ctPresets"
          :key="preset.value"
          type="button"
          class="preset-btn"
          :aria-pressed="device.on && Math.abs(activeCt - preset.value) <= 100"
          :disabled="offline"
          @click="
            devicesStore.dispatchAction(device.alias, 'set_color_temp', {
              color_temp_k: preset.value,
            })
          "
        >
          {{ preset.label }}
        </button>
      </div>

      <section v-if="canColorRgb" class="color-box" aria-label="彩色氛围">
        <h2 class="sub-heading">色彩</h2>
        <div class="swatch-row">
          <button
            v-for="swatch in colorSwatches"
            :key="swatch.label"
            type="button"
            class="swatch-btn"
            :aria-label="swatch.label"
            :aria-pressed="sameRgb(device.rgb, swatch.rgb)"
            :disabled="offline"
            :style="{ backgroundColor: `rgb(${swatch.rgb.join(',')})` }"
            @click="
              devicesStore.dispatchAction(device.alias, 'turn_on', {
                rgb: swatch.rgb,
              })
            "
          />
        </div>
      </section>

      <WeeklyScheduleCard :device-alias="device.alias" />
    </div>
  </div>
</template>

<style scoped>
.detail-layout,
.detail-controls-col {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.hero-card {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--space-4);
  padding: 14px;
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-tile-active);
}

@media (min-width: 640px) {
  .hero-card {
    grid-template-columns: 272px minmax(0, 1fr);
    align-items: center;
  }
}

.hero-info {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: 0 var(--space-1);
}

.hero-readout {
  text-align: center;
  font-size: clamp(1.5rem, 1rem + 2.5vw, 2.25rem);
  font-weight: 600;
  line-height: 1.1;
}

.hero-sub {
  margin-top: calc(-1 * var(--space-2));
  text-align: center;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

@media (min-width: 640px) {
  .hero-readout,
  .hero-sub {
    text-align: left;
  }
}

.hero-power-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  min-height: max(46px, var(--touch-min));
  padding: 0 var(--space-5);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out);
}

.hero-power-btn > span {
  text-box: trim-both cap alphabetic;
}

.hero-power-btn[data-on] {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent-ink);
}

.primary-toggle:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.preset-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.preset-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.preset-btn[aria-pressed='true'] {
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
  color: var(--color-accent-text);
  font-weight: 600;
}

.preset-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.color-box {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

.sub-heading {
  font-size: var(--text-sm);
  font-weight: 600;
  margin-bottom: 10px;
}

.swatch-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.swatch-btn {
  width: var(--touch-min);
  height: var(--touch-min);
  border-radius: var(--radius-pill);
  border: 2px solid var(--color-surface);
  box-shadow: 0 0 0 1px var(--color-border-control);
}

.swatch-btn[aria-pressed='true'] {
  box-shadow:
    0 0 0 2px var(--color-bg),
    0 0 0 4px var(--color-accent);
}
</style>
