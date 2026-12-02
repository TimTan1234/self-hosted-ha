<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ClimateDevice } from '@/api/types';
import TickSlider from '@/components/controls/TickSlider.vue';
import ClimateStage from '@/components/stages/ClimateStage.vue';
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
const mockTimer = ref('关闭');
const timerOptions = ['关闭', '1 小时后', '23:00', '01:00'];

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
  const span = maxTemp.value - minTemp.value;
  return Array.from({ length: count }, (_, i) => {
    const ratio = i / (count - 1);
    const angle = ((-210 + ratio * 240) * Math.PI) / 180;
    const r1 = 88;
    const r2 = i % 2 === 0 ? 104 : 98;
    const x1 = 120 + r1 * Math.cos(angle);
    const y1 = 118 + r1 * Math.sin(angle);
    const x2 = 120 + r2 * Math.cos(angle);
    const y2 = 118 + r2 * Math.sin(angle);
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

const subStatus = computed(() => {
  const cur =
    typeof props.device.current_temp === 'number' && Number.isFinite(props.device.current_temp)
      ? `${props.device.current_temp.toFixed(1)}°C`
      : '--';
  const act = formatHvacAction(props.device.hvac_action) || formatHvacMode(props.device.mode);
  return `当前室温 ${cur} · ${act}`;
});
</script>

<template>
  <div class="detail-layout" :style="climateAccentStyle">
    <div class="detail-visual-col">
      <ClimateStage
        :mode="device.mode"
        :fan-mode="device.fan_mode"
        :current-temp="device.current_temp"
        :target-temp="device.target_temp"
        :hvac-action="device.hvac_action"
      />

      <div class="dial-wrap">
        <svg class="dial-svg" viewBox="0 0 240 156" aria-hidden="true">
          <line
            v-for="(tick, idx) in dialTicks"
            :key="idx"
            class="dial-tick"
            :x1="tick.x1"
            :y1="tick.y1"
            :x2="tick.x2"
            :y2="tick.y2"
            :data-lit="tick.lit ? 'true' : 'false'"
            :data-mode="device.mode || 'off'"
          />
        </svg>
        <div class="dial-center">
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
            <span class="hero-readout tabular-nums">{{ formatClimateTarget(device) }}</span>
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
          <span v-else class="hero-readout tabular-nums">{{ formatClimateTarget(device) }}</span>
          <p class="dial-sub tabular-nums">{{ subStatus }}</p>
        </div>
      </div>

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

    <div class="detail-controls-col">
      <section v-if="canMode && device.modes.length" class="group-box" aria-label="运行模式">
        <h2 class="sub-heading">运行模式</h2>
        <div class="seg-row">
          <button
            v-for="mode in device.modes"
            :key="mode"
            type="button"
            class="seg-pill"
            :aria-pressed="device.mode === mode"
            :disabled="offline"
            @click="devicesStore.dispatchAction(device.alias, 'set_mode', { mode })"
          >
            {{ formatHvacMode(mode) }}
          </button>
        </div>
      </section>

      <section v-if="canFanMode" class="group-box" aria-label="风速档位">
        <h2 class="sub-heading">风速档位</h2>
        <div class="seg-row">
          <button
            v-for="fan in device.fan_modes"
            :key="fan"
            type="button"
            class="seg-pill"
            :aria-pressed="device.fan_mode === fan"
            :disabled="offline"
            @click="devicesStore.dispatchAction(device.alias, 'set_fan_mode', { fan_mode: fan })"
          >
            {{ formatFanMode(fan) }}
          </button>
        </div>
      </section>

      <section class="group-box">
        <header class="mock-head">
          <h2 class="sub-heading" style="margin: 0">定时关机</h2>
          <span class="mock-tag">模拟数据 · 后端待扩</span>
        </header>
        <div class="seg-row" style="margin-bottom: 0">
          <button
            v-for="opt in timerOptions"
            :key="opt"
            type="button"
            class="seg-pill"
            :data-neutral-selected="opt === '关闭' ? 'true' : undefined"
            :aria-pressed="mockTimer === opt"
            @click="mockTimer = opt"
          >
            {{ opt }}
          </button>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.detail-layout {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--space-5);
}

@media (min-width: 900px) {
  .detail-layout {
    grid-template-columns: 1.05fr 1fr;
    align-items: start;
  }
}

.detail-visual-col,
.detail-controls-col {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.dial-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: var(--space-2);
}

.dial-svg {
  width: 240px;
  height: 156px;
  overflow: visible;
}

.dial-tick {
  stroke: var(--color-border-control);
  stroke-width: 2.5;
  stroke-linecap: round;
  transition:
    stroke var(--duration-base) var(--ease-out),
    stroke-width var(--duration-fast) var(--ease-out);
}

.dial-tick[data-lit='true'] {
  stroke: var(--climate-accent, var(--color-accent));
  stroke-width: 3.2;
}

.dial-center {
  margin-top: 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

@media (prefers-reduced-motion: reduce) {
  .dial-tick {
    transition: none;
  }
}

.detail-visual-col :deep(.tick-slider-box:not([data-disabled])) {
  --color-accent: var(--climate-accent, var(--color-accent));
}

.detail-visual-col :deep(.tick-slider-box:not([data-disabled]) .warm-slider-thumb:has(:focus-visible)) {
  box-shadow:
    0 0 0 2px var(--color-surface),
    0 0 0 4px var(--climate-accent, var(--color-accent));
}

.dial-stepper-row {
  display: flex;
  align-items: center;
  gap: var(--space-4);
}

.step-circle {
  width: var(--touch-min);
  height: var(--touch-min);
  border-radius: 50%;
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  font-size: 1.25rem;
  font-weight: 600;
}

.step-circle:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.hero-readout {
  font-size: var(--text-2xl);
  font-weight: 600;
  line-height: 1.1;
}

.dial-sub {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.group-box {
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

.mock-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.mock-tag {
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  border: 1px dashed var(--color-border-control);
  color: var(--color-ink-subtle);
  font-size: 11px;
}

.seg-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.seg-pill {
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  font-size: var(--text-sm);
  font-weight: 500;
}

.seg-pill[aria-pressed='true'] {
  background: var(--climate-accent, var(--color-accent));
  color: var(--color-accent-ink);
  border-color: var(--climate-accent, var(--color-accent));
  font-weight: 600;
}

.seg-pill[data-neutral-selected='true'][aria-pressed='true'] {
  background: var(--color-surface-active);
  color: var(--color-ink);
  border-color: var(--color-border-control);
}

.seg-pill:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
