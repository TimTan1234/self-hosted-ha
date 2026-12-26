<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import { readingKind } from '@/utils/insights';
import { isPm25Device, readingNumber, sensorPrecision, sensorValue } from '@/utils/sensorValues';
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

const precision = computed(() => sensorPrecision(props.device));
const current = computed(() => props.device.type === 'sensor' ? sensorValue(props.device) : null);

const sample = ref<{ value: string; time: string } | null>(null);
const reading = computed(() => {
  const d = props.device;
  if (d.type === 'binary_sensor') return formatBinarySensorState(d);
  if (sample.value) return sample.value.value;
  const value = current.value;
  if (value == null) return '—';
  return typeof value === 'number'
    ? readingNumber(value, precision.value, d.unit?.trim())
    : formatSensorValue({ ...d, unit: null });
});
const numeric = computed(() => Number.isFinite(Number(reading.value)));
const hasHistory = computed(() => {
  const d = props.device;
  if (d.type !== 'sensor') return false;
  const kind = readingKind(d);
  return d.options?.history ?? (numeric.value || (kind != null && kind !== 'status'));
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
      detail :disabled="offline" :offline="current == null" :alias="device.alias" :unit="device.unit?.trim()" :precision="precision"
      :min-valid-value="isPm25Device(device) ? 0 : undefined" @sample="sample = $event" />
  </div>
</template>
