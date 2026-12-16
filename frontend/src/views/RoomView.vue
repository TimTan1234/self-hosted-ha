<script setup lang="ts">
import { computed, defineAsyncComponent, inject, ref, watch } from 'vue';
import { routerViewLocationKey, useRoute, useRouter } from 'vue-router';
import type {
  ClimateDevice,
  Device,
  Scene,
  EVChargerDevice,
  SensorDevice,
  VehicleDevice,
} from '@/api/types';
import DeviceVisualStage from '@/components/stages/DeviceVisualStage.vue';
import { roomMetrics, roomStyleFor } from '@/utils/roomMetrics';
import RoomLandscape from '@/components/RoomLandscape.vue';
import SceneChip from '@/components/tiles/SceneChip.vue';
import { useScenesStore } from '@/stores/scenes';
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
  isAirPurifierDevice,
} from '@/utils/deviceMeta';
import { filterVisibleGridDevices } from '@/utils/deviceGroups';

const KioskRoomView = defineAsyncComponent(
  () => import('@/components/kiosk/KioskRoomView.vue'),
);

const route = useRoute();
const router = useRouter();
const renderedRoute = inject(routerViewLocationKey, computed(() => route));
const ui = useUiStore();
const roomsStore = useRoomsStore();
const devicesStore = useDevicesStore();

const activeRoomId = computed(() => {
  const param = renderedRoute.value.params.id;
  if (typeof param === 'string' && param && roomsStore.roomById(param)) return param;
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

const roomTabs = ref<HTMLElement>();
watch([roomTabs, activeRoomId, () => roomsStore.rooms.length], () => {
  const tabs = roomTabs.value;
  const active = tabs?.querySelector<HTMLElement>('[data-active]');
  if (!tabs || !active || tabs.scrollWidth <= tabs.clientWidth) return;
  const box = tabs.getBoundingClientRect();
  const item = active.getBoundingClientRect();
  if (item.left < box.left || item.right > box.right) {
    tabs.scrollLeft += item.left - box.left - (box.width - item.width) / 2;
  }
}, { flush: 'post' });

const scenes = useScenesStore();
const classic = ref(false);
try { classic.value = localStorage.getItem('ha_room_layout') === 'classic'; } catch { /* private mode */ }
function switchLayout() {
  classic.value = !classic.value;
  try { localStorage.setItem('ha_room_layout', classic.value ? 'classic' : 'landscape'); } catch { /* session only */ }
}

const localScenes = computed(() => scenes.scenes.filter(s => scenes.localTo(s, activeRoomId.value)));
const deviceGroups = computed(() => {
  const list = roomDevices.value;
  if (classic.value) return [{ label: '', devices: list }];
  if (activeRoomId.value.startsWith('bedroom') && list.length <= 4) {
    return [{ label: '卧室设备', devices: list }];
  }
  const favorite = list.filter(d => d.favorite);
  const rest = list.filter(d => !d.favorite);
  const readings = rest.filter(d => d.type === 'sensor' || d.type === 'binary_sensor');
  const controls = rest.filter(d => !readings.includes(d));
  const gaming = activeRoomId.value === 'gaming_room';
  const lights = gaming ? controls.filter(d => effectiveDisplayType(d) === 'light') : [];
  return [
    { label: '常用设备', devices: favorite },
    { label: '房间照明', devices: lights },
    { label: favorite.length ? '其他设备' : '设备控制', devices: controls.filter(d => !lights.includes(d)) },
    { label: '环境与读数', devices: readings },
  ].filter(g => g.devices.length);
});

const confirmed = (d: Device) => !devicesStore.isDeviceOffline(d.alias) && !devicesStore.isDevicePending(d.alias);
const roomStyle = computed(() => roomStyleFor(activeRoomId.value));
const metrics = computed(() => roomMetrics(activeRoomId.value, allRoomDevices.value, confirmed));

const summary = computed(() => {
  const list = allRoomDevices.value;
  const known = list.filter(confirmed);
  const lights = known.filter(d => effectiveDisplayType(d) === 'light');
  const parts = [];
  if (lights.length) parts.push(lights.filter(isControllableActive).length + ' 盏灯开启');
  const fan = known.find(d => effectiveDisplayType(d) === 'fan' && !isAirPurifierDevice(d));
  if (fan) parts.push(isControllableActive(fan) ? '风扇运行中' : '风扇已关闭');
  const unknown = list.length - known.length;
  if (unknown) parts.push(unknown + ' 台待确认');
  return parts.join('　·　');
});

function sceneSummary(scene: Scene): string {
  const counts = new Map<string, number>();
  for (const action of scene.actions) {
    const device = devicesStore.byAlias[action.device];
    if (!device || !['turn_on', 'turn_off'].includes(action.action)) return scene.actions.length + ' 项动作';
    const type = effectiveDisplayType(device);
    const target = type === 'light' ? '灯' : type === 'fan' && !isAirPurifierDevice(device) ? '风扇' : '';
    if (!target) return scene.actions.length + ' 项动作';
    const key = (action.action === 'turn_on' ? '开' : '关') + target;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, count]) => key.endsWith('灯')
    ? key[0] + ' ' + count + ' 盏灯' : count > 1 ? key + ' × ' + count : key).join(' · ');
}

const roomSubtitle = computed(() => {
  const list = allRoomDevices.value.filter(d => !devicesStore.isDeviceOffline(d.alias) && !devicesStore.isDevicePending(d.alias));
  const unknown = allRoomDevices.value.length - list.length;
  if (!list.length && unknown) return unknown + ' 台状态待确认';
  if (!list.length) return '等待设备同步';
  const lightsOn = list.filter(
    (d) => effectiveDisplayType(d) === 'light' && isControllableActive(d),
  ).length;
  const climate = list.find((d) => d.type === 'climate') as ClimateDevice | undefined;
  const charger = list.find((d) => d.type === 'ev_charger') as EVChargerDevice | undefined;
  const vehicle = list.find((d) => d.type === 'vehicle') as VehicleDevice | undefined;
  const temp = list.find(
    (d) => d.room !== 'other' && d.type === 'sensor' && (d as SensorDevice).device_class === 'temperature',
  ) as SensorDevice | undefined;
  const parts: string[] = [];
  if (unknown) parts.push(unknown + ' 台状态待确认');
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
  const humidity = list.find(d => 'device_class' in d && d.device_class === 'humidity') as SensorDevice | undefined;
  if (humidity?.value != null) parts.push('湿度 ' + formatSensorValue(humidity));
  const pm = list.find(d => d.alias.endsWith('.pm25') && d.type === 'sensor') as SensorDevice | undefined;
  if (pm?.value != null) parts.push('PM2.5 ' + formatSensorValue(pm));
  return parts.length ? parts.join(' · ') : `共 ${list.length} 台设备`;
});

function showModel(d: Device) {
  return !classic.value && ['living', 'bedroom'].includes(roomStyle.value) &&
    (['light', 'fan', 'purifier'].includes(effectiveDisplayType(d)) || isAirPurifierDevice(d));
}

function openDevice(alias: string): void {
  void router.push({ name: 'device', params: { alias }, query: route.query });
}
</script>

<template>
  <KioskRoomView v-if="ui.kioskMode" :room-id="activeRoomId" />

  <div v-else class="room-page" :data-space="roomStyle" :class="{ landscape: !classic }">
    <header class="room-header">
      <RoomLandscape v-if="!classic" class="room-art" :room="activeRoomId" :devices="allRoomDevices" />
      <div class="room-copy">
        <h1>{{ activeRoom?.name ?? '房间设备' }}</h1>
        <template v-if="!classic && metrics.length">
          <p v-if="summary" class="room-sub tabular-nums">{{ summary }}</p>
          <div class="room-metrics">
            <button v-for="item in metrics" :key="item.alias" type="button" @click="openDevice(item.alias)"
              title="查看详情">
              <span>{{ item.label }}</span>
              <strong class="tabular-nums">{{ item.value }}</strong>
            </button>
          </div>
        </template>
        <p v-else class="room-sub tabular-nums">{{ roomSubtitle }}</p>
      </div>
      <div class="room-header-actions">
        <ConnectionPill />
      </div>
    </header>

    <nav ref="roomTabs" class="room-tabs" aria-label="房间切换">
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
      <button class="layout-switch" @click="switchLayout">{{ classic ? '空间视图' : '简洁视图' }}</button>
    </nav>

    <p v-if="!roomDevices.length" class="empty-note">该房间暂无设备</p>

    <section v-if="!classic && localScenes.length" class="room-scenes">
      <h2>本房间场景</h2>
      <div class="scene-list">
        <div v-for="scene in localScenes" :key="scene.id" class="room-scene">
          <SceneChip :scene="scene" />
          <span>{{ sceneSummary(scene) }}</span>
        </div>
      </div>
    </section>
    <section v-for="group in deviceGroups" :key="group.label">
      <h2 v-if="group.label">{{ group.label }}</h2>
      <div class="device-grid" :class="{ pair: !classic && group.devices.length === 2 }">
        <template v-for="dev in group.devices" :key="dev.alias">
          <div v-if="showModel(dev)" class="featured-device">
            <DeviceTile :device="dev" context="room" @open="openDevice" />
            <div class="device-portrait" aria-hidden="true" inert>
              <DeviceVisualStage :device="dev" :offline="!confirmed(dev)" :selectable="false" />
            </div>
          </div>
          <DeviceTile v-else :device="dev" context="room" @open="openDevice" />
        </template>
      </div>
    </section>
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
.scene-list { display: flex; flex-wrap: wrap; gap: 12px; }
.room-scene {
  display: flex; gap: 14px; align-items: center; flex-wrap: wrap;
  color: var(--color-ink); flex: 1 1 360px;
}
.room-scene > span { font-size: 14px; color: var(--color-ink-muted); }
.room-metrics { display: flex; gap: 14px; margin-top: 22px; }
.room-metrics button {
  display: grid; gap: 4px; text-align: left; min-width: 0; overflow-wrap: anywhere;
  border: 0; background: transparent; padding: 0; color: inherit;
}
.room-metrics button + button { border-left: 1px solid #95a4b95c; padding-left: 18px; }
.room-metrics span { font-size: 14px; }
.room-metrics strong { font-size: 18px; font-weight: 500; }
.room-metrics button:hover span { text-decoration: underline; text-underline-offset: 4px; }
@media (min-width: 640px) {
  .device-grid.pair { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (min-width: 960px) {
  .landscape[data-space="studio"] .room-header { background: linear-gradient(110deg,#192c42,#343858 68%,#1f2a40); }
  .landscape[data-space="living"] .room-header { background: linear-gradient(115deg,#173744,#405f60); }
  .landscape[data-space="bedroom"] .room-header { background: linear-gradient(115deg,#332e47,#654557); }
  .room-metrics { gap: clamp(14px, 2vw, 26px); }
  .room-metrics button + button { padding-left: clamp(14px, 2vw, 26px); }
  .room-metrics span { color: #d2ddea; }
  .room-metrics strong { color: #ffda9f; font-size: clamp(19px, 1.75vw, 24px); }
  .room-scene { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 18px; padding: 10px 16px 10px 10px; }
  .room-scene :deep(.scene-chip-group) { background: var(--color-accent-soft); color: var(--color-accent-text); border-color: transparent; }
  .room-scene :deep(.scene-chip-group:hover) { border-color: var(--color-accent); }
  .room-scene :deep(.scene-chip-info) { color: inherit; }
}
h2 { font-size: 19px; margin-bottom: 12px; }
.layout-switch {
  background: transparent; white-space: nowrap; margin-left: auto; color: var(--color-ink-muted); border: 1px solid var(--color-border); border-radius: 24px;
  padding: 0 16px; min-height: 44px; font-size: 14px;
}
.featured-device { position: relative; min-width: 0; }
.featured-device :deep(.tile) { height: 100%; }
.device-portrait { display: none; }
@media (min-width: 960px) {
  .device-portrait {
    display: block; position: absolute; inset: 36px 16% auto;
    pointer-events: none; height: 128px;
  }
  .device-portrait :deep(.hw-stage) { background: none; border: none; height: 128px; }
  .device-portrait :deep(.hw-stage-caption) { display: none; }
  .featured-device :deep(.tile-body) { margin-top: 98px; }
  .featured-device :deep(.tile-name) { font-size: 19px; }
  .featured-device :deep(.tile) { border-radius: 22px; padding: 18px 22px; }
  .featured-device :deep(.tile[data-type="fan"][data-on="true"]) {
    background: color-mix(in srgb, var(--color-cool) 10%, var(--color-surface));
    border-color: color-mix(in srgb, var(--color-cool) 28%, var(--color-border));
  }
  .landscape .room-tabs { flex-wrap: wrap; overflow: visible; }
  [data-space="living"] .pair .device-portrait { inset: 14px 16% auto 31%; }
  [data-space="living"] .pair .featured-device :deep(.tile-body) { margin-top: 30px; }
  [data-space="living"] .pair .featured-device :deep(.tile-open-btn) { width: 39%; }
  .featured-device :deep(.hw-stage-light[data-fixture="ceiling"] svg) { transform: translateY(14px); }
  .featured-device :deep(.tile[data-on="false"]) + .device-portrait { opacity: .82; }
}
.room-art { display: none; }
.landscape .room-tabs { order: -1; }
@media (min-width: 960px) {
  .landscape { gap: 24px; }
  .landscape .room-header {
    position: relative; isolation: isolate; overflow: hidden;
    min-height: 240px; padding: 30px 34px;
    background: linear-gradient(110deg, #203448, #2d4151);
    color: #fff; border-radius: 24px; align-items: center;
  }
  .landscape .room-header h1 { font-size: 38px; letter-spacing: -.02em; }
  .landscape .room-copy { width: 48%; overflow-wrap: anywhere; }
  .landscape .room-sub { margin-top: 8px; color: #d6e3eb; font-size: 16px; line-height: 1.8; }
  .landscape .room-header-actions { color: var(--color-ink); }


  .landscape .room-art {
    display: block; position: absolute; z-index: -1; width: 52%; height: auto; max-height: 100%;
    bottom: 0; right: 0;
  }
}

@media (max-width: 959px) {
  .room-tabs { scrollbar-width: none; padding-bottom: 0; }
  .room-tabs::-webkit-scrollbar { display: none; }
  .room-copy { min-width: 0; overflow-wrap: anywhere; }
  .landscape .room-header {
    position: relative; isolation: isolate; overflow: hidden;
    padding: 16px; border-radius: 20px; background: #203448; color: white;
  }
  .landscape .room-copy { width: 100%; }
  .landscape .room-header h1 { padding-right: 106px; font-size: 21px; }
  .landscape .room-header-actions { position: absolute; top: 12px; right: 12px; color: var(--color-ink); }
  .landscape .room-header:has([data-conn="offline"]) .room-header-actions { position: static; }
  .landscape .room-header:has([data-conn="offline"]) h1 { padding-right: 0; }
  .landscape .room-sub { color: #d2ddea; margin-top: 10px; }
  .room-metrics { flex-wrap: wrap; gap: 10px; }
  .room-metrics button { min-height: 44px; }
  .room-metrics button + button { padding-left: 10px; }
  .room-metrics span { color: #d2ddea; font-size: 13px; }
  .room-metrics strong { color: #ffda9f; font-size: 16px; }
  .room-art {
    display: block; position: absolute; z-index: -1; right: 0; bottom: 0;
    width: 62%; opacity: .5; mask-image: linear-gradient(to right,transparent,black);
  }
  .room-scene { flex-direction: column; align-items: start; gap: 6px; }
  .room-scene > span { padding-left: 10px; font-size: 13px; }
}

</style>
