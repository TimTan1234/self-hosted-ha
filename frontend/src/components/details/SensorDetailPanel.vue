<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';
import type { BinarySensorDevice, SensorDevice } from '@/api/types';
import { useRelativeTime } from '@/composables/useRelativeTime';
import { formatBinarySensorState, formatSensorValue } from '@/utils/deviceMeta';

const SensorHistoryChart = defineAsyncComponent(
  () => import('@/components/controls/SensorHistoryChart.vue'),
);

const props = defineProps<{
  device: SensorDevice | BinarySensorDevice;
}>();

const relTime = useRelativeTime(() => props.device.last_changed);

const hasHistory = computed(
  () => props.device.type === 'sensor' && props.device.options?.history === true,
);

const precision = computed(() => {
  const p = props.device.options?.precision;
  return typeof p === 'number' && Number.isInteger(p) && p >= 0 ? p : 1;
});

const heroValue = computed(() =>
  props.device.type === 'sensor'
    ? formatSensorValue(props.device as SensorDevice)
    : formatBinarySensorState(props.device as BinarySensorDevice),
);

const formattedTimestamp = computed(() => {
  if (!props.device.last_changed) return '暂无时间记录';
  const d = new Date(props.device.last_changed);
  if (Number.isNaN(d.getTime())) return props.device.last_changed;
  return d.toLocaleString('zh-CN');
});
</script>

<template>
  <div class="detail-layout">
    <div class="sensor-readout-card">
      <p class="readout-label">当前状态读数</p>
      <p class="hero-readout tabular-nums">{{ heroValue }}</p>
      <p class="readout-time">
        最近变化：{{ relTime || '--' }}
        <span class="readout-iso">({{ formattedTimestamp }})</span>
      </p>
    </div>

    <SensorHistoryChart
      v-if="hasHistory"
      :alias="device.alias"
      :unit="(device as SensorDevice).unit"
      :precision="precision"
    />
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
    grid-template-columns: 0.9fr 1.1fr;
    align-items: start;
  }
}

.sensor-readout-card {
  padding: var(--space-6) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.readout-label {
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

.hero-readout {
  font-size: var(--text-2xl);
  font-weight: 600;
}

.readout-time {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.readout-iso {
  display: block;
  margin-top: 2px;
  color: var(--color-ink-subtle);
}
</style>
