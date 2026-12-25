<script setup lang="ts">
import { computed, ref } from 'vue';
import { mdiPower, mdiSwapHorizontal, mdiAutorenew } from '@mdi/js';
import DetailValue from './DetailValue.vue';
import type { FanDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import ValueSlider from '@/components/controls/ValueSlider.vue';
import { tileIcon } from '@/components/tiles/tileState';
import PurifierReadings from './PurifierReadings.vue';
import { useDevicesStore } from '@/stores/devices';
import {
  fanPctToStepIndex,
  fanStepIndexToPct,
  formatPresetMode,
  isAirPurifierDevice,
  resolveFanSpeedCount,
} from '@/utils/deviceMeta';

const props = defineProps<{
  device: FanDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();

const isPurifier = computed(() => isAirPurifierDevice(props.device));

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
const preview = ref<number>();
const pct = computed(() => preview.value ?? displayPct.value);
const on = computed(() => preview.value != null ? preview.value > 0 : props.device.on);
const known = computed(() => preview.value != null || props.device.percentage != null);
function percentage(value: number) { return fanStepIndexToPct(value, speedCount.value); }
function send(value: number | [number, number]) {
  void devicesStore.dispatchAction(props.device.alias, 'set_percentage', { percentage: percentage(Number(value)) });
}
</script>

<template>
  <div class="detail-controls" :data-offline="offline || undefined" :data-pending="!offline && devicesStore.isDevicePending(device.alias) || undefined">
    <DetailValue :offline="offline" :value="!on ? '关' : known ? pct : canSpeed ? '—' : '开'" :unit="on && known ? '%' : ''" :word="!on || !known" :muted="!on">
      <PurifierReadings v-if="isPurifier" :room="device.room" />
    </DetailValue>
    <div v-if="canSpeed || known || canOscillate || canDirection" class="detail-main">
      <ValueSlider v-if="canSpeed || known" label="风速档位" unit="档" :model-value="fanPctToStepIndex(displayPct, speedCount)"
        :min="0" :max="speedCount" :empty="offline || !on" :disabled="offline || !canSpeed"
        :style="speedCount <= 6 ? { '--steps': speedCount } : undefined" :class="{ stepped: speedCount <= 6 }"
        @preview="preview = percentage(Number($event))" @send="send" @drag-end="preview = undefined">
        <MdiIcon :path="tileIcon(device)" :size="34" />
      </ValueSlider>
      <div v-if="canOscillate || canDirection" class="stack">
        <button v-if="canOscillate" aria-label="摇头" :aria-pressed="!!device.oscillating" :disabled="offline"
          @click="devicesStore.dispatchAction(device.alias, 'oscillate', { oscillating: !device.oscillating })">
          <MdiIcon :path="mdiSwapHorizontal" :size="26" />
        </button>
        <button v-if="canDirection" aria-label="反转" :aria-pressed="device.direction === 'reverse'" :disabled="offline"
          @click="devicesStore.dispatchAction(device.alias, 'set_direction', { direction: device.direction === 'reverse' ? 'forward' : 'reverse' })">
          <MdiIcon :path="mdiAutorenew" :size="26" />
        </button>
      </div>
    </div>
    <div class="detail-pills scroll" :data-off="!on || undefined" data-drawer-no-drag>
      <button v-if="canPowerToggle" class="power" :aria-label="device.name + '电源'" :aria-pressed="on" :disabled="offline"
        @click="devicesStore.toggleDevicePower(device.alias)"><MdiIcon :path="mdiPower" :size="26" /></button>
      <template v-if="canPresets">
        <button v-for="mode in device.preset_modes" :key="mode" :disabled="offline" :aria-pressed="device.preset_mode === mode"
          @click="devicesStore.dispatchAction(device.alias, 'set_preset_mode', { preset_mode: mode })">{{ formatPresetMode(mode) }}</button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.stepped::after { content: ''; position: absolute; inset: 0; border-radius: inherit; background: repeating-linear-gradient(to top, transparent 0 calc(100% / var(--steps) - 1px), var(--color-border) calc(100% / var(--steps) - 1px) calc(100% / var(--steps))); pointer-events: none; }
</style>
