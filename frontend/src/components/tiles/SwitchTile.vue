<script setup lang="ts">
import { computed } from 'vue';
import { mdiPower } from '@mdi/js';
import type { SwitchDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { effectiveDisplayType, resolveDeviceIcon } from '@/utils/deviceMeta';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: SwitchDevice;
    context?: 'home' | 'room';
    forcePending?: boolean;
    forceOffline?: boolean;
    forceError?: boolean;
  }>(),
  {
    context: 'room',
    forcePending: undefined,
    forceOffline: undefined,
    forceError: undefined,
  },
);

const emit = defineEmits<{ open: [alias: string] }>();
const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();
const ui = useUiStore();

const visualType = computed(() => effectiveDisplayType(props.device));
const iconPath = computed(() =>
  resolveDeviceIcon(props.device, ui.getLightFixtureOverride(props.device.alias)),
);

const pending = computed(() => props.forcePending ?? devicesStore.isDevicePending(props.device.alias));
const offline = computed(() => props.forceOffline ?? devicesStore.isDeviceOffline(props.device.alias));
const errorFlash = computed(() => props.forceError ?? devicesStore.hasDeviceErrorFlash(props.device.alias));

const statusText = computed(() => {
  const roomName = roomsStore.roomById(props.device.room)?.name;
  const prefix = props.context === 'home' && roomName ? `${roomName} · ` : '';
  if (pending.value) return `${prefix}同步中…`;
  if (errorFlash.value) return `${prefix}执行失败`;
  if (offline.value) return `${prefix}设备离线`;
  return `${prefix}${props.device.on ? '已开启' : '已关闭'}`;
});
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="iconPath"
    :device-type="visualType"
    :active="device.on"
    :pending="pending"
    :offline="offline"
    :error-flash="errorFlash"
    @open="emit('open', device.alias)"
  >
    <template #corner>
      <button
        type="button"
        class="tile-power-btn"
        :data-active="device.on ? 'true' : 'false'"
        :data-pending="pending ? 'true' : 'false'"
        :data-error="errorFlash ? 'true' : 'false'"
        :aria-pressed="device.on"
        :aria-label="`${device.on ? '关闭' : '开启'}${device.name}`"
        :disabled="offline"
        @click="devicesStore.toggleDevicePower(device.alias)"
      >
        <MdiIcon :path="mdiPower" :size="18" />
      </button>
    </template>
  </DeviceTileShell>
</template>
