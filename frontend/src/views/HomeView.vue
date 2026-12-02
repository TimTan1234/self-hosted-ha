<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import {
  mdiFloorPlan,
  mdiLightningBoltOutline,
  mdiPlus,
  mdiThermometer,
  mdiWaterPercent,
} from '@mdi/js';
import type {
  ClimateDevice,
  EVChargerDevice,
  LightDevice,
  SensorDevice,
  VehicleDevice,
} from '@/api/types';
import ConnectionPill from '@/components/ConnectionPill.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import SceneChip from '@/components/tiles/SceneChip.vue';

const EnergyDetailSheet = defineAsyncComponent(
  () => import('@/components/controls/EnergyDetailSheet.vue'),
);
const SceneEditorSheet = defineAsyncComponent(
  () => import('@/components/controls/SceneEditorSheet.vue'),
);
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import {
  formatClimateTarget,
  formatHvacAction,
  formatSensorValue,
  isControllableActive,
} from '@/utils/deviceMeta';

const router = useRouter();
const connection = useConnectionStore();
const roomsStore = useRoomsStore();
const devicesStore = useDevicesStore();
const scenesStore = useScenesStore();

const energyOpen = ref(false);
const sceneEditorOpen = ref(false);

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

const favoriteDevices = computed(() => allDevices.value.filter((d) => d.favorite));

const weekBars = [62, 74, 58, 86, 68, 79, 92];
const weekLabels = ['一', '二', '三', '四', '五', '六', '今'];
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
      if (d.type === 'light' && (d as LightDevice).on) lightsOn += 1;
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
      <ConnectionPill />
    </header>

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
          <span class="mock-tag">模拟</span>
        </button>
      </div>
    </section>

    <div class="home-columns">
      <section aria-labelledby="home-favorites-title">
        <div class="section-head">
          <h2 id="home-favorites-title" class="section-title">常用设备</h2>
          <span class="section-hint">点卡片进详情 · 点圆钮开关</span>
        </div>
        <div v-if="isInitialLoading" class="tile-grid" aria-hidden="true">
          <div v-for="n in 4" :key="n" class="skeleton-tile" />
        </div>
        <p v-else-if="!allDevices.length" class="empty-note">中枢已连接，暂无设备快照</p>
        <p v-else-if="!favoriteDevices.length" class="empty-note">
          暂无置顶常用设备，可从房间进入控制
        </p>
        <div v-else class="tile-grid">
          <DeviceTile
            v-for="dev in favoriteDevices"
            :key="dev.alias"
            :device="dev"
            context="home"
            @open="openDevice"
          />
        </div>
      </section>

      <section aria-labelledby="home-rooms-title">
        <div class="section-head">
          <h2 id="home-rooms-title" class="section-title">房间概览</h2>
          <span class="mock-tag">氛围底图 · 后端待扩</span>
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

        <button type="button" class="energy-card" @click="energyOpen = true">
          <div class="energy-head">
            <div>
              <div class="energy-title-row">
                <span>本周全屋能耗</span>
                <span class="mock-tag">模拟数据 · 后端待扩</span>
              </div>
              <p class="energy-metric tabular-nums">18.7 kWh</p>
            </div>
            <span class="energy-icon">
              <MdiIcon :path="mdiLightningBoltOutline" :size="20" />
            </span>
          </div>
          <div class="energy-bars" aria-hidden="true">
            <div v-for="(height, idx) in weekBars" :key="idx" class="ebar-col">
              <div class="ebar-track">
                <div
                  class="ebar"
                  :style="{ height: `${height}%` }"
                  :data-today="idx === 6 || undefined"
                />
              </div>
              <span class="ebar-lbl">{{ weekLabels[idx] }}</span>
            </div>
          </div>
        </button>
      </section>
    </div>

    <EnergyDetailSheet v-if="energyOpen" v-model:open="energyOpen" />
    <SceneEditorSheet v-if="sceneEditorOpen" v-model:open="sceneEditorOpen" />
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
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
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

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}

.section-title {
  font-size: 1.0625rem;
  font-weight: 600;
}

.section-link {
  display: inline-flex;
  align-items: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-2);
  font-size: var(--text-xs);
  color: var(--color-accent-text);
  font-weight: 600;
}

.section-hint {
  font-size: var(--text-xs);
  color: var(--color-ink-subtle);
}

.mock-tag {
  padding: 2px 7px;
  border-radius: var(--radius-pill);
  border: 1px dashed var(--color-border-control);
  color: var(--color-ink-subtle);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.scene-row {
  display: flex;
  gap: 10px;
  min-height: 48px;
  overflow-x: auto;
  padding: 2px 2px 4px;
}

@media (max-width: 639px) {
  .scene-row {
    mask-image: linear-gradient(to right, #000 88%, transparent 100%);
    -webkit-mask-image: linear-gradient(to right, #000 88%, transparent 100%);
    padding-right: 20px;
  }
}

.scene-add-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px dashed var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
  white-space: nowrap;
  flex-shrink: 0;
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

.energy-card {
  width: 100%;
  text-align: left;
  padding: 16px;
  margin-top: 14px;
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
}

.energy-card:hover {
  border-color: var(--color-border-control);
}

.energy-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.energy-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

.energy-metric {
  margin-top: 4px;
  font-size: 1.65rem;
  font-weight: 600;
}

.energy-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 11px;
  background: var(--color-bg-subtle);
  color: var(--color-accent-text);
}

.energy-bars {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 6px;
  align-items: end;
  margin-top: 12px;
}

.ebar-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}

.ebar-track {
  width: 100%;
  height: 36px;
  display: flex;
  align-items: flex-end;
}

.ebar {
  width: 100%;
  border-radius: 4px;
  background: var(--color-border-control);
}

.ebar[data-today] {
  background: var(--color-accent);
}

.ebar-lbl {
  font-size: 10px;
  color: var(--color-ink-subtle);
}
</style>
