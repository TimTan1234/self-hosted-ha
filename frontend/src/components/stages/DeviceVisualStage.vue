<script setup lang="ts">
import { computed } from 'vue';
import type { Device, FanDevice, LightDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useUiStore } from '@/stores/ui';
import {
  effectiveDisplayType,
  formatVisualStageCaption,
  isAirPurifierDevice,
  isControllableActive,
  resolveDeviceIcon,
} from '@/utils/deviceMeta';
import { resolveLightFixture } from '@/utils/lightFixture';
import AirPurifierStage from './AirPurifierStage.vue';
import FanStage from './FanStage.vue';
import LightStage from './LightStage.vue';

const props = withDefaults(
  defineProps<{
    device: Device;
    offline?: boolean;
    selectable?: boolean;
  }>(),
  {
    offline: false,
    selectable: true,
  },
);

const ui = useUiStore();

const visualType = computed(() => effectiveDisplayType(props.device));
const isPurifier = computed(
  () =>
    visualType.value === 'purifier' ||
    (!props.device.display_as && isAirPurifierDevice(props.device)),
);
const isOn = computed(() => isControllableActive(props.device));
const active = computed(() => isOn.value && !props.offline);

const fixtureOverride = computed(() => ui.getLightFixtureOverride(props.device.alias));
const fixture = computed(() => resolveLightFixture(props.device, fixtureOverride.value));

const fanPct = computed(() =>
  props.device.type === 'fan' ? (props.device as FanDevice).percentage : null,
);
const fanPreset = computed(() =>
  props.device.type === 'fan' ? (props.device as FanDevice).preset_mode : null,
);
const fanOsc = computed(() =>
  props.device.type === 'fan' ? (props.device as FanDevice).oscillating : null,
);
const fanDir = computed(() =>
  props.device.type === 'fan' ? (props.device as FanDevice).direction : null,
);

const applianceCaption = computed(() =>
  formatVisualStageCaption(visualType.value, isOn.value, props.offline),
);
</script>

<template>
  <LightStage
    v-if="visualType === 'light'"
    :on="active"
    :offline="offline"
    :brightness="device.type === 'light' ? (device as LightDevice).brightness : null"
    :color-temp-k="device.type === 'light' ? (device as LightDevice).color_temp_k : null"
    :rgb="device.type === 'light' ? (device as LightDevice).rgb : null"
    :fixture="fixture"
    :selectable="selectable"
    :overridden="fixtureOverride !== null"
    @select-fixture="ui.setLightFixtureOverride(device.alias, $event)"
    @reset-fixture="ui.setLightFixtureOverride(device.alias, null)"
  />

  <AirPurifierStage
    v-else-if="isPurifier"
    :on="isOn"
    :offline="offline"
    :percentage="fanPct"
    :preset-mode="fanPreset"
  />

  <FanStage
    v-else-if="visualType === 'fan'"
    :on="active"
    :offline="offline"
    :percentage="fanPct"
    :oscillating="fanOsc"
    :direction="fanDir"
    :preset-mode="fanPreset"
  />

  <div
    v-else
    class="hw-stage hw-stage-appliance"
    :data-display-as="visualType"
    :data-on="active || undefined"
  >
    <div class="appliance-glow" aria-hidden="true" />
    <div class="appliance-medallion" :data-on="active || undefined">
      <MdiIcon :path="resolveDeviceIcon(device, fixtureOverride)" :size="36" />
    </div>
    <span class="hw-stage-caption tabular-nums">{{ applianceCaption }}</span>
  </div>
</template>

<style scoped>
.hw-stage-appliance {
  --stage-glow: rgba(232, 93, 42, 0.28);
  --stage-ring: #e85d2a;
  --stage-icon: #f5b59c;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 176px;
  border-radius: var(--radius-md);
  background: radial-gradient(circle at 50% 42%, #24201c 0%, #141210 100%);
  border: 1px solid #2e2924;
  overflow: hidden;
}

.hw-stage-appliance[data-display-as='heater'] {
  --stage-glow: rgba(242, 168, 67, 0.34);
  --stage-ring: #f2a843;
  --stage-icon: #ffd591;
}

.appliance-glow {
  position: absolute;
  inset: 0;
  background: radial-gradient(circle at 50% 48%, var(--stage-glow) 0%, transparent 64%);
  opacity: 0;
  transition: opacity var(--duration-base) var(--ease-out);
  pointer-events: none;
}

.hw-stage-appliance[data-on] .appliance-glow {
  opacity: 1;
}

.appliance-medallion {
  position: relative;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 68px;
  height: 68px;
  border-radius: 50%;
  background: #1d1a16;
  border: 2px solid #3f3831;
  color: #8f8478;
  transition:
    border-color var(--duration-base) var(--ease-out),
    background-color var(--duration-base) var(--ease-out),
    color var(--duration-base) var(--ease-out),
    box-shadow var(--duration-base) var(--ease-out);
}

.appliance-medallion[data-on] {
  background: rgba(232, 93, 42, 0.14);
  border-color: var(--stage-ring);
  color: var(--stage-icon);
  box-shadow: 0 0 24px -4px var(--stage-glow);
}

.hw-stage-appliance[data-display-as='heater'] .appliance-medallion[data-on] {
  background: var(--color-warm-soft);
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
  background: rgba(16, 14, 12, 0.72);
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  text-box: trim-both cap alphabetic;
}
</style>
