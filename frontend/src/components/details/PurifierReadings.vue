<script setup lang="ts">
import { computed } from 'vue';
import { useDevicesStore } from '@/stores/devices';
import { formatSensorValue } from '@/utils/deviceMeta';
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
    const percent = valid && d === filter && d.unit === '%' ? Number(d.value) : null;
    return {
      label: d === air ? '室内 PM2.5' : d.name,
      value: valid ? formatSensorValue(d) : '暂无读数',
      percent: percent != null && percent >= 0 && percent <= 100 ? percent : null,
    };
  });
});
</script>

<template>
  <section v-if="readings.length" class="readings" aria-label="同房间空气与滤芯">
    <div v-for="reading in readings" :key="reading.label">
      <span>{{ reading.label }}</span>
      <strong class="tabular-nums">{{ reading.value }}</strong>
      <progress v-if="reading.percent != null" :aria-label="reading.label" :value="reading.percent" max="100" />
    </div>
  </section>
</template>

<style scoped>
.readings { display: flex; gap: 12px; }
.readings div {
  flex: 1;
  padding: 18px 22px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: linear-gradient(115deg, var(--color-cool-soft), var(--color-surface));
}
span { color: var(--color-ink-muted); font-size: var(--text-sm); }
strong { display: block; margin-top: 6px; font-size: 26px; font-weight: 550; }
progress { width: 100%; height: 7px; accent-color: var(--color-ok); }
</style>
