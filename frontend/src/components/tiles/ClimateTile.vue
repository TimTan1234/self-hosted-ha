<script setup lang="ts">
import { computed } from 'vue';
import { mdiPower } from '@mdi/js';
import type { ClimateDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import {
  formatClimateTarget,
  formatHvacAction,
  formatHvacMode,
  resolveDeviceIcon,
} from '@/utils/deviceMeta';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: ClimateDevice;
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

const pending = computed(() => props.forcePending ?? devicesStore.isDevicePending(props.device.alias));
const offline = computed(() => props.forceOffline ?? devicesStore.isDeviceOffline(props.device.alias));
const errorFlash = computed(() => props.forceError ?? devicesStore.hasDeviceErrorFlash(props.device.alias));

const isOn = computed(() => Boolean(props.device.mode && props.device.mode !== 'off'));
const canPowerToggle = computed(() => props.device.actions.includes('set_mode'));

const statusText = computed(() => {
  const roomName = roomsStore.roomById(props.device.room)?.name;
  const prefix = props.context === 'home' && roomName ? `${roomName} · ` : '';
  if (pending.value) return `${prefix}同步中…`;
  if (errorFlash.value) return `${prefix}执行失败`;
  if (offline.value) return `${prefix}设备离线`;

  const currentStr =
    props.device.current_temp !== null ? `${props.device.current_temp.toFixed(1)}°` : '--';

  if (!isOn.value) {
    return `${prefix}已关闭 · 室温 ${currentStr}`;
  }

  const targetStr = formatClimateTarget(props.device);
  const actLabel =
    formatHvacAction(props.device.hvac_action) || formatHvacMode(props.device.mode);
  if (props.context === 'home') {
    return `${prefix}${actLabel} ${targetStr}`;
  }
  return `${actLabel} · 室温 ${currentStr} / 目标 ${targetStr}`;
});
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="resolveDeviceIcon(device)"
    device-type="climate"
    :active="isOn"
    :mode-attr="device.mode"
    :pending="pending"
    :offline="offline"
    :error-flash="errorFlash"
    @open="emit('open', device.alias)"
  >
    <template v-if="canPowerToggle" #corner>
      <button
        type="button"
        class="tile-power-btn"
        :data-active="isOn ? 'true' : 'false'"
        :data-mode="device.mode || undefined"
        :data-pending="pending ? 'true' : 'false'"
        :data-error="errorFlash ? 'true' : 'false'"
        :aria-pressed="isOn"
        :aria-label="`${isOn ? '关闭' : '开启'}${device.name}`"
        :disabled="offline"
        @click="devicesStore.toggleDevicePower(device.alias)"
      >
        <MdiIcon :path="mdiPower" :size="18" />
      </button>
    </template>
  </DeviceTileShell>
</template>
