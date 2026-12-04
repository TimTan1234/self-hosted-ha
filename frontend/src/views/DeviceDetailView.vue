<script setup lang="ts">
import { computed, defineAsyncComponent, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { mdiArrowLeft, mdiPencilOutline, mdiPower } from '@mdi/js';
import type {
  BinarySensorDevice,
  ClimateDevice,
  CoverDevice,
  EVChargerDevice,
  FanDevice,
  LightDevice,
  SensorDevice,
  SwitchDevice,
  VehicleDevice,
} from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import DeviceMetaBar from '@/components/controls/DeviceMetaBar.vue';
import ClimateDetailPanel from '@/components/details/ClimateDetailPanel.vue';
import CoverDetailPanel from '@/components/details/CoverDetailPanel.vue';
import EVChargerDetailPanel from '@/components/details/EVChargerDetailPanel.vue';
import FanDetailPanel from '@/components/details/FanDetailPanel.vue';
import GenericDetailPanel from '@/components/details/GenericDetailPanel.vue';
import LightDetailPanel from '@/components/details/LightDetailPanel.vue';
import SensorDetailPanel from '@/components/details/SensorDetailPanel.vue';
import SwitchDetailPanel from '@/components/details/SwitchDetailPanel.vue';
import VehicleDetailPanel from '@/components/details/VehicleDetailPanel.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { isControllableActive } from '@/utils/deviceMeta';

const DeviceRenameDialog = defineAsyncComponent(
  () => import('@/components/controls/DeviceRenameDialog.vue'),
);

const route = useRoute();
const router = useRouter();
const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();
const ui = useUiStore();
const renameOpen = ref(false);

const alias = computed(() => (typeof route.params.alias === 'string' ? route.params.alias : ''));
const device = computed(() => devicesStore.byAlias[alias.value]);
const roomName = computed(() =>
  device.value ? (roomsStore.roomById(device.value.room)?.name ?? device.value.room) : '',
);
const isOffline = computed(() => devicesStore.isDeviceOffline(alias.value));
const isPending = computed(() => devicesStore.isDevicePending(alias.value));
const hasError = computed(() => devicesStore.hasDeviceErrorFlash(alias.value));

const isOn = computed(() => (device.value ? isControllableActive(device.value) : false));

const supportsHeaderPower = computed(() => {
  const t = device.value?.type;
  return t === 'light' || t === 'switch' || t === 'climate' || t === 'fan';
});

const backLabel = computed(() => {
  if (ui.kioskMode && ui.kioskRoom) {
    const rName = roomsStore.roomById(ui.kioskRoom)?.name ?? roomName.value;
    return rName ? `返回${rName}` : '返回';
  }
  return ui.kioskMode && roomName.value ? `返回${roomName.value}` : '返回';
});

const headerMode = computed(() =>
  device.value?.type === 'climate' ? (device.value as ClimateDevice).mode : null,
);

onUnmounted(() => {
  if (alias.value) {
    devicesStore.endDrag(alias.value);
  }
});

function goBack(): void {
  if (window.history.length > 1) {
    router.back();
  } else if (ui.kioskMode && ui.kioskRoom) {
    void router.push({ name: 'room', params: { id: ui.kioskRoom }, query: route.query });
  } else {
    void router.push({ path: '/', query: route.query });
  }
}
</script>

<template>
  <section class="detail-page">
    <header class="detail-bar">
      <button type="button" class="back-btn" @click="goBack">
        <MdiIcon :path="mdiArrowLeft" :size="20" />
        <span>{{ backLabel }}</span>
      </button>

      <div class="detail-titles">
        <div class="title-line">
          <h1>{{ device?.name ?? '设备不存在' }}</h1>
          <button
            v-if="device"
            type="button"
            class="edit-name-btn"
            aria-label="编辑设备名称"
            title="编辑"
            @click="renameOpen = true"
          >
            <MdiIcon :path="mdiPencilOutline" :size="18" />
          </button>
        </div>
        <p v-if="device" class="detail-sub">
          <span>{{ roomName }}</span>
          <span v-if="isPending" class="status-pill" data-kind="pending">同步中</span>
          <span v-else-if="hasError" class="status-pill" data-kind="error">失败</span>
          <span v-else-if="isOffline" class="status-pill" data-kind="offline">离线</span>
        </p>
      </div>

      <button
        v-if="device && supportsHeaderPower"
        type="button"
        class="header-power-btn"
        :data-on="isOn || undefined"
        :data-mode="headerMode || undefined"
        :disabled="isOffline"
        :aria-pressed="isOn"
        :aria-label="`${isOn ? '关闭' : '开启'}${device.name}`"
        @click="devicesStore.toggleDevicePower(alias)"
      >
        <MdiIcon :path="mdiPower" :size="20" />
      </button>
    </header>

    <div v-if="!device" class="empty-card">
      <p>暂未找到该设备信息，请等待中枢快照同步或返回首页查看设备列表。</p>
      <RouterLink :to="{ path: '/', query: route.query }" class="empty-home-btn">返回首页</RouterLink>
    </div>

    <template v-else>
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
      <EVChargerDetailPanel
        v-else-if="device.type === 'ev_charger'"
        :device="device as EVChargerDevice"
        :offline="isOffline"
      />
      <VehicleDetailPanel
        v-else-if="device.type === 'vehicle'"
        :device="device as VehicleDevice"
        :offline="isOffline"
      />
      <SensorDetailPanel
        v-else-if="device.type === 'sensor' || device.type === 'binary_sensor'"
        :device="device as SensorDevice | BinarySensorDevice"
      />
      <GenericDetailPanel v-else :device="device" />

      <DeviceMetaBar :device="device" />
    </template>

    <DeviceRenameDialog
      v-if="device && renameOpen"
      v-model:open="renameOpen"
      :device="device"
    />
  </section>
</template>

<style scoped>
.detail-page {
  width: 100%;
  max-width: 680px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.detail-bar {
  position: sticky;
  top: 0;
  z-index: 15;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) 0;
  background: var(--color-bg);
  border-bottom: 1px solid var(--color-border);
}

.back-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-height: var(--touch-min);
  padding: 0 var(--space-3);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
}

.back-btn > span {
  text-box: trim-both cap alphabetic;
}

.detail-titles {
  flex: 1;
  min-width: 0;
}

.title-line {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
}

.detail-titles h1 {
  font-size: var(--text-lg);
  font-weight: 600;
  overflow-wrap: anywhere;
  min-width: 0;
}

.edit-name-btn {
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  margin: -8px 0 -8px -4px;
  border: none;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--color-ink-muted);
}

.edit-name-btn:hover {
  background: var(--color-surface);
  color: var(--color-ink);
}

.detail-sub {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: 4px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.status-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 8px;
  border-radius: var(--radius-pill);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.status-pill[data-kind='pending'] {
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
}

.status-pill[data-kind='offline'] {
  background: var(--color-warn-soft);
  color: var(--color-warn);
}

.status-pill[data-kind='error'] {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.header-power-btn {
  flex-shrink: 0;
  display: inline-grid;
  place-items: center;
  width: var(--touch-min);
  height: var(--touch-min);
  border-radius: 50%;
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink-muted);
}

.header-power-btn[data-on] {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent-ink);
}

.header-power-btn[data-on][data-mode='cool'] {
  background: var(--color-cool);
  border-color: var(--color-cool);
}

.header-power-btn[data-on][data-mode='heat'] {
  background: var(--color-warm);
  border-color: var(--color-warm);
}

.header-power-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.empty-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-6);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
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
</style>
