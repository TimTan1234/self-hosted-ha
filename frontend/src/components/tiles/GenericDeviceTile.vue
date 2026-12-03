<script setup lang="ts">
import { computed } from 'vue';
import type { Device } from '@/api/types';
import { useRoomsStore } from '@/stores/rooms';
import { effectiveDisplayType, resolveDeviceIcon } from '@/utils/deviceMeta';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: Device;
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
  return `${prefix}${offline.value ? '离线' : '在线（只读）'}`;
});
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="resolveDeviceIcon(device)"
    :device-type="effectiveDisplayType(device)"
    :offline="offline"
    read-only
    @open="emit('open', device.alias)"
  />
</template>
