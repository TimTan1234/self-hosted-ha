<script setup lang="ts">
import type { Device } from '@/api/types';
import DeviceVisualStage from '@/components/stages/DeviceVisualStage.vue';

defineProps<{
  device: Device;
}>();
</script>

<template>
  <div class="generic-wrap">
    <DeviceVisualStage v-if="device.display_as" :device="device" :offline="!device.available" />
    <div class="generic-card">
      <p class="generic-status">{{ device.available ? '设备在线（只读显示）' : '设备离线' }}</p>
      <p class="generic-meta">类型：{{ device.type }}</p>
    </div>
  </div>
</template>

<style scoped>
.generic-wrap {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.generic-card {
  padding: var(--space-6) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  text-align: center;
}

.generic-status {
  font-size: var(--text-lg);
  font-weight: 600;
}

.generic-meta {
  margin-top: var(--space-2);
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}
</style>
