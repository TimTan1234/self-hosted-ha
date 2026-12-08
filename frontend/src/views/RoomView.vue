<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type {
  ClimateDevice,
  EVChargerDevice,
  SensorDevice,
  VehicleDevice,
} from '@/api/types';
import ConnectionPill from '@/components/ConnectionPill.vue';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import {
  effectiveDisplayType,
  formatClimateTarget,
  formatSensorValue,
  isControllableActive,
} from '@/utils/deviceMeta';
import { filterVisibleGridDevices } from '@/utils/deviceGroups';

const KioskRoomView = defineAsyncComponent(
  () => import('@/components/kiosk/KioskRoomView.vue'),
);

const route = useRoute();
const router = useRouter();
const ui = useUiStore();
const roomsStore = useRoomsStore();
const devicesStore = useDevicesStore();

const activeRoomId = computed(() => {
  const param = typeof route.params.id === 'string' ? route.params.id : '';
  if (param && roomsStore.roomById(param)) return param;
  if (ui.kioskMode && ui.kioskRoom && roomsStore.roomById(ui.kioskRoom)) return ui.kioskRoom;
  return roomsStore.rooms[0]?.id ?? '';
});

const activeRoom = computed(() => roomsStore.roomById(activeRoomId.value));

const allRoomDevices = computed(() =>
  Object.values(devicesStore.byAlias).filter((d) => d.room === activeRoomId.value),
);

const roomDevices = computed(() => {
  const list = filterVisibleGridDevices(allRoomDevices.value, devicesStore.byAlias);
  return [...list].sort((a, b) => {
    const aSensor = a.type === 'sensor' || a.type === 'binary_sensor' ? 1 : 0;
    const bSensor = b.type === 'sensor' || b.type === 'binary_sensor' ? 1 : 0;
    return aSensor - bSensor;
  });
});

const roomSubtitle = computed(() => {
  const list = allRoomDevices.value;
  if (!list.length) return '等待设备同步';
  const lightsOn = list.filter(
    (d) => effectiveDisplayType(d) === 'light' && isControllableActive(d),
  ).length;
  const climate = list.find((d) => d.type === 'climate') as ClimateDevice | undefined;
  const charger = list.find((d) => d.type === 'ev_charger') as EVChargerDevice | undefined;
  const vehicle = list.find((d) => d.type === 'vehicle') as VehicleDevice | undefined;
  const temp = list.find(
    (d) => d.type === 'sensor' && (d as SensorDevice).device_class === 'temperature',
  ) as SensorDevice | undefined;
  const parts: string[] = [];
  if (lightsOn > 0) parts.push(`${lightsOn} 盏灯开启`);
  if (climate && climate.mode && climate.mode !== 'off') {
    parts.push(`${climate.name} ${formatClimateTarget(climate)}`);
  }
  if (charger && charger.status === 'charging' && typeof charger.power_kw === 'number') {
    parts.push(`充电 ${charger.power_kw.toFixed(1)} kW`);
  }
  if (vehicle && typeof vehicle.soc === 'number') {
    parts.push(`车辆电量 ${Math.round(vehicle.soc)}%`);
  }
  if (temp && temp.value !== null) parts.push(formatSensorValue(temp));
  return parts.length ? parts.join(' · ') : `共 ${list.length} 台设备`;
});

function openDevice(alias: string): void {
  void router.push({ name: 'device', params: { alias }, query: route.query });
}
</script>

<template>
  <KioskRoomView v-if="ui.kioskMode" :room-id="activeRoomId" />

  <div v-else class="room-page">
    <header class="room-header">
      <div>
        <h1>{{ activeRoom?.name ?? '房间设备' }}</h1>
        <p class="room-sub tabular-nums">{{ roomSubtitle }}</p>
      </div>
      <div class="room-header-actions">
        <ConnectionPill />
      </div>
    </header>

    <nav class="room-tabs" aria-label="房间切换">
      <RouterLink
        v-for="room in roomsStore.rooms"
        :key="room.id"
        :aria-current="room.id === activeRoomId ? 'page' : undefined"
        :to="{ name: 'room', params: { id: room.id }, query: route.query }"
        class="room-tab"
        :data-active="room.id === activeRoomId || undefined"
      >
        {{ room.name }}
      </RouterLink>
    </nav>

    <p v-if="!roomDevices.length" class="empty-note">该房间暂无设备</p>

    <div v-else class="device-grid">
      <DeviceTile
        v-for="dev in roomDevices"
        :key="dev.alias"
        :device="dev"
        context="room"
        @open="openDevice"
      />
    </div>
  </div>
</template>

<style scoped>
.room-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.room-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.room-header-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.room-header h1 {
  font-size: var(--text-xl);
  font-weight: 600;
}

.room-sub {
  margin-top: 2px;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

.room-tabs {
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 4px;
}

.room-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 16px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  text-box: trim-both cap alphabetic;
}

.room-tab[data-active] {
  background: var(--color-ink);
  border-color: var(--color-ink);
  color: var(--color-bg);
}

.empty-note {
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
}

.device-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-3);
}

@media (min-width: 640px) {
  .device-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--space-4);
  }
}
</style>
