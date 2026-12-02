<script setup lang="ts">
import { computed } from 'vue';
import type { BinarySensorDevice } from '@/api/types';
import { useRelativeTime } from '@/composables/useRelativeTime';
import { useRoomsStore } from '@/stores/rooms';
import { formatBinarySensorState, resolveDeviceIcon } from '@/utils/deviceMeta';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: BinarySensorDevice;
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
const relTime = useRelativeTime(() => props.device.last_changed);

const offline = computed(() => props.forceOffline ?? !props.device.available);

const statusText = computed(() => {
  const roomName = roomsStore.roomById(props.device.room)?.name;
  const prefix = props.context === 'home' && roomName ? `${roomName} · ` : '';
  if (offline.value) return `${prefix}离线`;
  const stateLabel = formatBinarySensorState(props.device);
  return relTime.value ? `${prefix}${stateLabel} · ${relTime.value}` : `${prefix}${stateLabel}`;
});
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="resolveDeviceIcon(device)"
    device-type="binary_sensor"
    :active="!offline && device.active"
    :offline="offline"
    read-only
    @open="emit('open', device.alias)"
  />
</template>
