<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { mdiChevronLeft, mdiClockOutline, mdiDotsHorizontal, mdiClose, mdiPlus } from '@mdi/js';
import DeviceMoreSheet from '@/components/controls/DeviceMoreSheet.vue';
import { garagePair } from '@/utils/garage';
import type {
  BinarySensorDevice,
  ClimateDevice,
  CoverDevice,
  EventDevice,
  FanDevice,
  LightDevice,
  MediaPlayerDevice,
  SensorDevice,
  SwitchDevice,
} from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import ClimateDetailPanel from '@/components/details/ClimateDetailPanel.vue';
import CoverDetailPanel from '@/components/details/CoverDetailPanel.vue';
import EventDetailPanel from '@/components/details/EventDetailPanel.vue';
import FanDetailPanel from '@/components/details/FanDetailPanel.vue';
import GenericDetailPanel from '@/components/details/GenericDetailPanel.vue';
import Sheet from '@/components/Sheet.vue';
import LightDetailPanel from '@/components/details/LightDetailPanel.vue';
import MediaPlayerDetailPanel from '@/components/details/MediaPlayerDetailPanel.vue';
import SensorDetailPanel from '@/components/details/SensorDetailPanel.vue';
import SwitchDetailPanel from '@/components/details/SwitchDetailPanel.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useSchedulesStore } from '@/stores/schedules';
import { useUiStore } from '@/stores/ui';
import '@/components/details/detail.css';
import GarageStage from '@/components/details/GarageStage.vue';

defineProps<{ drawer?: boolean; stacked?: boolean }>();
defineEmits<{ close: [] }>();
const timerOpen = ref(false);
const moreOpen = ref(false);
const timerButton = ref<HTMLButtonElement>();
const moreButton = ref<HTMLButtonElement>();
const route = useRoute();
const router = useRouter();
const connection = useConnectionStore();
const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();
const schedulesStore = useSchedulesStore();
const ui = useUiStore();
const weekly = ref<InstanceType<typeof WeeklyScheduleCard>>();
const alias = computed(() => (typeof route.params.alias === 'string' ? route.params.alias : ''));
const device = computed(() => devicesStore.byAlias[alias.value]);
watch(alias, () => { timerOpen.value = moreOpen.value = false; });
const garage = computed(() => {
  const d = device.value;
  if (!d || (d.type !== 'vehicle' && d.type !== 'ev_charger')) return;
  const other = d.type === 'vehicle' ? 'ev_charger' : 'vehicle';
  const matches = Object.values(devicesStore.byAlias).filter(item => item.room === d.room && item.type === other);
  return garagePair(matches.length === 1 ? [d, matches[0]] : [d]);
});
const roomName = computed(() =>
  device.value ? (roomsStore.roomById(device.value.room)?.name ?? device.value.room) : '',
);
const isOffline = computed(() => devicesStore.isDeviceOffline(alias.value));
const isPending = computed(() => devicesStore.isDevicePending(alias.value));
const hasError = computed(() => devicesStore.hasDeviceErrorFlash(alias.value));
const offlineText = computed(() => {
  if (connection.awaitingSnapshot || connection.usingCachedSnapshot) return '状态待确认';
  if (!connection.haConnected && !['ev_charger', 'vehicle'].includes(device.value?.type ?? '')) return '中枢离线';
  return '设备离线';
});

const showTimer = computed(() => ['light', 'switch', 'climate', 'fan', 'cover'].includes(device.value?.type ?? '')
  || !!schedulesStore.countdownFor(alias.value) || schedulesStore.schedulesForDevice(alias.value).length > 0);

const backLabel = computed(() => {
  if (ui.kioskMode && ui.kioskRoom) {
    const rName = roomsStore.roomById(ui.kioskRoom)?.name ?? roomName.value;
    return rName ? `返回${rName}` : '返回';
  }
  return ui.kioskMode && roomName.value ? `返回${roomName.value}` : '返回';
});

onUnmounted(() => {
  if (alias.value) {
    devicesStore.endDrag(alias.value);
  }
});

watch(
  () => devicesStore.lastRemovedEvent,
  (ev) => {
    if (!ev || ev.local || ev.alias !== alias.value) return;
    ui.pushToast('设备已移除', 'info');
    goBack();
  },
);

function goBack(): void {
  if (typeof window !== 'undefined' && window.history.state?.back) {
    router.back();
  } else if (ui.kioskMode && ui.kioskRoom) {
    void router.push({ name: 'room', params: { id: ui.kioskRoom }, query: route.query });
  } else {
    void router.push({ path: '/', query: route.query });
  }
}
</script>

<template>
  <section class="detail-page" :key="alias">
    <header v-if="device" class="detail-top">
      <button class="detail-round" :aria-label="stacked ? '返回' : drawer ? '关闭' : backLabel" @click="drawer ? $emit('close') : goBack()">
        <MdiIcon :path="drawer && !stacked ? mdiClose : mdiChevronLeft" :size="26" />
      </button>
      <h1 :class="{ 'sr-only': garage }">{{ device.name }}</h1>
      <div>
        <button v-if="!garage && showTimer" ref="timerButton" class="detail-round" aria-label="定时" aria-haspopup="dialog" @click="timerOpen = true">
          <MdiIcon :path="mdiClockOutline" :size="22" />
        </button>
        <button ref="moreButton" class="detail-round" aria-label="更多" aria-haspopup="dialog" @click="moreOpen = true">
          <MdiIcon :path="mdiDotsHorizontal" :size="26" />
        </button>
      </div>
      <span class="sr-only" role="status">{{ isOffline ? offlineText : hasError ? '操作失败' : isPending ? '同步中' : '在线' }}</span>
    </header>
    <div v-if="!device" class="empty-device">
      <p>没有找到这台设备</p>
      <RouterLink :to="{ path: '/', query: route.query }" class="empty-home-btn">返回首页</RouterLink>
    </div>

    <template v-else>
      <Sheet v-if="!garage && showTimer" v-model:open="timerOpen" title="定时" :trigger="timerButton">
        <template #action>
          <button v-if="weekly?.showAdd" class="detail-round" aria-label="新建定时" @click="weekly?.openCreate($event)"><MdiIcon :path="mdiPlus" :size="26" /></button>
        </template>
        <WeeklyScheduleCard ref="weekly" :device-alias="alias" />
      </Sheet>
      <LightDetailPanel
        v-if="device.type === 'light'"
        :device="device as LightDevice"
        :offline="isOffline"
      />
      <ClimateDetailPanel
        v-else-if="device.type === 'climate'"
        :device="device as ClimateDevice"
        :offline="isOffline"
      />
      <CoverDetailPanel
        v-else-if="device.type === 'cover'"
        :device="device as CoverDevice"
        :offline="isOffline"
      />
      <FanDetailPanel
        v-else-if="device.type === 'fan'"
        :device="device as FanDevice"
        :offline="isOffline"
      />
      <SwitchDetailPanel
        v-else-if="device.type === 'switch'"
        :device="device as SwitchDevice"
        :offline="isOffline"
      />
      <GarageStage v-else-if="garage" v-bind="garage" detail />
      <MediaPlayerDetailPanel
        v-else-if="device.type === 'media_player'"
        :key="device.alias"
        :device="device as MediaPlayerDevice"
        :offline="isOffline"
      />
      <SensorDetailPanel
        v-else-if="device.type === 'sensor' || device.type === 'binary_sensor'"
        :device="device as SensorDevice | BinarySensorDevice"
        :offline="isOffline"
      />
      <EventDetailPanel
        v-else-if="device.type === 'event'"
        :device="device as EventDevice" :offline="isOffline"
      />
      <GenericDetailPanel v-else :offline="isOffline" :device="device" />

    </template>
    <DeviceMoreSheet v-if="device" v-model:open="moreOpen" :device="device" :trigger="moreButton"
      :vehicle="device.type === 'ev_charger' ? garage?.vehicle : undefined" @removed="goBack" />
  </section>
</template>

<style scoped>
.empty-device {
  display: grid;
  justify-items: center;
  align-content: center;
  gap: var(--space-3);
  min-height: calc(100dvh - 96px);
  font-size: var(--detail-size, 17px);
}

.empty-home-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.detail-page {
  width: 100%; margin: 0 auto;
  isolation: isolate; display: block; max-width: 480px; padding: 40px 0 8px;
  border: 0; background: none;
}
:global(body:has(.recovery) .detail-page) { padding-top: 0; }
.detail-top { display: grid; grid-template-columns: 1fr minmax(0, auto) 1fr; column-gap: 12px; align-items: center; }
.detail-top h1 { text-align: center; font-size: var(--detail-size, 17px); font-weight: 600; line-height: 1.2; overflow: hidden; text-wrap: balance; padding-block: 2px; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.detail-top div { grid-column: 3; display: flex; justify-content: flex-end; gap: 8px; }
.device-drawer .detail-page { padding: 20px 24px 14px; --slider-h: 336px; }
@media (width < 960px) and (height < 824px) {
  .detail-page:has(.swatches) {
    display: flex;
    flex-direction: column;
    height: calc(100dvh - 2 * var(--space-4) - env(safe-area-inset-top) - env(safe-area-inset-bottom));
    min-height: min-content;
    padding-top: clamp(8px, 12dvh - 60px, 40px);
    --detail-value-gap: clamp(12px, 6dvh - 22px, 26px);
  }
}
@media (min-width: 960px) {
  .detail-page:has(.garage) { max-width: none; }
  .detail-page { padding-top: 14px; --detail-size: 20px; --touch-min: 52px; --detail-value-gap: 18px; }
}
[data-kiosk="true"] .detail-page { --detail-size: 20px; --detail-value-gap: 18px; }
</style>
