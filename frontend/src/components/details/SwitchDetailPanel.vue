<script setup lang="ts">
import { computed } from 'vue';
import type { SwitchDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import AirPurifierStage from '@/components/stages/AirPurifierStage.vue';
import { useDevicesStore } from '@/stores/devices';
import { isAirPurifierDevice, resolveDeviceIcon } from '@/utils/deviceMeta';

const props = defineProps<{
  device: SwitchDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();
const isPurifier = computed(() => isAirPurifierDevice(props.device));
</script>

<template>
  <div class="detail-layout">
    <div v-if="isPurifier" class="detail-visual-col">
      <AirPurifierStage :on="device.on" :offline="offline" />
      <p class="hero-readout">
        {{ offline ? '设备离线' : device.on ? '净化中' : '已关闭' }}
      </p>
      <button
        type="button"
        class="primary-toggle purifier-toggle"
        :disabled="offline"
        @click="devicesStore.toggleDevicePower(device.alias)"
      >
        {{ device.on ? '关闭净化器' : '开启净化器' }}
      </button>
    </div>

    <div v-else class="switch-stage" :data-on="device.on || undefined">
      <span class="stage-icon" :data-on="device.on || undefined">
        <MdiIcon :path="resolveDeviceIcon(device)" :size="32" />
      </span>
      <p class="hero-readout">{{ device.on ? '已开启' : '已关闭' }}</p>
      <button
        type="button"
        class="primary-toggle"
        :disabled="offline"
        @click="devicesStore.toggleDevicePower(device.alias)"
      >
        {{ device.on ? '关闭开关' : '打开开关' }}
      </button>
    </div>

    <WeeklyScheduleCard :device-alias="device.alias" />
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

.detail-visual-col {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.purifier-toggle {
  align-self: center;
}

.switch-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-8) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
}

.switch-stage[data-on] {
  background: var(--color-surface-active);
  border-color: color-mix(in srgb, var(--color-accent) 44%, var(--color-border));
}

.stage-icon {
  display: grid;
  place-items: center;
  width: 64px;
  height: 64px;
  border-radius: 18px;
  background: var(--color-surface);
  color: var(--color-ink-muted);
}

.stage-icon[data-on] {
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
}

.hero-readout {
  font-size: var(--text-xl);
  font-weight: 600;
}

.primary-toggle {
  min-width: 160px;
  min-height: max(48px, var(--touch-min));
  padding: 0 var(--space-5);
  border: none;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-weight: 600;
}

.primary-toggle:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
