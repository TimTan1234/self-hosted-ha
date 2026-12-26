<script setup lang="ts">
import { computed } from 'vue';
import { useDevicesStore } from '@/stores/devices';
import type { SensorDevice } from '@/api/types';
import { isPm25Device, numericSensorValue, readingNumber, sensorPrecision } from '@/utils/sensorValues';

const props = defineProps<{ room: string }>();
const store = useDevicesStore();
const readings = computed(() => {
  const sensors = Object.values(store.byAlias).filter((d): d is SensorDevice =>
    d.room === props.room && d.type === 'sensor');
  const air = sensors.find(d => d.alias.endsWith('.pm25')) ?? sensors.find(isPm25Device);
  const filter = sensors.find(d => d.alias.endsWith('.purifier_filter'));
  return [air, filter].filter((d): d is SensorDevice => !!d).map(d => {
    const value = store.isDeviceOffline(d.alias) || d.pending || store.isDevicePending(d.alias)
      ? null : numericSensorValue(d);
    return {
      label: d === air ? 'PM2.5' : '滤芯',
      value: value == null ? null : readingNumber(value, sensorPrecision(d)) + (d === filter ? d.unit ?? '' : ''),
    };
  });
});
</script>

<template>
  <span v-for="reading in readings" :key="reading.label">
    {{ reading.label }} <span v-if="reading.value == null" role="img" aria-label="没有读数">—</span><template v-else>{{ reading.value }}</template>
  </span>
</template>
