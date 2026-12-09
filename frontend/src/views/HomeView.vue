<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import {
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
  EVChargerDevice,
  SensorDevice,
  VehicleDevice,
} from '@/api/types';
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

const clockText = computed(() =>
  now.value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }),
);

const allDevices = computed(() => Object.values(devicesStore.byAlias));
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
    if (dev.type !== 'sensor' || !outdoorRoomIds.has(dev.room)) continue;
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

const envOverview = computed(() => {
  const outdoorRoomIds = new Set(
    roomsStore.rooms.filter((r) => r.name.includes('室外')).map((r) => r.id),
  );
  let indoorTemp: string | null = null;
  let indoorHumidity: string | null = null;
  let climateTemp: number | null = null;
  let lightsOn = 0;

  for (const dev of allDevices.value) {
    if (effectiveDisplayType(dev) === 'light' && isControllableActive(dev)) {
      lightsOn += 1;
    }
    if (dev.type === 'climate' && climateTemp === null) {
      const c = dev as ClimateDevice;
      if (typeof c.current_temp === 'number' && Number.isFinite(c.current_temp)) {
        climateTemp = c.current_temp;
      }
    }
    if (dev.type === 'sensor' && !outdoorRoomIds.has(dev.room)) {
      const s = dev as SensorDevice;
      if (s.value !== null) {
        if (!indoorTemp && s.device_class === 'temperature') {
          indoorTemp = formatSensorValue(s);
        }
        if (!indoorHumidity && s.device_class === 'humidity') {
          indoorHumidity = formatSensorValue(s);
        }
      }
    }
  }

  const tempLabel = indoorTemp || climateTemp !== null ? '室内温度' : '室外温度';
  const tempValue =
    indoorTemp ??
    (climateTemp !== null
      ? `${climateTemp.toFixed(1)}°C`
      : outdoorSensors.value.temp && outdoorSensors.value.temp.value !== null
        ? formatSensorValue(outdoorSensors.value.temp)
        : '--');

  const humidityValue =
    indoorHumidity ??
    (outdoorSensors.value.humidity && outdoorSensors.value.humidity.value !== null
      ? formatSensorValue(outdoorSensors.value.humidity)
      : '--');

  return {
    tempLabel,
    tempValue,
    humidityValue,
    lightsText: lightsOn > 0 ? `${lightsOn} 盏开启` : '全部关闭',
    lightsOn,
  };
});

const roomTones = ['warm', 'earth', 'moss', 'cool'] as const;

function openDevice(alias: string): void {
  void router.push({ name: 'device', params: { alias } });
}

const roomSummaries = computed<Record<string, string>>(() => {
  const byRoom = new Map<string, (typeof allDevices.value)[number][]>();
  for (const dev of allDevices.value) {
    let list = byRoom.get(dev.room);
    if (!list) {
      list = [];
      byRoom.set(dev.room, list);
    }
    list.push(dev);
  }

  const out: Record<string, string> = {};
  for (const room of roomsStore.rooms) {
    const roomDevs = byRoom.get(room.id) ?? [];
    let lightsOn = 0;
    let climate: ClimateDevice | undefined;
    let charger: EVChargerDevice | undefined;
    let vehicle: VehicleDevice | undefined;
    let temp: SensorDevice | undefined;
    let hum: SensorDevice | undefined;
    let activeCount = 0;

    for (const d of roomDevs) {
      if (effectiveDisplayType(d) === 'light' && isControllableActive(d)) lightsOn += 1;
      if (!climate && d.type === 'climate') climate = d as ClimateDevice;
      if (!charger && d.type === 'ev_charger') charger = d as EVChargerDevice;
      if (!vehicle && d.type === 'vehicle') vehicle = d as VehicleDevice;
      if (d.type === 'sensor') {
        const s = d as SensorDevice;
        if (!temp && s.device_class === 'temperature') temp = s;
        if (!hum && s.device_class === 'humidity') hum = s;
      }
      if (isControllableActive(d)) activeCount += 1;
    }

    const parts: string[] = [];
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
    <header class="home-header">
      <div>
        <h1>{{ greeting }}</h1>
        <p class="header-meta tabular-nums">
          <span>{{ clockText }}</span>
          <span v-if="outdoorSensors.temp && outdoorSensors.temp.value !== null" class="env-chip">
            <MdiIcon :path="mdiThermometer" :size="15" />
            <span>室外 {{ formatSensorValue(outdoorSensors.temp) }}</span>
          </span>
          <span
            v-if="outdoorSensors.humidity && outdoorSensors.humidity.value !== null"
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

    <div
      v-if="roomsStore.rooms.length || unassignedDevices.length"
      class="room-filter-track"
      role="tablist"
      aria-label="按房间筛选设备"
    >
      <button
        type="button"
        role="tab"
        class="room-filter-chip"
        :aria-selected="selectedRoomId === 'all'"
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
        @click="selectedRoomId = UNASSIGNED_ROOM_ID"
      >
        未分配 · {{ unassignedDevices.length }}
      </button>
    </div>

    <section
      v-if="!isInitialLoading && allDevices.length"
      class="env-overview-card"
      aria-label="家居环境概览"
    >
      <div class="env-metric">
        <span class="env-metric-label">{{ envOverview.tempLabel }}</span>
        <span class="env-metric-value is-temp tabular-nums">{{ envOverview.tempValue }}</span>
      </div>
      <div class="env-metric">
        <span class="env-metric-label">相对湿度</span>
        <span class="env-metric-value tabular-nums">{{ envOverview.humidityValue }}</span>
      </div>
      <div class="env-metric">
        <span class="env-metric-label">灯光状态</span>
        <span class="env-metric-value tabular-nums">{{ envOverview.lightsText }}</span>
      </div>
    </section>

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

    <section aria-labelledby="home-scenes-title">
      <div class="section-head">
        <h2 id="home-scenes-title" class="section-title">常用场景</h2>
        <RouterLink to="/scenes" class="section-link">全部场景</RouterLink>
      </div>
      <div class="scene-row">
        <SceneChip v-for="scene in scenesStore.scenes" :key="scene.id" :scene="scene" />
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
            <span class="section-hint">点卡片进详情 · 点圆钮开关</span>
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
          <DeviceTile
            v-for="dev in visibleHomeDevices"
            :key="dev.alias"
            :device="dev"
            :context="selectedRoomId === 'all' ? 'home' : 'room'"
            @open="openDevice"
          />
        </div>
      </section>

      <section aria-labelledby="home-rooms-title">
        <div class="section-head">
          <h2 id="home-rooms-title" class="section-title">房间概览</h2>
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
            <div class="room-card-head">
              <MdiIcon :path="mdiFloorPlan" :size="20" />
              <h3>{{ room.name }}</h3>
            </div>
            <p class="room-summary">{{ roomSummaries[room.id] }}</p>
          </RouterLink>
        </div>
      </section>
    </div>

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

.env-metric-value.is-temp {
  color: var(--color-accent-text);
}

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
</style>
