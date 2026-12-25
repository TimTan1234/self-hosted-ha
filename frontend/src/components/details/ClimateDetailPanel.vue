<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  mdiAutorenew,
  mdiFan,
  mdiPower,
  mdiAirConditioner,
  mdiSnowflake,
  mdiThermometerAuto,
  mdiWaterPercent,
  mdiWhiteBalanceSunny,
} from '@mdi/js';
import DetailValue from './DetailValue.vue';
import type { ClimateDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import ValueSlider from '@/components/controls/ValueSlider.vue';
import { useDevicesStore } from '@/stores/devices';
import {
  formatFanMode,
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
      return mdiAirConditioner;
  }
}

const modes = computed(() => props.device.modes.filter(mode => mode !== 'off'));
const preview = ref<number | [number, number]>();
const target = computed(() => {
  const value = preview.value ?? (isRangeMode.value ? rangeTemp.value : props.device.target_temp);
  return Array.isArray(value) ? value.join(' – ') : value;
});
const lastTarget = computed(() => {
  const { target_temp, target_temp_low, target_temp_high } = props.device;
  return target_temp ?? (target_temp_low != null && target_temp_high != null ? target_temp_low + ' – ' + target_temp_high : null);
});
const on = computed(() => isOn.value || preview.value != null);
function send(value: number | [number, number]) {
  if (Array.isArray(value)) {
    void devicesStore.dispatchAction(props.device.alias, 'set_target_temp_range', {
      target_temp_low: value[0], target_temp_high: value[1],
    });
  } else {
    void devicesStore.dispatchAction(props.device.alias, 'set_target_temp', { temperature: value });
  }
}
</script>

<template>
  <div class="detail-controls" :data-offline="offline || undefined" :data-pending="!offline && devicesStore.isDevicePending(device.alias) || undefined">
    <DetailValue :offline="offline" :word="!on" :muted="!on" :unit="on && target != null ? '°' : ''"
      :value="!on ? '关' : target ?? '—'">
      <span v-if="isOn">{{ formatHvacMode(device.mode) }}</span>
      <span v-else-if="!on && lastTarget != null">设定 {{ lastTarget }}°</span>
      <span v-if="device.current_temp != null">室内 {{ device.current_temp }}°</span>
    </DetailValue>
    <div v-if="canSingleTemp || isRangeMode || (canMode && modes.length >= 2)" class="detail-main" :class="{ cool: !offline && device.mode === 'cool', warm: !offline && device.mode === 'heat' }">
      <ValueSlider v-if="canSingleTemp || isRangeMode" :key="String(isRangeMode)"
        :label="isRangeMode ? '舒适温度区间' : '目标温度'" unit="°" :model-value="isRangeMode ? rangeTemp : singleTemp"
        :min="minTemp" :max="maxTemp" :step="0.5" :min-steps-between-thumbs="2"
        :disabled="offline" :empty="offline || !on" @preview="preview = $event" @send="send" @drag-end="preview = undefined">
        <MdiIcon :path="modeIcon(device.mode || 'off')" :size="34" />
      </ValueSlider>
      <div v-if="canMode && modes.length >= 2" class="side" role="group" aria-label="运行模式">
        <button v-for="mode in modes" :key="mode" :aria-pressed="device.mode === mode" :aria-label="formatHvacMode(mode)"
          :disabled="offline" @click="devicesStore.dispatchAction(device.alias, 'set_mode', { mode })">
          <MdiIcon :path="modeIcon(mode)" :size="24" />
        </button>
      </div>
    </div>
    <div v-if="canMode || canFanMode" class="detail-pills scroll" :data-off="!on || undefined" data-drawer-no-drag>
      <button v-if="canMode" class="power" :aria-label="device.name + '电源'" :aria-pressed="on" :disabled="offline"
        @click="devicesStore.toggleDevicePower(device.alias)"><MdiIcon :path="mdiPower" :size="26" /></button>
      <template v-if="canFanMode">
        <button v-for="fan in device.fan_modes" :key="fan" :aria-pressed="device.fan_mode === fan" :disabled="offline"
          @click="devicesStore.dispatchAction(device.alias, 'set_fan_mode', { fan_mode: fan })">{{ formatFanMode(fan) }}</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.cool, .warm { --side-ink: var(--lamp-ink); --big-ink: var(--lamp-ink); }
.cool { --side-on: var(--cool-on); --big-fill: var(--cool-fill); }
.warm { --side-on: var(--warm-on); --big-fill: var(--warm-fill); }
.side {
  width: 76px; height: 100%; padding: 8px; border-radius: 38px; display: flex; flex-direction: column; justify-content: space-between;
  background: var(--groove-bg);
  box-shadow: var(--groove-shadow), var(--shadow-tile);
}
.side button {
  flex: 0 1 60px; width: 60px; min-height: 44px; border: 0; padding: 0; border-radius: 30px; display: grid; place-items: center; background: none; color: var(--color-ink-muted);
  transition: background-color var(--duration-base) var(--ease-out), color var(--duration-base) var(--ease-out), box-shadow var(--duration-base) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy);
}
@media (prefers-reduced-motion: no-preference) {
  .side button:enabled:active {
    scale: .92;
    transition-duration: var(--duration-base), var(--duration-base), var(--duration-base), var(--duration-press);
    transition-timing-function: var(--ease-out);
  }
}
.side button[aria-pressed='true'] {
  background: var(--side-on, var(--color-ink));
  color: var(--side-ink, var(--color-accent-ink));
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 45%), 0 4px 14px rgb(0 0 0 / 26%);
}
</style>
