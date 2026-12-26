<script setup lang="ts">
import { computed, defineAsyncComponent, inject, onBeforeUnmount, ref, watch } from 'vue';
import { routerViewLocationKey, useRoute, useRouter } from 'vue-router';
import { flight } from '@/utils/flight';
import { cancelMorph, morph } from '@/utils/morph';
import { useRoomView } from '@/composables/useRoomView';
import { useRoomOff } from '@/composables/useRoomOff';
import ViewSwitch from '@/components/ViewSwitch.vue';
import { mdiDotsHorizontal, mdiPower } from '@mdi/js';
import { garagePair } from '@/utils/garage';
import DeviceMoreSheet from '@/components/controls/DeviceMoreSheet.vue';
import type { Device } from '@/api/types';
import { roomMetrics } from '@/utils/roomMetrics';
import AmbientLight from '@/components/tiles/AmbientLight.vue';
import AssistantButton from '@/components/assistant/AssistantButton.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import SceneChip from '@/components/tiles/SceneChip.vue';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import { tileValue } from '@/components/tiles/tileState';
import { useScenesStore } from '@/stores/scenes';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { effectiveDisplayType, isAirPurifierDevice, resolveDeviceIcon } from '@/utils/deviceMeta';
import { filterVisibleGridDevices } from '@/utils/deviceGroups';

const GarageStage = defineAsyncComponent(() => import('@/components/details/GarageStage.vue'));
const moreOpen = ref(false);
const moreButton = ref<HTMLButtonElement>();
const KioskRoomView = defineAsyncComponent(() => import('@/components/kiosk/KioskRoomView.vue'));
const route = useRoute();
const router = useRouter();
const renderedRoute = inject(routerViewLocationKey, computed(() => route));
const ui = useUiStore();
const rooms = useRoomsStore();
const devices = useDevicesStore();
const connection = useConnectionStore();
const scenes = useScenesStore();
const unassigned = '__unassigned__';
const roomList = computed(() => {
  const list: { id: string; name: string }[] = [...rooms.rooms];
  if (Object.values(devices.byAlias).some(d => !d.room)) list.push({ id: unassigned, name: '未分配' });
  return list;
});
const activeRoomId = computed(() => {
  const param = renderedRoute.value.params.id;
  if (typeof param === 'string' && roomList.value.some(r => r.id === param)) return param;
  if (ui.kioskMode && ui.kioskRoom && rooms.roomById(ui.kioskRoom)) return ui.kioskRoom;
  return roomList.value[0]?.id ?? '';
});
const tabs = computed(() => [...roomList.value].sort((a, b) =>
  Number(b.id === activeRoomId.value) - Number(a.id === activeRoomId.value)));
const roomTabs = ref<HTMLElement>();
watch(activeRoomId, () => { if (roomTabs.value) roomTabs.value.scrollLeft = 0; }, { flush: 'post' });
const all = computed(() => Object.values(devices.byAlias).filter(d => (d.room || unassigned) === activeRoomId.value));
const garage = computed(() => garagePair(all.value));
const main = computed(() => garage.value?.charger ?? garage.value?.vehicle);
watch(activeRoomId, () => { moreOpen.value = false; });
const visible = computed(() => filterVisibleGridDevices(all.value, devices.byAlias));
const { source, spatial, select, fallback, RoomStage } = useRoomView(() => activeRoomId.value, () => garage.value || ui.kioskMode ? [] : all.value);
watch(spatial, enabled => {
  if (!enabled && flight.to === 'room' && flight.from === 'home') flight.cancel?.();
}, { immediate: true });
const { batchBusy, hasActiveRoomDevices, turnOffAllRoomDevices } = useRoomOff(() => activeRoomId.value, () => controls.value);
const confirmed = (d: Device) => !devices.isDeviceOffline(d.alias) && !devices.isDevicePending(d.alias) && !d.pending;
const metrics = computed(() => roomMetrics(all.value, confirmed));
const localScenes = computed(() => scenes.scenes.filter(s => scenes.localTo(s, activeRoomId.value)));
const types = ['light', 'fan', 'climate', 'cover', 'switch', 'media_player', 'ev_charger', 'vehicle'];
function rank(d: Device) {
  if (isAirPurifierDevice(d)) return 1;
  const type = effectiveDisplayType(d);
  return types.indexOf(type === 'light' ? type : d.type);
}
const controls = computed(() => visible.value.filter(d => types.includes(d.type) && d !== garage.value?.vehicle && d !== garage.value?.charger).sort((a, b) => rank(a) - rank(b)));
const remaining = computed(() => spatial.value ? controls.value.filter(d => !source.value?.layout.devices.some(p => p.alias === d.alias)) : controls.value);
const readings = computed(() => visible.value.filter(d => !types.includes(d.type) && (garage.value || !metrics.value.some(m => m.alias === d.alias)))
  .map(d => ({
    device: d, value: confirmed(d) ? tileValue(d) : '',
    offline: !d.available && !connection.controlsBlocked && !d.pending && !devices.isDevicePending(d.alias),
  })));

const page = ref<HTMLElement>();
function show(value: boolean) {
  if (value === spatial.value || !page.value) select(value);
  else void morph(page.value, value, () => select(value));
}
function onFallback(persist: boolean) {
  cancelMorph();
  fallback(persist);
}
watch([activeRoomId, () => route.fullPath, () => ui.kioskMode, () => !!garage.value], cancelMorph);
onBeforeUnmount(cancelMorph);

function openDevice(alias: string) {
  void router.push({ name: 'device', params: { alias }, query: route.query });
}
</script>

<template>
  <KioskRoomView v-if="ui.kioskMode" :room-id="activeRoomId" />
  <div v-else ref="page" class="room-page control-page">
    <AmbientLight v-if="!garage" :devices="spatial ? [] : all" />
    <component :is="garage ? GarageStage : 'div'" v-bind="garage" :others="garage?.charger && garage.vehicle ? !!(controls.length || readings.length) : undefined" :class="{ 'room-content': !garage }">
      <template v-if="garage" #tools>
        <div class="control-header">
          <AssistantButton />
          <button ref="moreButton" class="detail-round" aria-label="更多" @click="moreOpen = true">
            <MdiIcon :path="mdiDotsHorizontal" :size="26" />
          </button>
        </div>
      </template>
      <h1 class="sr-only">{{ tabs[0]?.name || '房间' }}</h1>
      <header v-if="!garage" :class="{ spatial: !!source }">
        <div class="control-header">
          <nav ref="roomTabs" class="room-tabs" aria-label="切换房间">
            <RouterLink v-for="room in tabs" :key="room.id" :to="{ name: 'room', params: { id: room.id } }"
              :aria-current="activeRoomId === room.id ? 'page' : undefined">{{ room.name }}</RouterLink>
          </nav>
          <AssistantButton />
        </div>
        <div v-if="metrics.length" class="room-metrics">
          <button v-for="item in metrics" :key="item.alias" :aria-label="item.label + ' ' + item.value.replace(/(\d)([µμ]g\/m³)/, '$1 $2') + '，打开详情'" @click="openDevice(item.alias)">
            {{ ['温度', '湿度'].includes(item.label) ? '' : item.label }} <span>{{ item.value.replace('°C', '°').replace(/\s*[µμ]g\/m³/, '') }}</span>
          </button>
        </div>
        <ViewSwitch v-if="source" :spatial="spatial" @select="show" />
      </header>
      <component :is="spatial && source ? RoomStage : 'div'" v-bind="spatial && source ? {source, devices: all, others: !!(remaining.length || readings.length)} : {}"
        :class="{ 'room-content': !spatial }" @fallback="onFallback" @open="openDevice">
        <template v-if="spatial" #scenes>
          <section class="scene-strip" aria-label="房间场景">
            <SceneChip v-for="scene in localScenes" :key="scene.id" :scene="scene" />
            <button v-if="hasActiveRoomDevices || batchBusy" class="scene-chip-run all-off" :disabled="batchBusy" @click="turnOffAllRoomDevices">
              <span class="glass"><MdiIcon :path="mdiPower" :size="26" /></span>
              <span>{{ batchBusy ? '正在核对' : '本房间全关' }}</span>
            </button>
          </section>
        </template>
        <template #default>
          <section v-if="!garage && !spatial && localScenes.length" class="scene-strip" aria-label="房间场景">
            <SceneChip v-for="scene in localScenes" :key="scene.id" :scene="scene" />
          </section>
          <section v-if="remaining.length" class="tile-grid" aria-label="设备控制">
            <DeviceTile v-for="device in remaining" :key="device.alias" :device="device" @open="openDevice" />
          </section>
          <section v-if="readings.length" class="readings glass" aria-label="其他读数">
            <button v-for="{ device, value, offline } in readings" :key="device.alias" :class="{ muted: !value }" @click="openDevice(device.alias)">
              <MdiIcon :path="resolveDeviceIcon(device)" :size="22" />
              <span>{{ device.name }}</span>
              <span v-if="offline || value">{{ offline ? '离线' : value }}</span>
              <span v-else role="img" aria-label="没有读数">—</span>
            </button>
          </section>
        </template>
      </component>
    </component>
    <DeviceMoreSheet v-if="main" :device="main" :vehicle="garage?.charger ? garage.vehicle : undefined"
      v-model:open="moreOpen" :trigger="moreButton" />
  </div>
</template>

<style scoped>
header { position: relative; z-index: 1; }
.views { margin-left: auto; }
.room-metrics {
  flex-wrap: wrap;
  gap: 0 clamp(10px, 15vw - 38px, 20px);
  font-size: var(--text-lg);
}
.room-metrics:has(> :nth-child(4)) { font-size: clamp(var(--text-base), 5.2vw, var(--text-lg)); }
.room-metrics button { flex: none; }
header:has(.views) { display: grid; gap: 8px 12px; grid-template-columns: minmax(0,1fr) auto; align-items: center; }
.control-header { grid-column: 1 / -1; }
.views { grid-column: 2; }
@media (max-width:959px) {
  header.spatial .control-header { grid-column: 1; min-width: 0; }
  header.spatial .views { grid-row: 1; }
  header.spatial .room-metrics { grid-column: 1 / -1; }
}
button.all-off { min-width: max-content; white-space: nowrap; }
.scene-chip-run { display: grid; justify-items: center; align-content: start; gap: 8px; font-size: var(--text-sm); font-weight: 500; }
.scene-chip-run .glass {
  display: grid; place-items: center; width: 64px; height: 64px; border-radius: 50%;
  border: 1px solid transparent;
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--color-surface), var(--color-surface)) padding-box,
    var(--liquid-rim) border-box;
  box-shadow: inset 0 1px 0 var(--glass-hi), var(--shadow-tile);
}

.room-content { display: contents; }
button:not(.detail-round) { background: none; padding: 0; border: 0; min-width: var(--touch-min); }
.room-metrics button, .readings span:last-child { font-family: var(--font-digits); }
.room-metrics span { color: var(--color-ink); }
.readings { border-radius: var(--radius-md); padding-inline: 16px; }
.readings button { display: flex; gap: 12px; width: 100%; min-height: 52px; align-items: center; text-align: left; overflow-wrap: anywhere; }
.readings span:last-child { flex: none; white-space: nowrap; margin-left: auto; text-align: right; }
.readings button + button { border-top: 1px solid var(--color-border); }
.muted { color: var(--color-ink-muted); }
@media (prefers-reduced-motion: no-preference) {
  .room-page > .room-content :is(.scene-strip, .tile-grid, .readings) {
    animation: view-enter 240ms var(--ease-out) backwards;
  }
}
@keyframes view-enter {
  from { opacity: 0; translate: 0 6px; scale: .985; }
}
</style>
