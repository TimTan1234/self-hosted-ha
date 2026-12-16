<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';
import type { BinarySensorDevice, SensorDevice } from '@/api/types';
import { useRelativeTime } from '@/composables/useRelativeTime';
import { formatBinarySensorState, formatSensorValue } from '@/utils/deviceMeta';

const SensorHistoryChart = defineAsyncComponent(
  () => import('@/components/controls/SensorHistoryChart.vue'),
);

const props = defineProps<{
  offline?: boolean;
  device: SensorDevice | BinarySensorDevice;
}>();

const relTime = useRelativeTime(() => props.device.last_changed);

const meterLabel = computed(() => {
  const d = props.device;
  if (d.type === 'sensor') {
    if (d.device_class === 'power' || ['W', 'kW'].includes(d.unit ?? '')) return '当前功率';
    if (d.device_class === 'energy' || ['Wh', 'kWh'].includes(d.unit ?? '')) return '电量读数';
  }
  return '';
});

const hasHistory = computed(
  () => props.device.type === 'sensor' && (props.device.options?.history ?? !!meterLabel.value),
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
      <p class="readout-label">{{ meterLabel || '当前状态读数' }}</p>
      <p class="hero-readout tabular-nums">{{ offline ? '暂无实时读数' : heroValue }}</p>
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
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.sensor-readout-card {
  padding: var(--space-6) var(--space-4);
  border-radius: var(--radius-md);
  background: radial-gradient(ellipse at 50% 150%, #226270, transparent 65%), linear-gradient(115deg,#223954,#111f30);
  color: #f5faff;
  border: 1px solid var(--color-border);
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.readout-label {
  font-size: var(--text-sm);
  color: #c2d3e4;
}

.hero-readout {
  font-size: 42px;
  font-weight: 600;
}

.readout-time {
  font-size: var(--text-xs);
  color: #c2d3e4;
}

.readout-iso {
  display: block;
  margin-top: 2px;
  color: #a9c9d6;
}
</style>
