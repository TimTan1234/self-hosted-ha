<script setup lang="ts">
import { computed } from 'vue';
import type { VehicleDevice } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { formatVehicleCharging, resolveDeviceIcon } from '@/utils/deviceMeta';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: VehicleDevice;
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

const pending = computed(
  () => props.forcePending ?? devicesStore.isDevicePending(props.device.alias),
);
const offline = computed(
  () => props.forceOffline ?? devicesStore.isDeviceOffline(props.device.alias),
);
const errorFlash = computed(
  () => props.forceError ?? devicesStore.hasDeviceErrorFlash(props.device.alias),
);

const chargingLabel = computed(() => formatVehicleCharging(props.device.charging));

const socPct = computed(() =>
  typeof props.device.soc === 'number' && Number.isFinite(props.device.soc)
    ? Math.max(0, Math.min(100, Math.round(props.device.soc)))
    : null,
);

const statusText = computed(() => {
  const roomName = roomsStore.roomById(props.device.room)?.name;
  const prefix = props.context === 'home' && roomName ? `${roomName} · ` : '';
  if (pending.value) return `${prefix}同步中…`;
  if (errorFlash.value) return `${prefix}执行失败`;
  if (offline.value) return `${prefix}离线`;
  const parts: string[] = [
    socPct.value !== null ? `${socPct.value}%` : '—',
    typeof props.device.range_km === 'number' ? `${Math.round(props.device.range_km)} km` : '— km',
    chargingLabel.value,
  ];
  return `${prefix}${parts.join(' · ')}`;
});

const socScale = computed(() =>
  socPct.value === null ? 0 : Number((socPct.value / 100).toFixed(3)),
);
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="resolveDeviceIcon(device)"
    device-type="vehicle"
    :active="device.charging === true"
    :pending="pending"
    :offline="offline"
    :error-flash="errorFlash"
    @open="emit('open', device.alias)"
  >
    <template #corner>
      <span
        v-if="!pending && !offline && !errorFlash"
        class="vehicle-badge"
        :data-charging="device.charging === true || undefined"
      >
        {{ chargingLabel }}
      </span>
    </template>

    <template v-if="!offline && socPct !== null" #below-status>
      <div class="soc-meter" aria-hidden="true">
        <div class="soc-meter-fill" :style="{ transform: `scaleX(${socScale})` }" />
        <span
          v-if="device.target_soc !== null"
          class="soc-target-mark"
          :style="{ left: `${Math.max(0, Math.min(100, device.target_soc))}%` }"
        />
      </div>
    </template>
  </DeviceTileShell>
</template>

<style scoped>
.vehicle-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 8px;
  border-radius: var(--radius-pill);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  border: 1px solid var(--color-border);
  white-space: nowrap;
  text-box: trim-both cap alphabetic;
}

.vehicle-badge[data-charging] {
  background: var(--color-ok-soft);
  color: var(--color-ok);
  border-color: color-mix(in srgb, var(--color-ok) 35%, transparent);
}

.soc-meter {
  position: relative;
  margin-top: 10px;
  height: 5px;
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
  overflow: visible;
}

.soc-meter-fill {
  width: 100%;
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--color-ok);
  transform-origin: left center;
}

.soc-target-mark {
  position: absolute;
  top: -2px;
  width: 2px;
  height: 9px;
  border-radius: var(--radius-pill);
  background: var(--color-ink);
  transform: translateX(-50%);
}
</style>
