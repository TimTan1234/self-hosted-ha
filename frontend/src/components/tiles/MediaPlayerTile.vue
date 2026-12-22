<script setup lang="ts">
import { computed } from 'vue';
import type { MediaPlayerDevice } from '@/api/types';
import PlaybackButton from '@/components/controls/PlaybackButton.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { resolveDeviceIcon } from '@/utils/deviceMeta';
import { mediaStatus, mediaVolume } from '@/utils/media';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(defineProps<{
  device: MediaPlayerDevice;
  context: 'home' | 'room';
  forceOffline?: boolean;
  forcePending?: boolean;
  forceError?: boolean;
}>(), { forceOffline: undefined, forcePending: undefined, forceError: undefined });
const emit = defineEmits<{ open: [alias: string] }>();
const devices = useDevicesStore();
const rooms = useRoomsStore();
const offline = computed(() => props.forceOffline ?? devices.isDeviceOffline(props.device.alias));
const pending = computed(() => props.forcePending ?? devices.isDevicePending(props.device.alias));
const error = computed(() => props.forceError ?? devices.hasDeviceErrorFlash(props.device.alias));
const status = computed(() => {
  const d = props.device;
  const volume = mediaVolume(d);
  const prefix = props.context === 'home' ? rooms.roomById(d.room)?.name : '';
  const state = offline.value ? '设备离线' : pending.value ? '同步中…' : mediaStatus(d);
  return [prefix, state, !offline.value && !pending.value && volume != null && '音量 ' + volume + '%']
    .filter(Boolean).join(' · ');
});
</script>

<template>
  <DeviceTileShell :name="device.name" :status-text="status" :icon-path="resolveDeviceIcon(device)"
    device-type="media_player" :active="!offline && device.state === 'playing'"
    :offline="offline" :pending="pending" :error-flash="error" :read-only="!device.actions.length"
    @open="emit('open', device.alias)">
    <template #corner>
      <PlaybackButton v-if="!offline && !pending && !error" :device="device" compact />
    </template>
  </DeviceTileShell>
</template>
