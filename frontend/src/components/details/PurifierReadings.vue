<script setup lang="ts">
import { computed } from 'vue';
import { useDevicesStore } from '@/stores/devices';
import type { SensorDevice } from '@/api/types';

const props = defineProps<{ room: string }>();
const store = useDevicesStore();
const readings = computed(() => {
  const sensors = Object.values(store.byAlias).filter((d): d is SensorDevice =>
    d.room === props.room && d.type === 'sensor');
  const air = sensors.find(d => d.alias.endsWith('.pm25')) ?? sensors.find(d => d.device_class === 'pm25');
  const filter = sensors.find(d => d.alias.endsWith('.purifier_filter'));
  return [air, filter].filter((d): d is SensorDevice => !!d).map(d => {
    const valid = !store.isDeviceOffline(d.alias) && d.value != null && String(d.value).trim() !== '' && Number.isFinite(Number(d.value));
    return {
      label: d === air ? 'PM2.5' : '滤芯',
      value: valid ? String(d.value) + (d === filter ? d.unit ?? '' : '') : '—',
    };
  });
});
</script>

<template>
  <span v-for="reading in readings" :key="reading.label">{{ reading.label }} {{ reading.value }}</span>
</template>
