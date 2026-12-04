<script setup lang="ts">
import { computed, onMounted } from 'vue';
import type {
  BinarySensorDevice,
  ClimateDevice,
  CoverDevice,
  Device,
  FanDevice,
  LightDevice,
  Scene,
  SensorDevice,
  SwitchDevice,
} from '@/api/types';
import ClimateStage from '@/components/stages/ClimateStage.vue';
import CoverStage from '@/components/stages/CoverStage.vue';
import FanStage from '@/components/stages/FanStage.vue';
import LightStage from '@/components/stages/LightStage.vue';
import AirPurifierStage from '@/components/stages/AirPurifierStage.vue';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import SceneChip from '@/components/tiles/SceneChip.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';

const ui = useUiStore();
const roomsStore = useRoomsStore();
const devicesStore = useDevicesStore();
const connection = useConnectionStore();

const lightOn: LightDevice = {
  alias: 'gal.light_on',
  name: '客厅吸顶灯',
  room: 'gal_room',
  type: 'light',
  favorite: true,
  icon: null,
  options: { fixture: 'ceiling' },
  actions: ['turn_on', 'turn_off', 'toggle', 'set_brightness', 'set_color_temp'],
  available: true,
  last_changed: '2026-12-02T04:00:00Z',
  pending: false,
  on: true,
  brightness: 72,
  color_temp_k: 3400,
  rgb: null,
  min_color_temp_k: 2000,
  max_color_temp_k: 6500,
  color_modes: ['color_temp', 'hs'],
};

const switchOn: SwitchDevice = {
  alias: 'gal.switch_on',
  name: '电视柜插座',
  room: 'gal_room',
  type: 'switch',
  favorite: true,
  icon: null,
  options: {},
  actions: ['turn_on', 'turn_off', 'toggle'],
  available: true,
  last_changed: '2026-12-02T04:00:00Z',
  pending: false,
  on: true,
};

const climateCool: ClimateDevice = {
  alias: 'gal.climate',
  name: '客厅空调',
  room: 'gal_room',
  type: 'climate',
  favorite: true,
  icon: null,
  options: { temp_range: [16, 30] },
  actions: ['set_mode', 'set_target_temp', 'set_fan_mode'],
  available: true,
  last_changed: '2026-12-02T04:00:00Z',
  pending: false,
  mode: 'cool',
  current_temp: 24.2,
  target_temp: 21.5,
  target_temp_low: null,
  target_temp_high: null,
  fan_mode: 'on_high',
  hvac_action: 'cooling',
  modes: ['off', 'cool', 'heat', 'auto', 'dry'],
  fan_modes: ['auto', 'on_low', 'on_high'],
  min_temp: 16,
  max_temp: 30,
};

const coverSample: CoverDevice = {
  alias: 'gal.cover',
  name: '南窗双开帘',
  room: 'gal_room',
  type: 'cover',
  favorite: true,
  icon: null,
  options: {},
  actions: ['open', 'close', 'stop', 'set_position'],
  available: true,
  last_changed: '2026-12-02T04:00:00Z',
  pending: false,
  position: 65,
  moving: false,
  state: 'open',
};

const fanSample: FanDevice = {
  alias: 'gal.fan',
  name: '落地循环扇',
  room: 'gal_room',
  type: 'fan',
  favorite: false,
  icon: null,
  options: {},
  actions: ['turn_on', 'turn_off', 'toggle', 'set_percentage', 'oscillate'],
  available: true,
  last_changed: '2026-12-02T04:00:00Z',
  pending: false,
  on: true,
  percentage: 66,
  percentage_step: 33,
  preset_mode: null,
  preset_modes: [],
  oscillating: true,
  direction: 'forward',
};

const sensorSample: SensorDevice = {
  alias: 'gal.temp',
  name: '室内温度计',
  room: 'gal_room',
  type: 'sensor',
  favorite: false,
  icon: null,
  options: { precision: 1, history: true },
  actions: [],
  available: true,
  last_changed: '2026-12-02T04:00:00Z',
  pending: false,
  value: 23.4,
  unit: '°C',
  device_class: 'temperature',
};

const binarySample: BinarySensorDevice = {
  alias: 'gal.motion',
  name: '走廊人体感应',
  room: 'gal_room',
  type: 'binary_sensor',
  favorite: false,
  icon: null,
  options: {},
  actions: [],
  available: true,
  last_changed: new Date(Date.now() - 180_000).toISOString(),
  pending: false,
  active: true,
  device_class: 'motion',
};

const genericSample: Device = {
  alias: 'gal.media',
  name: '影音播放器',
  room: 'gal_room',
  type: 'media_player',
  favorite: false,
  icon: null,
  options: {},
  actions: [],
  available: true,
  last_changed: null,
  pending: false,
};

const sampleScene: Scene = {
  id: 'gal_scene',
  name: '归家模式',
  icon: 'mdi:home',
  actions: [{ device: 'gal.light_on', action: 'set_brightness', params: { brightness: 75 } }],
};

onMounted(() => {
  connection.setWsStatus('connected');
  connection.setHaConnected(true);
  roomsStore.setRooms([{ id: 'gal_room', name: '演示大厅', icon: null }]);
  devicesStore.applySnapshot({
    [lightOn.alias]: lightOn,
    [switchOn.alias]: switchOn,
    [climateCool.alias]: climateCool,
    [coverSample.alias]: coverSample,
    [fanSample.alias]: fanSample,
    [sensorSample.alias]: sensorSample,
    [binarySample.alias]: binarySample,
    [genericSample.alias]: genericSample,
  });
});

const themeLabel = computed(() => (ui.theme === 'light' ? '浅色主题' : '深色主题'));
</script>

<template>
  <div class="gallery-page">
    <header class="gallery-head">
      <div>
        <h1>M2 组件视觉验证廊（{{ themeLabel }}）</h1>
        <p>覆盖 8 类设备卡片、4 态状态机及 4 组方案 A 实时物理 SVG 模型</p>
      </div>
      <div class="gallery-actions">
        <button type="button" class="theme-btn" @click="ui.setTheme('dark')">深色</button>
        <button type="button" class="theme-btn" @click="ui.setTheme('light')">浅色</button>
      </div>
    </header>

    <section id="gallery-tiles" class="gallery-section">
      <h2>设备卡片家族 · 正常态</h2>
      <div class="tiles-grid">
        <DeviceTile :device="lightOn" context="home" />
        <DeviceTile :device="switchOn" context="home" />
        <DeviceTile :device="climateCool" context="home" />
        <DeviceTile :device="fanSample" context="room" />
        <DeviceTile :device="coverSample" context="room" />
        <DeviceTile :device="sensorSample" context="room" />
        <DeviceTile :device="binarySample" context="room" />
        <DeviceTile :device="genericSample" context="room" />
      </div>

      <h2>状态机四态对比（正常 / Pending / 离线 / 失败）</h2>
      <div class="tiles-grid">
        <DeviceTile :device="lightOn" />
        <DeviceTile :device="lightOn" :force-pending="true" />
        <DeviceTile :device="lightOn" :force-offline="true" />
        <DeviceTile :device="lightOn" :force-error="true" />
      </div>

      <h2>场景快捷条</h2>
      <SceneChip :scene="sampleScene" />
    </section>

    <section id="gallery-stages" class="gallery-section">
      <h2>方案 A 实时硬件视觉模型（Light / Cover / Climate / Fan）</h2>
      <div class="stages-grid">
        <LightStage
          :on="true"
          :brightness="72"
          :color-temp-k="3400"
          fixture="ceiling"
          allow-preview-toggle
        />
        <LightStage
          :on="true"
          :brightness="78"
          :color-temp-k="4000"
          fixture="monitor_bar"
          allow-preview-toggle
        />
        <LightStage
          :on="true"
          :brightness="65"
          :color-temp-k="3200"
          :rgb="[232, 93, 42]"
          fixture="strip"
          allow-preview-toggle
        />
        <LightStage
          :on="true"
          :brightness="45"
          :color-temp-k="2400"
          fixture="bedside"
          allow-preview-toggle
        />
        <LightStage
          :on="true"
          :brightness="68"
          :color-temp-k="3000"
          fixture="pendant"
          allow-preview-toggle
        />
        <LightStage
          :on="true"
          :brightness="60"
          :color-temp-k="2900"
          fixture="floor"
          allow-preview-toggle
        />
        <CoverStage :position="65" :moving="false" />
        <ClimateStage mode="cool" fan-mode="on_high" :current-temp="24" :target-temp="21" hvac-action="cooling" />
        <FanStage :on="true" :percentage="66" :oscillating="true" direction="forward" :preset-mode="null" />
        <AirPurifierStage id="gallery-purifier-on" :on="true" :percentage="65" />
        <AirPurifierStage id="gallery-purifier-off" :on="false" />
      </div>
    </section>
  </div>
</template>

<style scoped>
.gallery-page {
  max-width: 1120px;
  margin: 0 auto;
  padding: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
}

.gallery-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
}

.gallery-head h1 {
  font-size: var(--text-xl);
}

.gallery-head p {
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
}

.gallery-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.theme-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 16px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.gallery-section h2 {
  margin: var(--space-4) 0 var(--space-3);
  font-size: var(--text-base);
}

.tiles-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 14px;
}

.stages-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 16px;
}
</style>
