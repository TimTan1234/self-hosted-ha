<script setup lang="ts">
import { computed } from 'vue';
import { mdiPower } from '@mdi/js';
import type { SwitchDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import PurifierReadings from './PurifierReadings.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import DeviceVisualStage from '@/components/stages/DeviceVisualStage.vue';
import { useDevicesStore } from '@/stores/devices';
import {
  effectiveDisplayType,
  formatVisualStatus,
  formatVisualToggleLabel,
  isAirPurifierDevice,
  resolveDeviceIcon,
} from '@/utils/deviceMeta';

const props = defineProps<{
  device: SwitchDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();
const visualType = computed(() => effectiveDisplayType(props.device));
const isPurifier = computed(
  () =>
    visualType.value === 'purifier' ||
    (!props.device.display_as && isAirPurifierDevice(props.device)),
);
const isDefaultSwitchVisual = computed(
  () => visualType.value === 'switch' && !isPurifier.value,
);
const heroReadout = computed(() =>
  formatVisualStatus(isPurifier.value ? 'purifier' : visualType.value, props.device.on, props.offline),
);
const toggleLabel = computed(() =>
  formatVisualToggleLabel(isPurifier.value ? 'purifier' : visualType.value, props.device.on),
);
</script>

<template>
  <div class="detail-layout">
    <section v-if="!isDefaultSwitchVisual" class="hero-card control-hero" aria-label="设备状态与主控">
      <DeviceVisualStage :device="device" :offline="offline" />
      <div class="hero-info">
        <p class="hero-readout">{{ heroReadout }}</p>
        <button
          type="button"
          class="primary-toggle hero-power-btn visual-toggle"
          :data-on="device.on || undefined"
          :disabled="offline"
          @click="devicesStore.toggleDevicePower(device.alias)"
        >
          <MdiIcon :path="mdiPower" :size="18" />
          <span>{{ toggleLabel }}</span>
        </button>
      </div>
    </section>

    <div v-else class="switch-stage" :data-on="device.on || undefined">
      <div class="switch-stage-id">
        <span class="stage-icon" :data-on="device.on || undefined">
          <MdiIcon :path="resolveDeviceIcon(device)" :size="32" />
        </span>
        <p class="hero-readout">{{ heroReadout }}</p>
      </div>
      <button
        type="button"
        class="primary-toggle"
        :data-on="device.on || undefined"
        :disabled="offline"
        @click="devicesStore.toggleDevicePower(device.alias)"
      >
        <MdiIcon :path="mdiPower" :size="18" />
        <span>{{ toggleLabel }}</span>
      </button>
    </div>

    <PurifierReadings v-if="isPurifier" :room="device.room" />
    <WeeklyScheduleCard :device-alias="device.alias" />
  </div>
</template>

<style scoped>
.detail-layout {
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

.switch-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-6) var(--space-5);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-tile-active);
}

.switch-stage-id {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
}

@media (min-width: 640px) {
  .switch-stage {
    flex-direction: row;
    justify-content: space-between;
  }

  .switch-stage-id {
    flex-direction: row;
    gap: var(--space-4);
  }
}

.switch-stage[data-on] {
  background: var(--color-surface-active);
  border-color: color-mix(in srgb, var(--color-accent) 44%, var(--color-border));
}

.stage-icon {
  display: grid;
  place-items: center;
  width: 60px;
  height: 60px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
}

.stage-icon[data-on] {
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
}

.hero-readout {
  text-align: center;
  font-size: var(--text-xl);
  font-weight: 600;
}

@media (min-width: 640px) {
  .hero-info .hero-readout {
    text-align: left;
  }
}

.primary-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 160px;
  min-height: max(46px, var(--touch-min));
  padding: 0 var(--space-5);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
}

.primary-toggle > span {
  text-box: trim-both cap alphabetic;
}

.hero-power-btn {
  width: 100%;
}

.primary-toggle[data-on] {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent-ink);
}

.primary-toggle:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
