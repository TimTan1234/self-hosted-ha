<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import {
  mdiChevronDown,
  mdiFloorPlan,
  mdiPencilOutline,
  mdiPlus,
  mdiThermometer,
  mdiWaterPercent,
  mdiWeatherNight,
  mdiWhiteBalanceSunny,
} from '@mdi/js';
import type {
  ClimateDevice,
  Device,
  EVChargerDevice,
  SensorDevice,
  VehicleDevice,
} from '@/api/types';
import { roomMetrics, roomStyleFor } from '@/utils/roomMetrics';
import RoomLandscape from '@/components/RoomLandscape.vue';
import DeviceVisualStage from '@/components/stages/DeviceVisualStage.vue';
import HomeLandscape from '@/components/HomeLandscape.vue';
import ConnectionPill from '@/components/ConnectionPill.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import AssistantPendingCard from '@/components/assistant/AssistantPendingCard.vue';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import SceneChip from '@/components/tiles/SceneChip.vue';

const SceneEditorSheet = defineAsyncComponent(
  () => import('@/components/controls/SceneEditorSheet.vue'),
);
const FavoritesEditorDialog = defineAsyncComponent(
  () => import('@/components/controls/FavoritesEditorDialog.vue'),
);
import { useAssistantStore } from '@/stores/assistant';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useDiscoveryStore } from '@/stores/discovery';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useUiStore } from '@/stores/ui';
import {
  effectiveDisplayType,
  formatClimateTarget,
  formatHvacAction,
  formatSensorValue,
  isControllableActive,
  isAirPurifierDevice,
  resolveMdiName,
} from '@/utils/deviceMeta';
import { filterVisibleGridDevices } from '@/utils/deviceGroups';

const router = useRouter();
const assistantStore = useAssistantStore();
const connection = useConnectionStore();
const roomsStore = useRoomsStore();
const devicesStore = useDevicesStore();
const discoveryStore = useDiscoveryStore();
const scenesStore = useScenesStore();
const ui = useUiStore();

const UNASSIGNED_ROOM_ID = '__unassigned__';

const sceneEditorOpen = ref(false);
const favoritesEditorOpen = ref(false);
const selectedRoomId = ref<string>('all');

function moveRoomFocus(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const track = event.currentTarget as HTMLElement;
  const tabs = Array.from(track.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const index = tabs.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  let next: number;
  switch (event.key) {
    case 'ArrowRight': next = (index + 1) % tabs.length; break;
    case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
    case 'Home': next = 0; break;
    case 'End': next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabs[next].focus({ preventScroll: true });
  tabs[next].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  tabs[next].click();
}

const isDarkActive = computed(() => {
  if (ui.theme === 'dark') return true;
  if (ui.theme === 'light') return false;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  return false;
});

function toggleThemeQuick(): void {
  ui.setTheme(isDarkActive.value ? 'light' : 'dark');
}

const now = ref(new Date());
let clockTimer: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  clockTimer = setInterval(() => {
    now.value = new Date();
  }, 30_000);
});

onUnmounted(() => {
  if (clockTimer !== null) clearInterval(clockTimer);
});

const greeting = computed(() => {
  const hour = now.value.getHours();
  if (hour < 6) return '夜深了';
  if (hour < 11) return '早上好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
});

// Plain string formatting: constructing zh-CN Intl formatters costs ~15 ms on first paint.
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const pad2 = (n: number) => String(n).padStart(2, '0');
const clockText = computed(() => `${pad2(now.value.getHours())}:${pad2(now.value.getMinutes())}`);

const allDevices = computed(() => Object.values(devicesStore.byAlias));
const offlineDevices = computed(() => connection.controlsBlocked ? [] : allDevices.value.filter(d => !d.available));
const dateLabel = computed(() =>
  `${now.value.getMonth() + 1}月${now.value.getDate()}日星期${WEEKDAYS[now.value.getDay()]}`);
const isInitialLoading = computed(
  () =>
    !connection.lastSnapshotAt &&
    allDevices.value.length === 0 &&
    roomsStore.rooms.length === 0,
);

const outdoorSensors = computed(() => {
  const outdoorRoomIds = new Set(
    roomsStore.rooms.filter((r) => r.name.includes('室外')).map((r) => r.id),
  );
  if (outdoorRoomIds.size === 0) {
    return { temp: null as SensorDevice | null, humidity: null as SensorDevice | null };
  }
  let temp: SensorDevice | null = null;
  let humidity: SensorDevice | null = null;
  for (const dev of allDevices.value) {
    if (devicesStore.isDeviceOffline(dev.alias) || dev.type !== 'sensor' || !outdoorRoomIds.has(dev.room)) continue;
    const sensor = dev as SensorDevice;
    if (sensor.device_class === 'temperature' && !temp) temp = sensor;
    if (sensor.device_class === 'humidity' && !humidity) humidity = sensor;
  }
  return { temp, humidity };
});

const favoriteDevices = computed(() => {
  const list = filterVisibleGridDevices(
    allDevices.value.filter((d) => d.favorite),
    devicesStore.byAlias,
  );
  return [...list].sort((a, b) => {
    const ao = typeof a.favorite_order === 'number' ? a.favorite_order : Number.MAX_SAFE_INTEGER;
    const bo = typeof b.favorite_order === 'number' ? b.favorite_order : Number.MAX_SAFE_INTEGER;
    return ao - bo;
  });
});

const unassignedDevices = computed(() =>
  filterVisibleGridDevices(
    allDevices.value.filter((d) => !d.room),
    devicesStore.byAlias,
  ),
);

watch(
  () => unassignedDevices.value.length,
  (len) => {
    if (len === 0 && selectedRoomId.value === UNASSIGNED_ROOM_ID) {
      selectedRoomId.value = 'all';
    }
  },
);

const visibleHomeDevices = computed(() => {
  if (selectedRoomId.value === 'all') {
    return favoriteDevices.value;
  }
  if (selectedRoomId.value === UNASSIGNED_ROOM_ID) {
    return unassignedDevices.value;
  }
  return filterVisibleGridDevices(
    allDevices.value.filter((d) => d.room === selectedRoomId.value),
    devicesStore.byAlias,
  );
});

const deviceSectionTitle = computed(() => {
  if (selectedRoomId.value === 'all') return '常用设备';
  if (selectedRoomId.value === UNASSIGNED_ROOM_ID) return '未分配设备';
  return roomsStore.roomById(selectedRoomId.value)?.name ?? '房间设备';
});

const visibleScenes = computed(() => scenesStore.scenes.filter(scene =>
  selectedRoomId.value === 'all' || scenesStore.localTo(scene, selectedRoomId.value),
));

const devicesByRoom = computed(() => {
  const groups = new Map<string, Device[]>();
  for (const d of allDevices.value) {
    const list = groups.get(d.room) ?? [];
    list.push(d);
    groups.set(d.room, list);
  }
  return groups;
});
const activeRoom = computed(() => roomsStore.roomById(selectedRoomId.value));
const localDevices = computed(() => devicesByRoom.value.get(selectedRoomId.value) ?? []);
const confirmed = (d: Device) => !devicesStore.isDeviceOffline(d.alias) && !devicesStore.isDevicePending(d.alias);
const lights = computed(() => allDevices.value.filter(d => effectiveDisplayType(d) === 'light'));
const lightsOpen = ref(false);
watch(selectedRoomId, () => { lightsOpen.value = false; });
watch(() => roomsStore.rooms, () => {
  if (!['all', UNASSIGNED_ROOM_ID].includes(selectedRoomId.value) && !activeRoom.value) selectedRoomId.value = 'all';
});
const lightGroups = computed(() => {
  const groups = new Map<string, Device[]>();
  for (const d of lights.value) {
    const list = groups.get(d.room) ?? [];
    list.push(d);
    groups.set(d.room, list);
  }
  return Array.from(groups, ([room, items]) => ({ room, items }));
});
const lightSummary = computed(() => {
  const known = lights.value.filter(confirmed);
  const unknown = lights.value.length - known.length;
  const count = known.filter(isControllableActive).length;
  return { count, text: !known.length ? '状态未知' : unknown ? count + ' 盏开启，' + unknown + ' 盏待确认'
    : count ? count + ' 盏开启' : '全部关闭' };
});
const homeReadings = computed(() => {
  if (selectedRoomId.value !== 'all') {
    const list = activeRoom.value ? localDevices.value : unassignedDevices.value;
    const metrics = roomMetrics(selectedRoomId.value, list, confirmed);
    if (metrics.length) return metrics;
    return list.filter(d => d.type === 'sensor').slice(0, 3).map(d => ({
      label: d.name, alias: d.alias, value: confirmed(d) ? formatSensorValue(d as SensorDevice) : '待确认',
    }));
  }
  const available = allDevices.value.filter(d => confirmed(d) && d.room !== 'other' && !/nas[_ .-]/i.test(d.alias));
  return ['temperature', 'humidity'].flatMap(kind => {
    const sensors = available.filter((d): d is SensorDevice => d.type === 'sensor' &&
      'device_class' in d && d.device_class === kind && 'value' in d && d.value != null);
    const sensor = sensors.find(d => d.alias === 'gaming_room.' + kind) ?? sensors[0];
    const climate = kind === 'temperature' && available.find((d): d is ClimateDevice =>
      d.type === 'climate' && 'current_temp' in d && d.current_temp != null);
    const source = sensor ?? climate;
    if (!source) return [];
    const room = roomsStore.roomById(source.room)?.name;
    return [{
      room, label: kind === 'temperature' ? '温度' : '湿度',
      alias: source.alias,
      value: sensor ? formatSensorValue(sensor) : climate ? climate.current_temp + '°C' : '—',
    }];
  });
});
function hasModel(device: Device) {
  return ['light', 'fan', 'purifier'].includes(effectiveDisplayType(device)) || isAirPurifierDevice(device);
}

const roomTones = ['warm', 'earth', 'moss', 'cool'] as const;

function openDevice(alias: string): void {
  void router.push({ name: 'device', params: { alias } });
}

const roomSummaries = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};
  for (const room of roomsStore.rooms) {
    const roomDevs = devicesByRoom.value.get(room.id) ?? [];
    let lightsOn = 0;
    let climate: ClimateDevice | undefined;
    let charger: EVChargerDevice | undefined;
    let vehicle: VehicleDevice | undefined;
    let temp: SensorDevice | undefined;
    let hum: SensorDevice | undefined;
    let activeCount = 0;

    for (const d of roomDevs) {
      if (devicesStore.isDeviceOffline(d.alias) || devicesStore.isDevicePending(d.alias)) continue;
      if (effectiveDisplayType(d) === 'light' && isControllableActive(d)) lightsOn += 1;
      if (!climate && d.type === 'climate') climate = d as ClimateDevice;
      if (!charger && d.type === 'ev_charger') charger = d as EVChargerDevice;
      if (!vehicle && d.type === 'vehicle') vehicle = d as VehicleDevice;
      if (d.type === 'sensor') {
        const s = d as SensorDevice;
        if (room.id !== 'other' && !temp && s.device_class === 'temperature') temp = s;
        if (!hum && s.device_class === 'humidity') hum = s;
      }
      if (isControllableActive(d)) activeCount += 1;
    }

    const parts: string[] = [];
    const unavailable = roomDevs.filter(d => devicesStore.isDeviceOffline(d.alias)).length;
    if (unavailable) parts.push(unavailable + (connection.controlsBlocked ? ' 台待确认' : ' 台离线'));
    if (lightsOn > 0) parts.push(`${lightsOn} 盏灯亮着`);
    if (climate && climate.mode && climate.mode !== 'off') {
      const act = formatHvacAction(climate.hvac_action);
      parts.push(`${climate.name}${act || ''} ${formatClimateTarget(climate)}`);
    }
    if (charger && charger.status === 'charging' && typeof charger.power_kw === 'number') {
      parts.push(`充电 ${charger.power_kw.toFixed(1)} kW`);
    }
    if (vehicle && typeof vehicle.soc === 'number') {
      parts.push(`电量 ${Math.round(vehicle.soc)}%`);
    }
    if (temp && temp.value !== null) parts.push(formatSensorValue(temp));
    if (hum && hum.value !== null) parts.push(formatSensorValue(hum));
    const pm = roomDevs.find(d => d.type === 'sensor' && d.alias.endsWith('.pm25') && confirmed(d)) as SensorDevice | undefined;
    if (pm?.value != null && !temp) parts.push('PM2.5 ' + formatSensorValue(pm));
    const fan = roomDevs.find(d => effectiveDisplayType(d) === 'fan' && !isAirPurifierDevice(d) && confirmed(d));
    if (fan && !climate && !temp && isControllableActive(fan)) parts.push('风扇运行中');
    const pending = roomDevs.filter(d => devicesStore.isDevicePending(d.alias) && !devicesStore.isDeviceOffline(d.alias)).length;
    if (pending) parts.push(pending + ' 台同步中');
    if (parts.length > 0) {
      out[room.id] = parts.join(' · ');
    } else if (activeCount > 0) {
      out[room.id] = `${activeCount} 台运行中 · 共 ${roomDevs.length} 台设备`;
    } else {
      out[room.id] = `共 ${roomDevs.length} 台设备`;
    }
  }
  return out;
});
</script>

<template>
  <div class="page-stack">
    <div class="home-horizon" :data-space="roomStyleFor(selectedRoomId)">
      <RoomLandscape v-if="activeRoom" class="home-art focused-art" :room="activeRoom.id" :devices="localDevices" />
      <HomeLandscape v-else class="home-art" :night="ui.isNight" :lit="lightSummary.count > 0" />
      <header class="home-header">
        <div>
          <h1>{{ selectedRoomId === 'all' ? greeting : deviceSectionTitle }}<time>{{ clockText }}</time></h1>
          <p class="header-meta tabular-nums">
            <span>{{ dateLabel }}</span>
            <RouterLink v-if="activeRoom" class="room-entry" :to="{ name: 'room', params: { id: activeRoom.id } }">进入房间 →</RouterLink>
            <span v-if="selectedRoomId === 'all' && outdoorSensors.temp && !homeReadings.some(r => r.alias === outdoorSensors.temp?.alias) && outdoorSensors.temp.value !== null" class="env-chip">
              <MdiIcon :path="mdiThermometer" :size="15" />
              <span>室外 {{ formatSensorValue(outdoorSensors.temp) }}</span>
            </span>
            <span
              v-if="selectedRoomId === 'all' && outdoorSensors.humidity && !homeReadings.some(r => r.alias === outdoorSensors.humidity?.alias) && outdoorSensors.humidity.value !== null"
              class="env-chip"
            >
              <MdiIcon :path="mdiWaterPercent" :size="15" />
              <span>湿度 {{ formatSensorValue(outdoorSensors.humidity) }}</span>
            </span>
          </p>
        </div>
        <div class="header-actions">
          <ConnectionPill />
          <button
            type="button"
            class="theme-icon-btn"
            :aria-label="isDarkActive ? '切换浅色主题' : '切换深色主题'"
            @click="toggleThemeQuick"
          >
            <MdiIcon :path="isDarkActive ? mdiWhiteBalanceSunny : mdiWeatherNight" :size="18" />
          </button>
        </div>
      </header>
      <section
        v-if="!isInitialLoading && allDevices.length"
        class="env-overview-card"
        aria-label="家居环境概览"
      >
        <button v-for="item in homeReadings" :key="item.alias" class="env-metric" type="button"
          title="查看详情" @click="openDevice(item.alias)">
          <span class="env-metric-label"><span v-if="'room' in item && item.room" class="metric-room">{{ item.room }}<span> · </span></span>{{ item.label }}</span>
          <span class="env-metric-value tabular-nums">{{ item.value }}</span>
        </button>
        <button v-if="selectedRoomId === 'all' && lights.length" type="button" class="env-metric lights-trigger"
          :aria-expanded="lightsOpen" aria-controls="home-light-list" @click="lightsOpen = !lightsOpen">
          <span class="env-metric-label">全屋灯光 <MdiIcon :path="mdiChevronDown" :size="16" /></span>
          <span class="env-metric-value tabular-nums">{{ lightSummary.text }}</span>
        </button>
        <span v-if="!homeReadings.length && (selectedRoomId !== 'all' || !lights.length)" class="room-fallback">
          {{ roomSummaries[selectedRoomId] || (connection.controlsBlocked ? '等待设备同步' : deviceSectionTitle) }}
        </span>
      </section>
    </div>

    <section v-show="lightsOpen && lights.length" id="home-light-list" aria-label="全屋灯光清单">
      <div v-for="group in lightGroups" :key="group.room" class="light-group">
        <h3>{{ roomsStore.roomById(group.room)?.name ?? '未分配' }}</h3>
        <button v-for="light in group.items" :key="light.alias" type="button"
          :class="{ illuminated: confirmed(light) && isControllableActive(light) }" @click="openDevice(light.alias)">
          {{ light.name }}
          <span>{{ !confirmed(light) ? '待确认' : isControllableActive(light) ? '开启' : '关闭' }}</span>
        </button>
      </div>
    </section>

    <div
      v-if="roomsStore.rooms.length || unassignedDevices.length"
      class="room-filter-track"
      role="tablist"
      aria-label="按房间筛选设备"
      @keydown="moveRoomFocus"
    >
      <button
        type="button"
        role="tab"
        class="room-filter-chip"
        :aria-selected="selectedRoomId === 'all'"
        :tabindex="selectedRoomId === 'all' ? 0 : -1"
        @click="selectedRoomId = 'all'"
      >
        全部
      </button>
      <button
        v-for="room in roomsStore.rooms"
        :key="room.id"
        type="button"
        role="tab"
        class="room-filter-chip"
        :aria-selected="selectedRoomId === room.id"
        :tabindex="selectedRoomId === room.id ? 0 : -1"
        @click="selectedRoomId = room.id"
      >
        {{ room.name }}
      </button>
      <button
        v-if="unassignedDevices.length"
        type="button"
        role="tab"
        class="room-filter-chip tabular-nums"
        :aria-selected="selectedRoomId === UNASSIGNED_ROOM_ID"
        :tabindex="selectedRoomId === UNASSIGNED_ROOM_ID ? 0 : -1"
        @click="selectedRoomId = UNASSIGNED_ROOM_ID"
      >
        未分配 · {{ unassignedDevices.length }}
      </button>
    </div>

    <section
      v-if="assistantStore.enabled && assistantStore.openPending.length"
      class="pending-section"
      aria-labelledby="home-pending-title"
    >
      <div class="section-head">
        <h2 id="home-pending-title" class="section-title">待确认操作</h2>
        <span class="section-hint">由 AI 管家提交，确认后立即执行</span>
      </div>
      <div class="pending-grid">
        <AssistantPendingCard
          v-for="item in assistantStore.openPending"
          :key="item.id"
          :pending="item"
          compact
        />
      </div>
    </section>

    <section v-if="visibleScenes.length || selectedRoomId === 'all'" aria-labelledby="home-scenes-title">
      <div class="section-head">
        <h2 id="home-scenes-title" class="section-title">常用场景</h2>
        <RouterLink to="/scenes" class="section-link">全部场景</RouterLink>
      </div>
      <div class="scene-row">
        <SceneChip v-for="scene in visibleScenes" :key="scene.id" :scene="scene" />
        <button type="button" class="scene-add-chip" @click="sceneEditorOpen = true">
          <MdiIcon :path="mdiPlus" :size="16" />
          <span>新建场景</span>
        </button>
      </div>
    </section>

    <div class="home-columns">
      <section aria-labelledby="home-favorites-title">
        <div class="section-head">
          <h2 id="home-favorites-title" class="section-title">
            {{ deviceSectionTitle }}
          </h2>
          <div class="section-head-right">
            <button
              v-if="selectedRoomId === 'all' && allDevices.length"
              type="button"
              class="section-edit-btn"
              @click="favoritesEditorOpen = true"
            >
              <MdiIcon :path="mdiPencilOutline" :size="15" />
              <span>编辑</span>
            </button>
          </div>
        </div>
        <div v-if="isInitialLoading" class="tile-grid" aria-hidden="true">
          <div v-for="n in 4" :key="n" class="skeleton-tile" />
        </div>
        <p v-else-if="!allDevices.length" class="empty-note">中枢已连接，暂无设备快照</p>
        <p v-else-if="!visibleHomeDevices.length" class="empty-note">
          {{ selectedRoomId === 'all' ? '暂无置顶常用设备，可从上方选择房间控制' : '该房间暂无设备' }}
        </p>
        <div v-else class="tile-grid">
          <template v-for="dev in visibleHomeDevices" :key="dev.alias">
            <div v-if="hasModel(dev)" class="favorite-portrait" :data-type="isAirPurifierDevice(dev) ? 'purifier' : effectiveDisplayType(dev)">
              <DeviceTile :device="dev" :context="selectedRoomId === 'all' ? 'home' : 'room'" @open="openDevice" />
              <div class="mini-model" inert aria-hidden="true">
                <DeviceVisualStage :device="dev" :offline="!confirmed(dev)" :selectable="false" />
              </div>
            </div>
            <DeviceTile v-else
              :device="dev"
              :context="selectedRoomId === 'all' ? 'home' : 'room'"
              @open="openDevice"
            />
          </template>
        </div>
      </section>

      <section aria-labelledby="home-rooms-title">
        <div class="section-head rooms-heading">
          <h2 id="home-rooms-title" class="section-title">房间概览</h2>
          <details v-if="offlineDevices.length" class="offline-list">
            <summary>全屋 {{ offlineDevices.length }} 台设备离线</summary>
            <button v-for="device in offlineDevices" :key="device.alias" @click="openDevice(device.alias)">
              {{ roomsStore.roomById(device.room)?.name ?? '未分配' }} · {{ device.name }}
            </button>
          </details>
        </div>
        <div v-if="isInitialLoading" class="room-grid" aria-hidden="true">
          <div v-for="n in 4" :key="n" class="skeleton-room" />
        </div>
        <p v-else-if="!roomsStore.rooms.length" class="empty-note">暂无已分配房间</p>
        <div v-else class="room-grid">
          <RouterLink
            v-for="(room, idx) in roomsStore.rooms"
            :key="room.id"
            :to="{ name: 'room', params: { id: room.id } }"
            class="room-card"
            :data-tone="roomTones[idx % roomTones.length]"
          >
            <div v-if="roomStyleFor(room.id) !== 'other'" class="room-preview" :data-space="roomStyleFor(room.id)">
              <RoomLandscape :room="room.id" :devices="devicesByRoom.get(room.id) ?? []" />
            </div>
            <div class="room-card-head">
              <MdiIcon :path="resolveMdiName(room.icon) ?? mdiFloorPlan" :size="20" />
              <h3>{{ room.name }}</h3>
            </div>
            <p class="room-summary">{{ roomSummaries[room.id] }}</p>
          </RouterLink>
        </div>
      </section>
    </div>

    <RouterLink
      v-if="discoveryStore.isAdmin && !discoveryStore.disabled && discoveryStore.count > 0"
      to="/discovery"
      class="discovery-banner"
    >
      <span class="discovery-banner-left">
        <span class="discovery-dot" aria-hidden="true" />
        <span class="discovery-title tabular-nums">
          发现 {{ discoveryStore.count }} 个新设备
        </span>
      </span>
      <span class="discovery-cta">去查看</span>
    </RouterLink>

    <SceneEditorSheet v-if="sceneEditorOpen" v-model:open="sceneEditorOpen" />
    <FavoritesEditorDialog v-if="favoritesEditorOpen" v-model:open="favoritesEditorOpen" />
  </div>
</template>

<style scoped>
.page-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.home-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.header-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.theme-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-ink-muted);
  transition:
    background-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out);
}

.theme-icon-btn:hover {
  background: var(--color-surface-active);
  color: var(--color-ink);
}

@media (min-width: 900px) {
  .theme-icon-btn {
    display: none;
  }
}

.room-filter-track {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
  overflow-x: auto;
  scrollbar-width: none;
}

.room-filter-track::-webkit-scrollbar {
  display: none;
}

.room-filter-chip {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 14px;
  border: none;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out),
    box-shadow var(--duration-fast) var(--ease-out);
}

.room-filter-chip[aria-selected='true'] {
  background: var(--color-surface-active);
  color: var(--color-ink);
  font-weight: 600;
  box-shadow: var(--shadow-control);
}

.env-overview-card {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 12px 6px;
  border-radius: var(--radius-md);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
}

.env-metric {
  background: none;
  border: 0;
  color: inherit;
  text-align: left;
  align-items: flex-start;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 2px 12px;
  min-width: 0;
}

.env-metric + .env-metric {
  border-left: 1px solid var(--color-border);
}

.env-metric-label {
  font-size: var(--text-xs);
  color: var(--color-ink-subtle);
  white-space: nowrap;
}

.env-metric-value {
  font-size: var(--text-base);
  font-weight: 700;
  color: var(--color-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.env-metric:first-child .env-metric-value { color: var(--color-accent-text); }

.home-header h1 {
  font-size: var(--text-xl);
  font-weight: 600;
}

.header-meta {
  margin-top: var(--space-1);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
}

.env-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}

.env-chip span {
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}

.section-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.section-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-2);
  font-size: var(--text-xs);
  line-height: 1.2;
  color: var(--color-accent-text);
  font-weight: 600;
  text-box: trim-both cap alphabetic;
}

.section-hint {
  font-size: var(--text-xs);
  color: var(--color-ink-subtle);
}

.section-head-right {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}

.section-edit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-ink-muted);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.section-edit-btn:hover {
  background: var(--color-surface-active);
  color: var(--color-ink);
}

.scene-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 48px;
  overflow-x: auto;
  padding: 2px 2px 4px;
}

@media (max-width: 639px) {
  .scene-row {
    mask-image: linear-gradient(to right, var(--color-ink) 88%, transparent 100%);
    -webkit-mask-image: linear-gradient(to right, var(--color-ink) 88%, transparent 100%);
    padding-right: 20px;
  }
}

.scene-add-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px dashed var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
  line-height: 1.2;
  white-space: nowrap;
  flex-shrink: 0;
}

.scene-add-chip span {
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.home-columns {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

@media (min-width: 900px) {
  .home-columns {
    display: grid;
    grid-template-columns: 1.15fr 0.85fr;
    gap: var(--space-6);
    align-items: start;
  }
}

.tile-grid,
.room-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  contain: layout style;
}

@media (min-width: 640px) and (max-width: 899px) {
  .tile-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

.empty-note {
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
}

.skeleton-tile {
  min-height: 148px;
  border-radius: var(--radius-md);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  opacity: 0.6;
}

.skeleton-room {
  min-height: 104px;
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  opacity: 0.6;
}

.room-card {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: var(--space-2);
  min-width: 0;
  padding: 14px;
  min-height: 104px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  overflow: hidden;
}

.room-card::before {
  content: '';
  position: absolute;
  inset: 0;
  opacity: 0.72;
  pointer-events: none;
}

.room-card[data-tone='warm']::before {
  background: linear-gradient(145deg, var(--color-accent-soft) 0%, transparent 72%);
}

.room-card[data-tone='earth']::before {
  background: linear-gradient(145deg, var(--color-warm-soft) 0%, transparent 72%);
}

.room-card[data-tone='moss']::before {
  background: linear-gradient(145deg, var(--color-ok-soft) 0%, transparent 72%);
}

.room-card[data-tone='cool']::before {
  background: linear-gradient(145deg, var(--color-cool-soft) 0%, transparent 72%);
}

.room-card-head,
.room-summary {
  position: relative;
  z-index: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.room-card-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.room-card-head h3 {
  font-size: var(--text-base);
  font-weight: 600;
  min-width: 0;
  overflow-wrap: anywhere;
}

.room-summary {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.pending-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--space-3);
}

.discovery-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 10px 12px 10px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  transition: background-color var(--duration-fast) var(--ease-out);
}

.discovery-banner:hover {
  background: var(--color-surface-active);
}

.discovery-banner-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.discovery-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--color-accent);
  flex-shrink: 0;
}

.discovery-title {
  font-size: var(--text-sm);
  font-weight: 600;
}

.discovery-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 34px;
  padding: 0 14px;
  border-radius: var(--radius-pill);
  background: var(--color-surface-active);
  border: 1px solid var(--color-border);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}
.home-art { display: none; }
.home-header h1 { display: flex; gap: 18px; align-items: baseline; }
.home-header time { font-size: .72em; font-weight: 400; font-variant-numeric: tabular-nums; }
.rooms-heading { align-items: flex-start; min-height: 32px; }
.rooms-heading h2 { flex-shrink: 0; }
.offline-list { color: var(--color-warn); text-align: right; font-size: 14px; }
.offline-list summary { cursor: pointer; line-height: 32px; }
.offline-list button { overflow-wrap: anywhere; text-align: left; }
.offline-list button {
  background: var(--color-surface); border: 1px solid var(--color-border);
  color: var(--color-ink); padding: 12px 18px; border-radius: 12px; margin: 4px;
}
@media (max-width: 959px) {
  .env-overview-card { margin-top: 14px; }
}
@media (min-width: 960px) {
  .home-horizon {
    --horizon: #223c50;
    background: var(--horizon); color: #fff; padding: 24px 30px;
    position: relative; isolation: isolate; border-radius: 24px; overflow: hidden;
  }
  html[data-circadian="night"] .home-horizon { --horizon: #172635; }
  .home-art {
    display: block; position: absolute; z-index: -1; right: 0; bottom: 0;
    height: 100%; width: 55%; pointer-events: none;
  }
  .home-header h1 { font-size: 32px; }
  .header-meta { color: #d0dfeb; font-size: 15px; }
  .env-overview-card {
    width: 59%; margin-top: 24px; padding: 0; border: none;
    background: transparent; grid-template-columns: repeat(2,minmax(0,1fr)) minmax(0,1.25fr);
  }
  .env-metric { padding: 0 12px 0 0; }
  .env-metric-label { color: #cddce6; font-size: 14px; white-space: normal; overflow-wrap: anywhere; }
  .env-metric-value { font-size: 21px; color: #fff; white-space: normal; }
  .env-metric + .env-metric { border-color: #ffffff35; padding-left: 18px; }
  .room-card::before { display: none; }
  .room-card:hover { border-color: var(--color-border-control); }
  .room-card-head { gap: 10px; }
  .room-card-head :deep(svg) { color: var(--color-accent-text); }
  .room-summary { line-height: 1.5; font-size: 14px; }
  .room-filter-track { background: transparent; padding: 0; gap: 8px; }
  .room-filter-chip { min-height: 44px; border: 1px solid var(--color-border); }
  .room-filter-chip[aria-selected='true'] { color: var(--color-bg); background: var(--color-ink); }
}
.env-metric:hover .env-metric-label, .room-entry:hover { text-decoration: underline; text-underline-offset: 4px; }
.lights-trigger .env-metric-label { display: flex; gap: 4px; align-items: center; }
.lights-trigger[aria-expanded="true"] svg { transform: rotate(180deg); }
.room-entry { color: inherit; font-weight: 600; }
.room-fallback { grid-column: 1 / -1; }
#home-light-list {
  padding: 6px 20px; background: var(--color-surface);
  border-radius: 20px; border: 1px solid var(--color-border);
}
.light-group { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 14px 0; }
.light-group + .light-group { border-top: 1px solid var(--color-border); }
.light-group h3 { width: 100%; font-size: 15px; }
.light-group button {
  font-size: 14px; min-height: 44px; padding: 8px 14px; border-radius: 14px;
  background: var(--color-bg-subtle); border: 1px solid transparent; overflow-wrap: anywhere;
}
.light-group button:hover { border-color: var(--color-border-control); }
.light-group span { color: var(--color-ink-muted); margin-left: 8px; }
.light-group .illuminated { background: var(--color-accent-soft); }
.illuminated span { color: var(--color-accent-text); font-weight: 600; }
.favorite-portrait { position: relative; min-width: 0; }
.favorite-portrait :deep(.tile) { height: 100%; }
.mini-model, .room-preview { display: none; }
@media (min-width: 960px) {
  .home-horizon { min-height: 206px; }
  .home-horizon .home-header { width: 55%; }
  .home-header h1 { flex-wrap: wrap; overflow-wrap: anywhere; }
  .home-art.focused-art { width: 45%; right: 1%; height: auto; max-height: 100%; }
  .home-horizon[data-space="living"], .room-preview[data-space="living"] { background: linear-gradient(115deg,#173744,#405f60); }
  .home-horizon[data-space="studio"], .room-preview[data-space="studio"] { background: linear-gradient(110deg,#192c42,#343858 68%,#1f2a40); }
  .home-horizon[data-space="bedroom"], .room-preview[data-space="bedroom"] { background: linear-gradient(115deg,#332e47,#654557); }
  .env-overview-card { width: 54%; grid-template-columns: repeat(auto-fit,minmax(0,1fr)); }
  .env-metric { min-height: 48px; justify-content: flex-start; }
  .env-metric:first-child .env-metric-value { color: #ffcf89; }
  .env-metric-value { overflow-wrap: anywhere; font-size: 20px; }
  .mini-model {
    display: block; position: absolute; top: 4px; left: 26%; width: 48%;
    pointer-events: none; height: 68px;
  }
  .mini-model :deep(.hw-stage) { height: 68px; background: transparent; border: none; }
  .mini-model :deep(.hw-stage-caption) { display: none; }
  .mini-model :deep([data-fixture="ceiling"] svg) { transform: translateY(6px); }
  .room-card { border-radius: 18px; justify-content: flex-start; gap: 6px; min-height: 90px; }
  .room-preview {
    display: flex; align-items: flex-end; justify-content: center; height: 78px;
    margin: -14px -14px 4px; overflow: hidden;
  }
  .room-preview :deep(svg) { height: auto; width: 100%; max-height: 100%; }
  .room-card-head h3 { font-size: 15px; }
  .room-summary { font-size: 13px; }
  .room-card:hover { border-color: var(--color-accent); }
  .favorite-portrait[data-type="fan"] :deep(.tile[data-on="true"]),
  .favorite-portrait[data-type="purifier"] :deep(.tile[data-on="true"]) {
    background: color-mix(in srgb, var(--color-cool) 10%, var(--color-surface));
    border-color: color-mix(in srgb, var(--color-cool) 28%, var(--color-border));
  }
  .room-filter-track { flex-wrap: wrap; border-radius: 0; overflow: visible; }
  .scene-row { flex-wrap: wrap; overflow: visible; }
  .home-columns { grid-template-columns: minmax(0, 1.15fr) minmax(0, .85fr); }
  .page-stack { gap: 18px; }
  .room-filter-chip { padding-inline: 14px; }
}

@media (max-width: 959px) {
  .page-stack { gap: 16px; }
  .home-horizon {
    position: relative; isolation: isolate; overflow: hidden;
    border-radius: 20px; background: #20394e; color: white;
  }
  .home-art {
    display: block; position: absolute; z-index: -1; right: 0; top: 0;
    width: 78%; height: 110px; pointer-events: none;
    mask-image: linear-gradient(to right, transparent, black 48%);
  }
  .home-header { min-height: 110px; padding: 14px; align-items: start; gap: 6px; }
  .theme-icon-btn { width: 44px; height: 44px; }
  .home-header > div:first-child { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .home-header h1 { font-size: 21px; flex-wrap: wrap; gap: 4px 10px; }
  .header-meta { color: #e1edf7; text-shadow: 0 1px 4px #102235; }
  .home-header:has([data-conn="offline"]) > div:first-child { flex-basis: 100%; }
  .header-actions { gap: 5px; color: var(--color-ink); }
  .env-overview-card {
    margin: 0; border: 0; border-radius: 0; padding: 12px 4px;
    grid-template-columns: repeat(auto-fit, minmax(0, 1fr));
  }
  .env-metric { padding: 0 clamp(6px, 2.5vw, 14px); justify-content: space-between; min-height: 44px; }
  .env-metric-label, .env-metric-value { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  .env-metric-label { color: var(--color-ink-muted); }
  .metric-room { display: block; margin-bottom: 2px; }
  .metric-room span { display: none; }
  .lights-trigger .env-metric-label { gap: 1px; }
  .room-fallback { color: var(--color-ink); padding-inline: 10px; overflow-wrap: anywhere; }
  .section-head { margin-bottom: 6px; flex-wrap: wrap; }
  .section-edit-btn, .room-filter-chip { min-height: 44px; }
  .room-filter-chip { padding-inline: 12px; }
  .pending-grid { grid-template-columns: minmax(0,1fr); }
}

</style>
