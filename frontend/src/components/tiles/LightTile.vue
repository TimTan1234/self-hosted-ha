<script setup lang="ts">
import { computed } from 'vue';
import { mdiPower } from '@mdi/js';
import type { LightDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { kelvinToRgb } from '@/utils/colorTemp';
import { resolveDeviceIcon, resolveLightFixtureIcon } from '@/utils/deviceMeta';
import { resolveLightFixture } from '@/utils/lightFixture';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: LightDevice;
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

const iconPath = computed(() => {
  if (props.device.icon) return resolveDeviceIcon(props.device);
  const fixture = resolveLightFixture(
    props.device,
    ui.getLightFixtureOverride(props.device.alias),
  );
  return resolveLightFixtureIcon(fixture, props.device.on);
});

const pending = computed(() => props.forcePending ?? devicesStore.isDevicePending(props.device.alias));
const offline = computed(() => props.forceOffline ?? devicesStore.isDeviceOffline(props.device.alias));
const errorFlash = computed(() => props.forceError ?? devicesStore.hasDeviceErrorFlash(props.device.alias));

const lampRgb = computed(() => kelvinToRgb(props.device.color_temp_k));
const tileStyle = computed(() => {
  if (!props.device.on) return undefined;
  return {
    '--tile-lamp-rgb': `${lampRgb.value.r}, ${lampRgb.value.g}, ${lampRgb.value.b}`,
  };
});

const meterScale = computed(() => {
  if (!props.device.on) return 0;
  const pct = props.device.brightness ?? 100;
  return Number((Math.max(0, Math.min(100, pct)) / 100).toFixed(3));
});

const statusText = computed(() => {
  const roomName = roomsStore.roomById(props.device.room)?.name;
  const prefix = props.context === 'home' && roomName ? `${roomName} · ` : '';
  if (pending.value) return `${prefix}同步中…`;
  if (errorFlash.value) return `${prefix}执行失败`;
  if (offline.value) return `${prefix}设备离线`;
  if (!props.device.on) return `${prefix}已关闭`;
  return props.device.brightness !== null
    ? `${prefix}开启 · 亮度 ${Math.round(props.device.brightness)}%`
    : `${prefix}已开启`;
});
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="iconPath"
    device-type="light"
    :active="device.on"
    :pending="pending"
    :offline="offline"
    :error-flash="errorFlash"
    :tile-style="tileStyle"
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

    <template v-if="device.on && device.brightness !== null" #below-status>
      <div class="tile-meter" aria-hidden="true">
        <div
          class="tile-meter-fill"
          :style="{ transform: `scaleX(${meterScale})` }"
        />
      </div>
    </template>
  </DeviceTileShell>
</template>

<style scoped>
.tile-meter {
  margin-top: 10px;
  height: 4px;
  border-radius: 2px;
  background: var(--color-bg-subtle);
  overflow: hidden;
}

.tile-meter-fill {
  width: 100%;
  height: 100%;
  border-radius: 2px;
  background: rgb(var(--tile-lamp-rgb, 232, 93, 42));
  transform-origin: left center;
}

@media (prefers-reduced-motion: no-preference) {
  .tile-meter-fill {
    transition: transform var(--duration-fast) var(--ease-out);
  }
}
</style>
