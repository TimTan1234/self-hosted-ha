<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import type { VehicleDevice } from '@/api/types';
import TickSlider from '@/components/controls/TickSlider.vue';
import { useDevicesStore } from '@/stores/devices';
import { formatVehicleCharging } from '@/utils/deviceMeta';

const props = defineProps<{
  device: VehicleDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();
const rememberedTarget = ref<number>(props.device.target_soc ?? 80);

watch(
  () => props.device.target_soc,
  (next) => {
    if (typeof next === 'number' && Number.isFinite(next)) {
      rememberedTarget.value = Math.max(50, Math.min(100, Math.round(next)));
    }
  },
);

const pending = computed(() => devicesStore.isDevicePending(props.device.alias));
const canSetTarget = computed(() => props.device.actions.includes('set_target_soc'));
const isUnlimited = computed(() => props.device.target_soc === null);

const socValue = computed(() =>
  typeof props.device.soc === 'number' && Number.isFinite(props.device.soc)
    ? Math.max(0, Math.min(100, Math.round(props.device.soc)))
    : null,
);

const CIRCLE_RADIUS = 72;
const CIRCUMFERENCE = 2 * Math.PI * CIRCLE_RADIUS;

const dashOffset = computed(() => {
  const ratio = socValue.value !== null ? socValue.value / 100 : 0;
  return Number((CIRCUMFERENCE * (1 - ratio)).toFixed(2));
});

const targetTickTransform = computed(() => {
  if (props.device.target_soc === null) return undefined;
  const clamped = Math.max(50, Math.min(100, props.device.target_soc));
  const deg = (clamped / 100) * 360 - 90;
  return `rotate(${deg} 100 100)`;
});

const sliderTarget = computed(() =>
  props.device.target_soc !== null
    ? Math.max(50, Math.min(100, Math.round(props.device.target_soc)))
    : rememberedTarget.value,
);

function toggleUnlimited(checked: boolean): void {
  const nextTarget = checked ? null : rememberedTarget.value;
  void devicesStore.dispatchAction(props.device.alias, 'set_target_soc', {
    target_soc: nextTarget,
  });
}

function handleTargetPreview(val: number | [number, number]): void {
  const target = Math.round(Array.isArray(val) ? val[0] : val);
  rememberedTarget.value = target;
  devicesStore.previewDragState(props.device.alias, { target_soc: target });
}

function handleTargetSend(val: number | [number, number]): void {
  const target = Math.round(Array.isArray(val) ? val[0] : val);
  rememberedTarget.value = target;
  void devicesStore.dispatchAction(props.device.alias, 'set_target_soc', {
    target_soc: target,
  });
}
</script>

<template>
  <div class="detail-layout">
    <section class="hero-card" aria-label="车辆电量与续航状态">
      <div class="soc-ring-box">
        <svg viewBox="0 0 200 200" class="soc-ring-svg" aria-hidden="true">
          <circle
            cx="100"
            cy="100"
            :r="CIRCLE_RADIUS"
            fill="none"
            stroke="#2e2924"
            stroke-width="14"
          />
          <circle
            cx="100"
            cy="100"
            :r="CIRCLE_RADIUS"
            fill="none"
            :stroke="offline ? '#6f655c' : device.charging === true ? '#4BB57D' : '#E85D2A'"
            stroke-width="14"
            stroke-linecap="round"
            :stroke-dasharray="CIRCUMFERENCE"
            :stroke-dashoffset="dashOffset"
            transform="rotate(-90 100 100)"
          />
          <line
            v-if="targetTickTransform"
            x1="164"
            y1="100"
            x2="180"
            y2="100"
            stroke="#F5F0E8"
            stroke-width="3"
            stroke-linecap="round"
            :transform="targetTickTransform"
          />
        </svg>
        <div class="soc-ring-center tabular-nums">
          <span class="soc-value">{{ socValue !== null ? `${socValue}%` : '—' }}</span>
          <span class="soc-caption">{{ formatVehicleCharging(device.charging) }}</span>
        </div>
      </div>

      <dl class="metric-grid tabular-nums">
        <div class="metric-card">
          <dt>续航里程</dt>
          <dd>{{ typeof device.range_km === 'number' ? `${Math.round(device.range_km)} km` : '—' }}</dd>
        </div>
        <div class="metric-card">
          <dt>充电状态</dt>
          <dd>{{ formatVehicleCharging(device.charging) }}</dd>
        </div>
        <div class="metric-card">
          <dt>目标电量</dt>
          <dd>{{ device.target_soc === null ? '不限制' : `${device.target_soc}%` }}</dd>
        </div>
      </dl>
    </section>

    <div v-if="canSetTarget" class="detail-controls-col">
      <div class="group-box switch-row">
        <label class="switch-label" for="vehicle-unlimited-switch">
          <span>
            <span class="switch-title">不限制目标电量</span>
            <span class="switch-hint">开启后车辆将持续充至 100% 满电</span>
          </span>
          <Switch
            id="vehicle-unlimited-switch"
            :checked="isUnlimited"
            :disabled="offline || pending"
            aria-label="不限制目标电量"
            class="sdk-switch"
            @checked-change="toggleUnlimited"
          >
            <SwitchThumb class="sdk-switch-thumb" />
          </Switch>
        </label>
      </div>

      <TickSlider
        :model-value="sliderTarget"
        label="目标电量上限"
        :display-value="isUnlimited ? '不限制' : `${sliderTarget}%`"
        :min="50"
        :max="100"
        :step="1"
        :ticks="11"
        min-label="50%"
        max-label="100%"
        :disabled="offline || pending || isUnlimited"
        @drag-start="devicesStore.beginDrag(device.alias)"
        @preview="handleTargetPreview"
        @send="handleTargetSend"
        @drag-end="devicesStore.endDrag(device.alias)"
      />

      <section class="group-box" aria-label="快捷目标电量">
        <h2 class="sub-heading">常用目标档位</h2>
        <div class="seg-row tabular-nums">
          <button
            v-for="pct in [60, 80, 90, 100]"
            :key="pct"
            type="button"
            class="seg-pill"
            :aria-pressed="device.target_soc === pct"
            :disabled="offline || pending"
            @click="handleTargetSend(pct)"
          >
            {{ pct }}%
          </button>
        </div>
      </section>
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
    grid-template-columns: 240px minmax(0, 1fr);
    align-items: center;
  }
}

.soc-ring-box {
  position: relative;
  display: grid;
  place-items: center;
  height: 210px;
  border-radius: var(--radius-md);
  background: linear-gradient(180deg, #1d1a17 0%, #151311 100%);
  border: 1px solid #2e2924;
}

.soc-ring-svg {
  width: 184px;
  height: 184px;
}

.soc-ring-center {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}

.soc-value {
  font-size: var(--text-2xl);
  font-weight: 600;
  color: #f5f0e8;
  line-height: 1.05;
}

.soc-caption {
  font-size: var(--text-xs);
  color: #b8aea1;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-3);
  margin: 0;
}

@media (min-width: 640px) {
  .metric-grid {
    grid-template-columns: 1fr;
    gap: var(--space-2);
  }
}

.metric-card {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

@media (min-width: 640px) {
  .metric-card {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-3);
  }

  .metric-card dd {
    margin-top: 0;
  }
}

.metric-card dt {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.metric-card dd {
  margin: 4px 0 0;
  font-size: var(--text-base);
  font-weight: 600;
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

.seg-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.seg-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.seg-pill[aria-pressed='true'] {
  background: var(--color-accent);
  color: var(--color-accent-ink);
  border-color: var(--color-accent);
  font-weight: 600;
}

.seg-pill:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.switch-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: var(--touch-min);
  cursor: pointer;
}

.switch-title {
  display: block;
  font-size: var(--text-sm);
  font-weight: 600;
}

.switch-hint {
  display: block;
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.switch-label :deep([data-slot='switch']) {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 48px;
  height: 28px;
  padding: 3px;
  flex-shrink: 0;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out);
}

.switch-label :deep([data-slot='switch'][data-checked]) {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

.switch-label :deep([data-slot='switch-thumb']) {
  display: block;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--color-ink);
  transition:
    transform var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}

.switch-label :deep([data-slot='switch'][data-checked] [data-slot='switch-thumb']) {
  transform: translateX(20px);
  background: var(--color-accent-ink);
}

.switch-label :deep([data-slot='switch'][data-disabled]) {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
