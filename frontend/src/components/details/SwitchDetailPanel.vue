<script setup lang="ts">
import type { SwitchDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import MockScheduleCard from '@/components/controls/MockScheduleCard.vue';
import { useDevicesStore } from '@/stores/devices';
import { resolveDeviceIcon } from '@/utils/deviceMeta';

defineProps<{
  device: SwitchDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();
</script>

<template>
  <div class="detail-layout">
    <div class="switch-stage" :data-on="device.on || undefined">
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

    <MockScheduleCard />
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
