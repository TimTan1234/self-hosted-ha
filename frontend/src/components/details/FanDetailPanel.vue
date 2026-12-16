<script setup lang="ts">
import { computed } from 'vue';
import { mdiPower } from '@mdi/js';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import type { FanDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import TickSlider from '@/components/controls/TickSlider.vue';
import PurifierReadings from './PurifierReadings.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import DeviceVisualStage from '@/components/stages/DeviceVisualStage.vue';
import { useDevicesStore } from '@/stores/devices';
import {
  effectiveDisplayType,
  fanPctToStepIndex,
  fanStepIndexToPct,
  formatVisualStatus,
  formatVisualToggleLabel,
  isAirPurifierDevice,
  resolveFanSpeedCount,
} from '@/utils/deviceMeta';

const props = defineProps<{
  device: FanDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();

const visualType = computed(() => effectiveDisplayType(props.device));
const isPurifier = computed(
  () =>
    visualType.value === 'purifier' ||
    (!props.device.display_as && isAirPurifierDevice(props.device)),
);

const canPowerToggle = computed(() =>
  props.device.actions.some((a) => a === 'toggle' || a === 'turn_on' || a === 'turn_off'),
);
const canSpeed = computed(() => props.device.actions.includes('set_percentage'));
const canPresets = computed(
  () => props.device.actions.includes('set_preset_mode') && props.device.preset_modes.length > 0,
);
const canOscillate = computed(
  () => props.device.actions.includes('oscillate') && props.device.oscillating !== null,
);
const canDirection = computed(() => props.device.actions.includes('set_direction'));

const speedCount = computed(() => resolveFanSpeedCount(props.device.percentage_step));

const displayPct = computed(() => (props.device.on ? (props.device.percentage ?? 0) : 0));
const speedKnown = computed(() => !props.offline && (!props.device.on || props.device.percentage != null));
const sliderIndex = computed(() => fanPctToStepIndex(displayPct.value, speedCount.value));

const speedPresets = computed(() => {
  if (speedCount.value > 6) {
    return ['轻风', '适中', '强风', '全速'].map((name, i) => {
      const idx = Math.round(speedCount.value * (i + 1) / 4);
      const pct = fanStepIndexToPct(idx, speedCount.value);
      return { idx, pct, label: name + ' ' + pct + '%' };
    });
  }
  return Array.from({ length: speedCount.value + 1 }, (_, idx) => {
    const pct = fanStepIndexToPct(idx, speedCount.value);
    return {
      idx,
      pct,
      label: idx === 0 ? '关闭' : `${idx} 档 ${pct}%`,
    };
  });
});

const heroReadout = computed(() => {
  if (props.offline) return '设备离线';
  if (!props.device.on) return '已关闭';
  if (isPurifier.value) {
    return props.device.percentage !== null ? `净化中 · ${props.device.percentage}%` : '净化中';
  }
  return props.device.percentage !== null
    ? `风速 ${props.device.percentage}%`
    : formatVisualStatus(visualType.value, true, false);
});

const heroSub = computed(() => {
  const parts: string[] = [];
  if (props.device.preset_mode) parts.push(props.device.preset_mode);
  if (props.device.oscillating === true) parts.push('摇头开启');
  else if (props.device.oscillating === false) parts.push('固定风向');
  return parts.join(' · ');
});

const toggleLabel = computed(() =>
  formatVisualToggleLabel(isPurifier.value ? 'purifier' : visualType.value, props.device.on),
);

function handleSpeedPreview(val: number | [number, number]): void {
  const idx = Array.isArray(val) ? val[0] : val;
  const pct = fanStepIndexToPct(idx, speedCount.value);
  devicesStore.previewDragState(props.device.alias, {
    on: pct > 0,
    percentage: pct,
  });
}

function handleSpeedSend(val: number | [number, number]): void {
  const idx = Array.isArray(val) ? val[0] : val;
  const pct = fanStepIndexToPct(idx, speedCount.value);
  void devicesStore.dispatchAction(props.device.alias, 'set_percentage', { percentage: pct });
}

function handleOscillateChange(checked: boolean): void {
  void devicesStore.dispatchAction(props.device.alias, 'oscillate', { oscillating: checked });
}
</script>

<template>
  <div class="detail-layout">
    <section class="hero-card control-hero" aria-label="设备状态与主控">
      <DeviceVisualStage :device="device" :offline="offline" />
      <div class="hero-info">
        <p class="hero-readout tabular-nums">{{ heroReadout }}</p>
        <p v-if="heroSub && !offline && device.on" class="hero-sub">{{ heroSub }}</p>
        <button
          v-if="canPowerToggle"
          type="button"
          class="hero-power-btn"
          :data-on="device.on || undefined"
          :disabled="offline"
          @click="devicesStore.toggleDevicePower(device.alias)"
        >
          <MdiIcon :path="mdiPower" :size="18" />
          <span>{{ toggleLabel }}</span>
        </button>
      </div>
    </section>

    <PurifierReadings v-if="isPurifier" :room="device.room" />
    <div class="detail-controls-col">
      <div v-if="canSpeed" class="speed-panel">
        <TickSlider
          :model-value="sliderIndex"
          label="风速档位"
          :display-value="speedKnown ? displayPct + '%' : '—'"
          :fine-step="speedKnown ? 1 : undefined"
          :min="0"
          :max="speedCount"
          :step="1"
          :disabled="offline"
          @drag-start="devicesStore.beginDrag(device.alias)"
          @preview="handleSpeedPreview"
          @send="handleSpeedSend"
          @drag-end="devicesStore.endDrag(device.alias)"
        />
        <div v-if="speedPresets.length" class="speed-presets" role="group" aria-label="风速快捷档位">
          <button
            v-for="preset in speedPresets"
            :key="preset.idx"
            type="button"
            class="preset-btn tabular-nums"
            :aria-pressed="speedKnown && sliderIndex === preset.idx"
            :disabled="offline"
            @click="handleSpeedSend(preset.idx)"
          >
            {{ preset.label }}
          </button>
        </div>
      </div>

      <div v-if="canPresets || canOscillate || canDirection" class="secondary-grid">
        <section v-if="canPresets" class="group-box" aria-label="预设模式">
          <h2 class="sub-heading">{{ isPurifier ? '净化模式' : '风感模式' }}</h2>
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

        <div v-if="canOscillate || canDirection" class="group-box option-group">
          <div v-if="canOscillate" class="option-row">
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

          <section v-if="canDirection" class="option-row direction-row" aria-label="送风方向">
            <h2 class="option-heading">送风方向</h2>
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
        </div>
      </div>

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

.hero-power-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.speed-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.speed-presets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(76px, 1fr));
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

.secondary-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--space-3);
}

@media (min-width: 640px) {
  .secondary-grid {
    grid-template-columns: 1.15fr 1fr;
    align-items: stretch;
  }

  .secondary-grid:has(> :only-child) {
    grid-template-columns: 1fr;
  }
}

.group-box {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

.option-group {
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.option-row + .option-row {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--color-border);
}

.direction-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.sub-heading {
  font-size: var(--text-sm);
  font-weight: 600;
  margin-bottom: 10px;
}

.option-heading {
  font-size: var(--text-sm);
  font-weight: 600;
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

.switch-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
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

.preset-btn:disabled,
.seg-pill:disabled,
.switch-label :deep([data-slot='switch'][data-disabled]) {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
