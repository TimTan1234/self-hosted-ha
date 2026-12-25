<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import { readingNumber } from '@/utils/insights';
import DetailValue from './DetailValue.vue';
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

const precision = computed(() => {
  const p = props.device.options?.precision;
  return typeof p === 'number' && Number.isInteger(p) && p >= 0 ? p : undefined;
});

const sample = ref<{ value: string; time: string } | null>(null);
const reading = computed(() => {
  const d = props.device;
  if (d.type === 'binary_sensor') return formatBinarySensorState(d);
  if (sample.value) return sample.value.value;
  return d.value != null && String(d.value).trim() && Number.isFinite(Number(d.value))
    ? readingNumber(Number(d.value), precision.value, d.unit)
    : formatSensorValue({ ...d, unit: null });
});
const numeric = computed(() => Number.isFinite(Number(reading.value)));
const hasHistory = computed(() => {
  const d = props.device;
  return d.type === 'sensor' && (d.options?.history ?? (numeric.value ||
    ['power', 'energy'].includes(d.device_class ?? '') || ['W', 'kW', 'Wh', 'kWh'].includes(d.unit ?? '')));
});
const unit = computed(() => {
  if (!numeric.value || props.device.type !== 'sensor') return '';
  return props.device.unit === '°C' ? '°' : props.device.unit ?? '';
});
</script>

<template>
  <div class="detail-controls" :data-offline="offline || undefined">
    <DetailValue :offline="offline" :value="reading" :unit="unit" :word="!numeric">
      {{ device.type === 'binary_sensor' ? relTime : sample?.time }}
    </DetailValue>
    <SensorHistoryChart v-if="device.type === 'sensor' && hasHistory"
      detail :disabled="offline" :alias="device.alias" :unit="device.unit" :precision="precision" @sample="sample = $event" />
  </div>
</template>
