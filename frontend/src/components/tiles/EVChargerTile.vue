<script setup lang="ts">
import { computed } from 'vue';
import type { EVChargerDevice } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import {
  formatChargeDuration,
  formatChargerStatus,
  resolveDeviceIcon,
} from '@/utils/deviceMeta';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: EVChargerDevice;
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
const isCharging = computed(() => props.device.status === 'charging');
const hasFaults = computed(() => props.device.faults.length > 0);

const cornerLabel = computed(() => {
  if (hasFaults.value) return '故障';
  if (props.device.schedule?.active) return '已预约';
  return formatChargerStatus(props.device.status);
});

const statusText = computed(() => {
  const roomName = roomsStore.roomById(props.device.room)?.name;
  const prefix = props.context === 'home' && roomName ? `${roomName} · ` : '';
  if (pending.value) return `${prefix}同步中…`;
  if (errorFlash.value) return `${prefix}执行失败`;
  if (offline.value) return `${prefix}离线`;
  const stateLabel = formatChargerStatus(props.device.status);
  if (typeof props.device.power_kw === 'number' && (isCharging.value || props.device.power_kw > 0)) {
    return `${prefix}${stateLabel} · ${props.device.power_kw.toFixed(1)} kW`;
  }
  return `${prefix}${stateLabel}`;
});

const sessionSummary = computed(() => {
  const energy =
    typeof props.device.session_energy_kwh === 'number'
      ? `${props.device.session_energy_kwh.toFixed(1)} kWh`
      : '— kWh';
  const dur = formatChargeDuration(props.device.charge_duration_s);
  return `${energy} · ${dur}`;
});
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="resolveDeviceIcon(device)"
    device-type="ev_charger"
    :active="isCharging"
    :pending="pending"
    :offline="offline"
    :error-flash="errorFlash"
    @open="emit('open', device.alias)"
  >
    <template #corner>
      <span
        v-if="!pending && !offline && !errorFlash"
        class="charger-pill"
        :data-fault="hasFaults || undefined"
        :data-charging="isCharging || undefined"
      >
        {{ cornerLabel }}
      </span>
    </template>

    <template v-if="!offline" #below-status>
      <p class="charger-sub tabular-nums">{{ sessionSummary }}</p>
    </template>
  </DeviceTileShell>
</template>

<style scoped>
.charger-pill {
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

.charger-pill[data-charging] {
  background: var(--color-ok-soft);
  color: var(--color-ok);
  border-color: color-mix(in srgb, var(--color-ok) 35%, transparent);
}

.charger-pill[data-fault] {
  background: var(--color-danger-soft);
  color: var(--color-danger);
  border-color: color-mix(in srgb, var(--color-danger) 40%, transparent);
}

.charger-sub {
  margin-top: 6px;
  font-size: var(--text-xs);
  color: var(--color-ink-subtle);
}
</style>
