<script setup lang="ts">
import { computed } from 'vue';
import { mdiPower } from '@mdi/js';
import type { FanDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { resolveDeviceIcon } from '@/utils/deviceMeta';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: FanDevice;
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

const meterScale = computed(() => {
  if (!props.device.on || props.device.percentage === null) return 0;
  return Number((Math.max(0, Math.min(100, props.device.percentage)) / 100).toFixed(3));
});

const statusText = computed(() => {
  const roomName = roomsStore.roomById(props.device.room)?.name;
  const prefix = props.context === 'home' && roomName ? `${roomName} · ` : '';
  if (pending.value) return `${prefix}同步中…`;
  if (errorFlash.value) return `${prefix}执行失败`;
  if (offline.value) return `${prefix}设备离线`;
  if (!props.device.on) return `${prefix}已关闭`;
  if (props.device.percentage !== null) return `${prefix}风速 ${props.device.percentage}%`;
  if (props.device.preset_mode) return `${prefix}${props.device.preset_mode}`;
  return `${prefix}运行中`;
});
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="resolveDeviceIcon(device)"
    device-type="fan"
    :active="device.on"
    :pending="pending"
    :offline="offline"
    :error-flash="errorFlash"
    @open="emit('open', device.alias)"
  >
    <template #icon>
      <MdiIcon
        :path="resolveDeviceIcon(device)"
        :size="20"
        class="fan-glyph"
      />
    </template>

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

    <template v-if="device.on && device.percentage !== null" #below-status>
      <div class="fan-meter" aria-hidden="true">
        <div
          class="fan-meter-fill"
          :style="{ transform: `scaleX(${meterScale})` }"
        />
      </div>
    </template>
  </DeviceTileShell>
</template>

<style scoped>
.fan-meter {
  margin-top: 10px;
  height: 4px;
  border-radius: 2px;
  background: var(--color-bg-subtle);
  overflow: hidden;
}

.fan-meter-fill {
  width: 100%;
  height: 100%;
  border-radius: 2px;
  background: var(--color-accent);
  transform-origin: left center;
}

@media (prefers-reduced-motion: no-preference) {
  .fan-meter-fill {
    transition: transform var(--duration-fast) var(--ease-out);
  }
}
</style>
