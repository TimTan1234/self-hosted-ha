<script setup lang="ts">
import { computed } from 'vue';
import {
  mdiAutorenew,
  mdiFan,
  mdiPower,
  mdiSnowflake,
  mdiThermometerAuto,
  mdiWaterPercent,
  mdiWhiteBalanceSunny,
} from '@mdi/js';
import type { ClimateDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import TickSlider from '@/components/controls/TickSlider.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import DeviceVisualStage from '@/components/stages/DeviceVisualStage.vue';
import { useDevicesStore } from '@/stores/devices';
import {
  formatClimateTarget,
  formatFanMode,
  formatHvacAction,
  formatHvacMode,
  resolveTempRange,
} from '@/utils/deviceMeta';

const props = defineProps<{
  device: ClimateDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();

const bounds = computed(() => resolveTempRange(props.device));
const minTemp = computed(() => bounds.value[0]);
const maxTemp = computed(() => bounds.value[1]);

const canMode = computed(() => props.device.actions.includes('set_mode'));
const canFanMode = computed(
  () => props.device.actions.includes('set_fan_mode') && props.device.fan_modes.length > 0,
);
const isRangeMode = computed(
  () =>
    props.device.mode === 'heat_cool' &&
    props.device.actions.includes('set_target_temp_range'),
);
const canSingleTemp = computed(
  () => !isRangeMode.value && props.device.actions.includes('set_target_temp'),
);

const isOn = computed(() => Boolean(props.device.mode && props.device.mode !== 'off'));

const climateAccentStyle = computed(() => {
  if (props.device.mode === 'cool') {
    return { '--climate-accent': 'var(--color-cool)', '--climate-accent-soft': 'var(--color-cool-soft)' };
  }
  if (props.device.mode === 'heat') {
    return { '--climate-accent': 'var(--color-warm)', '--climate-accent-soft': 'var(--color-warm-soft)' };
  }
  return { '--climate-accent': 'var(--color-accent)', '--climate-accent-soft': 'var(--color-accent-soft)' };
});

const singleTemp = computed(() => {
  const val = props.device.target_temp ?? Math.round((minTemp.value + maxTemp.value) / 2);
  return Math.max(minTemp.value, Math.min(maxTemp.value, val));
});

const rangeTemp = computed<[number, number]>(() => {
  const low = props.device.target_temp_low ?? minTemp.value + 2;
  const high = props.device.target_temp_high ?? maxTemp.value - 2;
  const clampedLow = Math.max(minTemp.value, Math.min(maxTemp.value - 1, low));
  const clampedHigh = Math.max(clampedLow + 1, Math.min(maxTemp.value, high));
  return [clampedLow, clampedHigh];
});

const dialTicks = computed(() => {
  const count = 29;
  const span = Math.max(0.5, maxTemp.value - minTemp.value);
  return Array.from({ length: count }, (_, i) => {
    const ratio = i / (count - 1);
    const angle = ((-225 + ratio * 270) * Math.PI) / 180;
    const r1 = 96;
    const r2 = i % 2 === 0 ? 108 : 103;
    const x1 = 120 + r1 * Math.cos(angle);
    const y1 = 120 + r1 * Math.sin(angle);
    const x2 = 120 + r2 * Math.cos(angle);
    const y2 = 120 + r2 * Math.sin(angle);
    const tickTemp = minTemp.value + ratio * span;
    let lit = false;
    if (isOn.value) {
      if (isRangeMode.value) {
        lit = tickTemp >= rangeTemp.value[0] && tickTemp <= rangeTemp.value[1];
      } else {
        lit = tickTemp <= singleTemp.value;
      }
    }
    return {
      x1: x1.toFixed(1),
      y1: y1.toFixed(1),
      x2: x2.toFixed(1),
      y2: y2.toFixed(1),
      lit,
    };
  });
});

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const start = polarToCartesian(cx, cy, r, startDeg);
  const end = polarToCartesian(cx, cy, r, endDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

const dialTrackPath = describeArc(120, 120, 82, -225, 45);

const dialProgress = computed(() => {
  const span = Math.max(0.5, maxTemp.value - minTemp.value);
  if (!isOn.value) {
    return { path: '', thumb: null as { x: string; y: string } | null };
  }
  const startRatio = isRangeMode.value ? (rangeTemp.value[0] - minTemp.value) / span : 0;
  const endRatio = isRangeMode.value
    ? (rangeTemp.value[1] - minTemp.value) / span
    : (singleTemp.value - minTemp.value) / span;
  const clampedStart = Math.max(0, Math.min(1, startRatio));
  const clampedEnd = Math.max(clampedStart + 0.02, Math.min(1, endRatio));
  const startDeg = -225 + clampedStart * 270;
  const endDeg = -225 + clampedEnd * 270;
  const pt = polarToCartesian(120, 120, 82, endDeg);
  return {
    path: describeArc(120, 120, 82, startDeg, endDeg),
    thumb: { x: pt.x.toFixed(2), y: pt.y.toFixed(2) },
  };
});

function modeIcon(mode: string): string {
  switch (mode) {
    case 'cool':
      return mdiSnowflake;
    case 'heat':
      return mdiWhiteBalanceSunny;
    case 'fan_only':
      return mdiFan;
    case 'dry':
      return mdiWaterPercent;
    case 'auto':
      return mdiAutorenew;
    case 'heat_cool':
      return mdiThermometerAuto;
    default:
      return mdiPower;
  }
}

function stepSingleTemp(delta: number): void {
  const next = Number(
    Math.max(minTemp.value, Math.min(maxTemp.value, singleTemp.value + delta)).toFixed(1),
  );
  void devicesStore.dispatchAction(props.device.alias, 'set_target_temp', { temperature: next });
}

function handleSinglePreview(val: number | [number, number]): void {
  const temp = Array.isArray(val) ? val[0] : val;
  devicesStore.previewDragState(props.device.alias, { target_temp: temp });
}

function handleSingleSend(val: number | [number, number]): void {
  const temp = Array.isArray(val) ? val[0] : val;
  void devicesStore.dispatchAction(props.device.alias, 'set_target_temp', { temperature: temp });
}

function handleRangePreview(val: number | [number, number]): void {
  if (!Array.isArray(val)) return;
  devicesStore.previewDragState(props.device.alias, {
    target_temp_low: val[0],
    target_temp_high: val[1],
  });
}

function handleRangeSend(val: number | [number, number]): void {
  if (!Array.isArray(val)) return;
  void devicesStore.dispatchAction(props.device.alias, 'set_target_temp_range', {
    target_temp_low: val[0],
    target_temp_high: val[1],
  });
}

const actionLabel = computed(
  () => formatHvacAction(props.device.hvac_action) || formatHvacMode(props.device.mode),
);

const currentTempText = computed(() =>
  typeof props.device.current_temp === 'number' && Number.isFinite(props.device.current_temp)
    ? `${props.device.current_temp.toFixed(1)}°C`
    : '--',
);
</script>

<template>
  <div class="detail-layout" :style="climateAccentStyle">
    <div class="climate-split">
      <section class="dial-stage-card" aria-label="设备状态与温控表盘">
        <DeviceVisualStage v-if="device.display_as" :device="device" :offline="offline" />

        <div class="dial-wrap">
          <svg class="dial-svg" viewBox="0 0 240 240" aria-hidden="true">
            <line
              v-for="(tick, idx) in dialTicks"
              :key="idx"
              class="dial-tick"
              :x1="tick.x1"
              :y1="tick.y1"
              :x2="tick.x2"
              :y2="tick.y2"
              :data-lit="tick.lit ? 'true' : 'false'"
            />
            <path class="dial-arc-track" :d="dialTrackPath" />
            <path v-if="dialProgress.path" class="dial-arc-fill" :d="dialProgress.path" />
            <g v-if="dialProgress.thumb">
              <circle
                class="dial-thumb-outer"
                :cx="dialProgress.thumb.x"
                :cy="dialProgress.thumb.y"
                r="11"
              />
              <circle
                class="dial-thumb-core"
                :cx="dialProgress.thumb.x"
                :cy="dialProgress.thumb.y"
                r="3.5"
              />
            </g>
          </svg>

          <div class="dial-face">
            <span class="dial-action-label" :data-active="isOn || undefined">{{ actionLabel }}</span>
            <span class="hero-readout tabular-nums">{{ formatClimateTarget(device) }}</span>
          </div>
        </div>

        <div v-if="canSingleTemp" class="dial-stepper-row">
          <button
            type="button"
            class="step-circle"
            aria-label="降低 0.5 度"
            :disabled="offline || singleTemp <= minTemp"
            @click="stepSingleTemp(-0.5)"
          >
            −
          </button>
          <button
            type="button"
            class="step-circle"
            aria-label="升高 0.5 度"
            :disabled="offline || singleTemp >= maxTemp"
            @click="stepSingleTemp(0.5)"
          >
            +
          </button>
        </div>

        <div class="stage-metrics">
          <div class="stage-metric">
            <span class="stage-metric-label">室内温度</span>
            <span class="stage-metric-val tabular-nums">{{ currentTempText }}</span>
          </div>
          <div class="stage-metric">
            <span class="stage-metric-label">运行状态</span>
            <span class="stage-metric-val">{{ actionLabel }}</span>
          </div>
          <div class="stage-metric">
            <span class="stage-metric-label">风速档位</span>
            <span class="stage-metric-val">
              {{ device.fan_mode ? formatFanMode(device.fan_mode) : '--' }}
            </span>
          </div>
        </div>
      </section>

      <div class="climate-controls-col">
        <section v-if="canMode && device.modes.length" class="group-box" aria-label="运行模式">
          <div class="group-head">
            <h2 class="sub-heading">运行模式</h2>
            <span class="group-current">{{ formatHvacMode(device.mode) }}</span>
          </div>
          <div class="mode-grid">
            <button
              v-for="mode in device.modes"
              :key="mode"
              type="button"
              class="mode-tile"
              :aria-pressed="device.mode === mode"
              :disabled="offline"
              @click="devicesStore.dispatchAction(device.alias, 'set_mode', { mode })"
            >
              <MdiIcon :path="modeIcon(mode)" :size="18" />
              <span>{{ formatHvacMode(mode) }}</span>
            </button>
          </div>
        </section>

        <section v-if="canFanMode" class="group-box" aria-label="风速档位">
          <div class="group-head">
            <h2 class="sub-heading">风速档位</h2>
            <span class="group-current">
              {{ device.fan_mode ? formatFanMode(device.fan_mode) : '--' }}
            </span>
          </div>
          <div class="fan-track">
            <button
              v-for="fan in device.fan_modes"
              :key="fan"
              type="button"
              class="fan-pill"
              :aria-pressed="device.fan_mode === fan"
              :disabled="offline"
              @click="devicesStore.dispatchAction(device.alias, 'set_fan_mode', { fan_mode: fan })"
            >
              {{ formatFanMode(fan) }}
            </button>
          </div>
        </section>

        <TickSlider
          v-if="canSingleTemp"
          :model-value="singleTemp"
          label="目标温度"
          :display-value="`${singleTemp.toFixed(1)}°C`"
          :min="minTemp"
          :max="maxTemp"
          :step="0.5"
          :min-label="`${minTemp}°`"
          :max-label="`${maxTemp}°`"
          :disabled="offline"
          @drag-start="devicesStore.beginDrag(device.alias)"
          @preview="handleSinglePreview"
          @send="handleSingleSend"
          @drag-end="devicesStore.endDrag(device.alias)"
        />

        <TickSlider
          v-else-if="isRangeMode"
          :model-value="rangeTemp"
          label="舒适温度区间"
          :display-value="`${rangeTemp[0]}–${rangeTemp[1]}°C`"
          :min="minTemp"
          :max="maxTemp"
          :step="0.5"
          :min-steps-between-thumbs="2"
          :thumb-labels="['最低温度', '最高温度']"
          :min-label="`${minTemp}°`"
          :max-label="`${maxTemp}°`"
          :disabled="offline"
          @drag-start="devicesStore.beginDrag(device.alias)"
          @preview="handleRangePreview"
          @send="handleRangeSend"
          @drag-end="devicesStore.endDrag(device.alias)"
        />
      </div>
    </div>

    <WeeklyScheduleCard :device-alias="device.alias" />
  </div>
</template>

<style scoped>
.detail-layout {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.climate-split {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--space-4);
  align-items: start;
}

@media (min-width: 820px) {
  .climate-split {
    grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
    gap: var(--space-5);
  }
}

.dial-stage-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-5) var(--space-4) var(--space-4);
  border-radius: var(--radius-lg);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

.dial-wrap {
  position: relative;
  width: 232px;
  height: 232px;
  display: grid;
  place-items: center;
}

.dial-svg {
  width: 100%;
  height: 100%;
  overflow: visible;
}

.dial-tick {
  stroke: color-mix(in srgb, var(--color-border-control) 48%, transparent);
  stroke-width: 1.8;
  stroke-linecap: round;
  transition: stroke var(--duration-base) var(--ease-out);
}

.dial-tick[data-lit='true'] {
  stroke: color-mix(in srgb, var(--climate-accent, var(--color-accent)) 60%, var(--color-border));
}

.dial-arc-track {
  fill: none;
  stroke: color-mix(in srgb, var(--color-border) 88%, var(--color-bg-subtle));
  stroke-width: 10;
  stroke-linecap: round;
}

.dial-arc-fill {
  fill: none;
  stroke: var(--climate-accent, var(--color-accent));
  stroke-width: 10;
  stroke-linecap: round;
}

.dial-thumb-outer {
  fill: var(--color-surface-active);
  filter: drop-shadow(0 2px 6px rgba(28, 25, 22, 0.22));
}

.dial-thumb-core {
  fill: var(--climate-accent, var(--color-accent));
}

.dial-face {
  position: absolute;
  width: 138px;
  height: 138px;
  border-radius: 50%;
  background: var(--color-surface-active);
  box-shadow: var(--shadow-tile-active);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  text-align: center;
  padding: 12px;
}

.dial-action-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--color-ink-subtle);
}

.dial-action-label[data-active] {
  color: var(--climate-accent, var(--color-accent));
}

.hero-readout {
  font-size: var(--text-2xl);
  font-weight: 700;
  line-height: 1.05;
  color: var(--color-ink);
}

.dial-stepper-row {
  display: flex;
  align-items: center;
  gap: var(--space-4);
}

.step-circle {
  display: inline-grid;
  place-items: center;
  width: 46px;
  height: 46px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid var(--color-border);
  background: var(--color-surface-active);
  color: var(--color-ink);
  font-size: var(--text-xl);
  font-weight: 500;
  line-height: 1;
  box-shadow: var(--shadow-control);
}

.step-circle:hover:not(:disabled) {
  border-color: var(--color-border-control);
}

.step-circle:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.stage-metrics {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-2);
  padding-top: var(--space-3);
  border-top: 1px solid var(--color-border);
  text-align: center;
}

.stage-metric {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.stage-metric-label {
  font-size: var(--text-xs);
  color: var(--color-ink-subtle);
}

.stage-metric-val {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-ink);
}

.climate-controls-col {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}

.group-box {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: 12px;
}

.sub-heading {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-ink);
}

.group-current {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--color-ink-muted);
}

.mode-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(66px, 1fr));
  gap: 8px;
}

.mode-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 62px;
  padding: 8px 6px;
  border-radius: var(--radius-sm);
  background: var(--color-surface-active);
  border: 1.5px solid transparent;
  color: var(--color-ink-muted);
  font-size: var(--text-xs);
  font-weight: 500;
  transition:
    border-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out),
    box-shadow var(--duration-fast) var(--ease-out);
}

.mode-tile[aria-pressed='true'] {
  border-color: var(--climate-accent, var(--color-accent));
  color: var(--climate-accent, var(--color-accent));
  font-weight: 600;
  box-shadow: var(--shadow-control);
}

.mode-tile:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.fan-track {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(56px, 1fr));
  gap: 4px;
  padding: 4px;
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--color-border) 42%, transparent);
}

.fan-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 10px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--color-ink-muted);
  font-size: var(--text-xs);
  font-weight: 500;
  line-height: 1.2;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out),
    box-shadow var(--duration-fast) var(--ease-out);
}

.fan-pill[aria-pressed='true'] {
  background: var(--color-surface-active);
  color: var(--color-ink);
  font-weight: 600;
  box-shadow: var(--shadow-control);
}

.fan-pill:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.detail-layout :deep(.tick-slider-box:not([data-disabled])) {
  --color-accent: var(--climate-accent, var(--color-accent));
}

.detail-layout :deep(.tick-slider-box:not([data-disabled]) .warm-slider-thumb:has(:focus-visible)) {
  box-shadow:
    0 0 0 2px var(--color-surface),
    0 0 0 4px var(--climate-accent, var(--color-accent));
}

@media (prefers-reduced-motion: reduce) {
  .dial-tick,
  .mode-tile,
  .fan-pill {
    transition: none;
  }
}
</style>
