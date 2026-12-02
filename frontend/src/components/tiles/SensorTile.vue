<script setup lang="ts">
import { computed } from 'vue';
import type { SensorDevice } from '@/api/types';
import { useRoomsStore } from '@/stores/rooms';
import { formatSensorValue, resolveDeviceIcon } from '@/utils/deviceMeta';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: SensorDevice;
    context?: 'home' | 'room';
    forceOffline?: boolean;
  }>(),
  {
    context: 'room',
    forceOffline: undefined,
  },
);

const emit = defineEmits<{ open: [alias: string] }>();
const roomsStore = useRoomsStore();

const offline = computed(() => props.forceOffline ?? !props.device.available);

const statusText = computed(() => {
  const roomName = roomsStore.roomById(props.device.room)?.name;
  const prefix = props.context === 'home' && roomName ? `${roomName} · ` : '';
  if (offline.value) return `${prefix}离线`;
  return `${prefix}${formatSensorValue(props.device)}`;
});
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="resolveDeviceIcon(device)"
    device-type="sensor"
    :offline="offline"
    read-only
    @open="emit('open', device.alias)"
  />
</template>
