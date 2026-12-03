<script setup lang="ts">
import { computed } from 'vue';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import type { FanDevice } from '@/api/types';
import TickSlider from '@/components/controls/TickSlider.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import AirPurifierStage from '@/components/stages/AirPurifierStage.vue';
import FanStage from '@/components/stages/FanStage.vue';
import { useDevicesStore } from '@/stores/devices';
import { isAirPurifierDevice } from '@/utils/deviceMeta';

const props = defineProps<{
  device: FanDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();
const isPurifier = computed(() => isAirPurifierDevice(props.device));

const canSpeed = computed(() => props.device.actions.includes('set_percentage'));
const canPresets = computed(
  () => props.device.actions.includes('set_preset_mode') && props.device.preset_modes.length > 0,
);
const canOscillate = computed(
  () => props.device.actions.includes('oscillate') && props.device.oscillating !== null,
);
const canDirection = computed(() => props.device.actions.includes('set_direction'));

const speedStep = computed(() => {
  const s = props.device.percentage_step;
  return typeof s === 'number' && s > 0 ? s : 1;
});

const displayPct = computed(() => (props.device.on ? (props.device.percentage ?? 50) : 0));

function handleSpeedPreview(val: number | [number, number]): void {
  const pct = Math.round(Array.isArray(val) ? val[0] : val);
  devicesStore.previewDragState(props.device.alias, {
    on: pct > 0,
    percentage: pct,
  });
}

function handleSpeedSend(val: number | [number, number]): void {
  const pct = Math.round(Array.isArray(val) ? val[0] : val);
  void devicesStore.dispatchAction(props.device.alias, 'set_percentage', { percentage: pct });
}

function handleOscillateChange(checked: boolean): void {
  void devicesStore.dispatchAction(props.device.alias, 'oscillate', { oscillating: checked });
}
</script>

<template>
  <div class="detail-layout">
    <div class="detail-visual-col">
      <AirPurifierStage
        v-if="isPurifier"
        :on="device.on"
        :offline="offline"
        :percentage="device.percentage"
        :preset-mode="device.preset_mode"
      />
      <FanStage
        v-else
        :on="device.on"
        :percentage="device.percentage"
        :oscillating="device.oscillating"
        :direction="device.direction"
        :preset-mode="device.preset_mode"
      />
      <p class="hero-readout tabular-nums">
        {{ device.on ? `${device.percentage ?? 100}%` : '已关闭' }}
      </p>
    </div>

    <div class="detail-controls-col">
      <TickSlider
        v-if="canSpeed"
        :model-value="displayPct"
        label="风速档位"
        :display-value="`${displayPct}%`"
        :min="0"
        :max="100"
        :step="speedStep"
        :disabled="offline"
        @drag-start="devicesStore.beginDrag(device.alias)"
        @preview="handleSpeedPreview"
        @send="handleSpeedSend"
        @drag-end="devicesStore.endDrag(device.alias)"
      />

      <section v-if="canPresets" class="group-box" aria-label="预设模式">
        <h2 class="sub-heading">风感模式</h2>
        <div class="seg-row">
          <button
            v-for="mode in device.preset_modes"
            :key="mode"
            type="button"
            class="seg-pill"
            :aria-pressed="device.preset_mode === mode"
            :disabled="offline"
            @click="
              devicesStore.dispatchAction(device.alias, 'set_preset_mode', { preset_mode: mode })
            "
          >
            {{ mode }}
          </button>
        </div>
      </section>

      <div v-if="canOscillate" class="group-box switch-row">
        <label class="switch-label">
          <span>左右摇头</span>
          <Switch
            :checked="Boolean(device.oscillating)"
            :disabled="offline"
            class="sdk-switch"
            @checked-change="handleOscillateChange"
          >
            <SwitchThumb class="sdk-switch-thumb" />
          </Switch>
        </label>
      </div>

      <section v-if="canDirection" class="group-box" aria-label="送风方向">
        <h2 class="sub-heading">送风方向</h2>
        <div class="seg-row">
          <button
            type="button"
            class="seg-pill"
            :aria-pressed="device.direction === 'forward'"
            :disabled="offline"
            @click="
              devicesStore.dispatchAction(device.alias, 'set_direction', { direction: 'forward' })
            "
          >
            正转送风
          </button>
          <button
            type="button"
            class="seg-pill"
            :aria-pressed="device.direction === 'reverse'"
            :disabled="offline"
            @click="
              devicesStore.dispatchAction(device.alias, 'set_direction', { direction: 'reverse' })
            "
          >
            反转循环
          </button>
        </div>
      </section>

      <WeeklyScheduleCard :device-alias="device.alias" />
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
    grid-template-columns: 1fr 1fr;
    align-items: start;
  }
}

.detail-visual-col,
.detail-controls-col {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.hero-readout {
  text-align: center;
  font-size: var(--text-2xl);
  font-weight: 600;
  line-height: 1.1;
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
  background: var(--color-accent);
  color: var(--color-accent-ink);
  border-color: var(--color-accent);
  font-weight: 600;
}

.switch-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: var(--touch-min);
  font-size: var(--text-sm);
  font-weight: 600;
  cursor: pointer;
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

@media (prefers-reduced-motion: reduce) {
  .switch-label :deep([data-slot='switch-thumb']) {
    transition: background-color var(--duration-fast) var(--ease-out);
  }
}

.seg-pill:disabled,
.switch-label :deep([data-slot='switch'][data-disabled]) {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
