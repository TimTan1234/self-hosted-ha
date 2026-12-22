<script setup lang="ts">
import { computed, defineAsyncComponent, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import { mdiArrowLeft, mdiChevronRight, mdiDeleteOutline, mdiPencilOutline, mdiPower, mdiStarOutline } from '@mdi/js';
import { ApiHttpError, setMainDevice } from '@/api/http';
import type {
  BinarySensorDevice,
  ClimateDevice,
  CoverDevice,
  EVChargerDevice,
  EventDevice,
  FanDevice,
  LightDevice,
  MediaPlayerDevice,
  SensorDevice,
  SwitchDevice,
  VehicleDevice,
} from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import AttachedEntitiesCard from '@/components/controls/AttachedEntitiesCard.vue';
import DeviceMetaBar from '@/components/controls/DeviceMetaBar.vue';
import DeviceControlSources from '@/components/controls/DeviceControlSources.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import ClimateDetailPanel from '@/components/details/ClimateDetailPanel.vue';
import CoverDetailPanel from '@/components/details/CoverDetailPanel.vue';
import EVChargerDetailPanel from '@/components/details/EVChargerDetailPanel.vue';
import EventDetailPanel from '@/components/details/EventDetailPanel.vue';
import FanDetailPanel from '@/components/details/FanDetailPanel.vue';
import GenericDetailPanel from '@/components/details/GenericDetailPanel.vue';
import LightDetailPanel from '@/components/details/LightDetailPanel.vue';
import MediaPlayerDetailPanel from '@/components/details/MediaPlayerDetailPanel.vue';
import SensorDetailPanel from '@/components/details/SensorDetailPanel.vue';
import SwitchDetailPanel from '@/components/details/SwitchDetailPanel.vue';
import VehicleDetailPanel from '@/components/details/VehicleDetailPanel.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useDiscoveryStore } from '@/stores/discovery';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import { useUiStore } from '@/stores/ui';
import { isControllableActive } from '@/utils/deviceMeta';
import { formatRemoveConflictMessage } from '@/utils/discovery';

const DeviceRenameDialog = defineAsyncComponent(
  () => import('@/components/controls/DeviceRenameDialog.vue'),
);

defineProps<{ drawer?: boolean }>();
const route = useRoute();
const router = useRouter();
const connection = useConnectionStore();
const devicesStore = useDevicesStore();
const discoveryStore = useDiscoveryStore();
const roomsStore = useRoomsStore();
const scenesStore = useScenesStore();
const schedulesStore = useSchedulesStore();
const ui = useUiStore();
const renameOpen = ref(false);
const removeOpen = ref(false);
const removing = ref(false);
const removeError = ref('');
const settingMain = ref(false);

const alias = computed(() => (typeof route.params.alias === 'string' ? route.params.alias : ''));
const device = computed(() => devicesStore.byAlias[alias.value]);
const parentDevice = computed(() => {
  const parentAlias = device.value?.parent;
  if (!parentAlias) return null;
  return devicesStore.byAlias[parentAlias] ?? null;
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

watch(
  () => devicesStore.lastRemovedEvent,
  (ev) => {
    if (!ev || ev.local || ev.alias !== alias.value) return;
    ui.pushToast('设备已移除', 'info');
    goBack();
  },
);

function openRemoveDialog(): void {
  removeError.value = '';
  removeOpen.value = true;
}

async function confirmRemove(): Promise<void> {
  if (!device.value || removing.value) return;
  removing.value = true;
  removeError.value = '';
  try {
    await devicesStore.removeDevice(device.value.alias);
    removeOpen.value = false;
    ui.pushToast('设备已移除', 'success');
    goBack();
  } catch (err) {
    if (err instanceof ApiHttpError && err.status === 409) {
      removeError.value = formatRemoveConflictMessage(err.detail, {
        sceneName: (id) => scenesStore.scenes.find((s) => s.id === id)?.name ?? id,
        scheduleName: (id) => schedulesStore.displayName(id),
        roomName: (id) => roomsStore.roomById(id)?.name ?? id,
      });
    } else {
      removeError.value = err instanceof Error ? err.message : '移除设备失败';
    }
  } finally {
    removing.value = false;
  }
}

function openParentDevice(): void {
  if (!parentDevice.value) return;
  void router.push({
    name: 'device',
    params: { alias: parentDevice.value.alias },
    query: route.query,
  });
}

async function handleSetMain(): Promise<void> {
  if (!device.value || settingMain.value) return;
  settingMain.value = true;
  try {
    await setMainDevice(device.value.alias);
    ui.pushToast('已设为主卡片', 'success');
  } catch (err) {
    if (err instanceof ApiHttpError && err.status === 503 && err.code === 'discovery_not_ready') {
      ui.pushToast('设备扫描尚未完成，请稍后再试', 'warning');
    } else {
      ui.pushToast(err instanceof Error ? err.message : '设为主卡片失败', 'error');
    }
  } finally {
    settingMain.value = false;
  }
}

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
  <section class="detail-page">
    <header class="detail-bar">
      <button
        type="button"
        class="back-btn"
        :class="{ 'is-icon-only': !ui.kioskMode }"
        :aria-label="backLabel"
        @click="goBack"
      >
        <MdiIcon :path="mdiArrowLeft" :size="20" />
        <span v-if="ui.kioskMode">{{ backLabel }}</span>
      </button>

      <div class="detail-titles">
        <div class="title-line" aria-live="polite">
          <h1>{{ device?.name ?? '设备不存在' }}</h1>
          <span v-if="device && roomName" class="room-pill">{{ roomName }}</span>
          <span v-if="device && isPending" class="status-pill" data-kind="pending">同步中</span>
          <span v-else-if="device && hasError" class="status-pill" data-kind="error">操作失败</span>
          <span v-else-if="device && isOffline" class="status-pill" data-kind="offline">{{ offlineText }}</span>
          <span v-else-if="device" class="status-pill" data-kind="online">
            <span class="online-dot" aria-hidden="true" />
            在线
          </span>
        </div>
      </div>

      <div class="detail-bar-actions">
        <button
          v-if="device && supportsHeaderPower && !(drawer && device.type === 'light')"
          type="button"
          class="header-power-btn"
          :data-on="(!isOffline && isOn) || undefined"
          :data-mode="headerMode || undefined"
          :disabled="isOffline"
          :aria-pressed="isOffline ? undefined : isOn"
          :aria-label="device.name + '，' + (isOffline ? offlineText : isOn ? '已开启' : '已关闭')"
          @click="devicesStore.toggleDevicePower(alias)"
        >
          <MdiIcon :path="mdiPower" :size="18" />
          <span class="header-power-label">{{ isOffline ? offlineText : isOn ? '已开启' : '已关闭' }}</span>
        </button>

        <button
          v-if="device"
          type="button"
          class="edit-name-btn"
          aria-label="编辑设备名称"
          title="编辑名称"
          @click="renameOpen = true"
        >
          <MdiIcon :path="mdiPencilOutline" :size="18" />
        </button>
      </div>
    </header>

    <div v-if="!device" class="empty-card">
      <p>暂未找到该设备信息，请等待中枢快照同步或返回首页查看设备列表。</p>
      <RouterLink :to="{ path: '/', query: route.query }" class="empty-home-btn">返回首页</RouterLink>
    </div>

    <template v-else>
      <p v-if="isOffline && offlineText === '设备离线'" class="offline-hint" role="status">
        暂时无法控制这台设备。请检查它的供电和连接，恢复后这里会自动更新。
      </p>
      <div v-if="parentDevice" class="parent-banner">
        <button type="button" class="parent-link-btn" @click="openParentDevice">
          <span>属于：{{ parentDevice.name }}</span>
          <MdiIcon :path="mdiChevronRight" :size="16" />
        </button>
        <button
          v-if="discoveryStore.isAdmin"
          type="button"
          class="set-main-btn"
          :disabled="settingMain"
          @click="handleSetMain"
        >
          <MdiIcon :path="mdiStarOutline" :size="16" />
          <span>{{ settingMain ? '设置中…' : '设为主卡片' }}</span>
        </button>
      </div>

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
        :device="device as EventDevice"
      />
      <GenericDetailPanel v-else :device="device" />

      <template v-if="!supportsHeaderPower && device.type !== 'cover'">
        <WeeklyScheduleCard v-if="schedulesStore.schedulesForDevice(alias).length" :device-alias="alias" />
        <DeviceControlSources v-else :alias="alias" />
      </template>
      <AttachedEntitiesCard :device="device" />

      <DeviceMetaBar :device="device" />

      <div v-if="device.discovered && discoveryStore.isAdmin" class="remove-card">
        <div class="remove-copy">
          <p class="remove-title">从系统移除</p>
          <p class="remove-hint">仅从本系统移除，不会删除 Home Assistant 中的实体。</p>
        </div>
        <button type="button" class="remove-btn" @click="openRemoveDialog">
          <MdiIcon :path="mdiDeleteOutline" :size="18" />
          <span>从系统移除</span>
        </button>
      </div>
    </template>

    <DeviceRenameDialog
      v-if="device && renameOpen"
      v-model:open="renameOpen"
      :device="device"
    />

    <Dialog v-if="device && removeOpen" v-model:open="removeOpen" presentation="auto">
      <DialogBackdrop class="confirm-backdrop" />
      <DialogContent class="confirm-dialog">
        <DialogTitle class="confirm-title">从系统移除设备？</DialogTitle>
        <DialogDescription class="confirm-desc">
          将移除「{{ device.name }}」（{{ device.alias }}）。移除后可随时在“新设备发现”中重新添加。
        </DialogDescription>
        <p v-if="removeError" class="confirm-error" role="alert">{{ removeError }}</p>
        <div class="confirm-actions">
          <button
            type="button"
            class="ghost-btn"
            :disabled="removing"
            @click="removeOpen = false"
          >
            取消
          </button>
          <button
            type="button"
            class="remove-btn"
            :disabled="removing"
            @click="confirmRemove"
          >
            <span>{{ removing ? '移除中…' : '确认移除' }}</span>
          </button>
        </div>
      </DialogContent>
    </Dialog>
  </section>
</template>

<style scoped>
.offline-hint { color: var(--color-warn); line-height: 1.6; font-size: var(--text-sm); }
.detail-page {
  width: 100%;
  max-width: 960px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

@media (min-width: 820px) {
  .detail-page {
    padding: var(--space-5);
    border-radius: var(--radius-xl);
    background: var(--color-surface);
    border: 1px solid var(--color-border);
  }
}

.detail-bar {
  position: sticky;
  top: 0;
  z-index: 15;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) 0 var(--space-3);
  background: var(--color-bg);
  border-bottom: 1px solid var(--color-border);
}

@media (min-width: 820px) {
  .detail-bar {
    position: static;
    padding: 0 0 var(--space-4);
    background: transparent;
  }
}

.back-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  padding: 0 var(--space-3);
  border-radius: var(--radius-pill);
  border: none;
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
}

.back-btn.is-icon-only {
  width: var(--touch-min);
  padding: 0;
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
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.detail-titles h1 {
  font-size: var(--text-lg);
  font-weight: 700;
  overflow-wrap: anywhere;
  min-width: 0;
}

.room-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  font-size: var(--text-xs);
  font-weight: 500;
  line-height: 1.2;
}

.detail-bar-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.edit-name-btn {
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  width: var(--touch-min);
  height: var(--touch-min);
  border: none;
  border-radius: 50%;
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
}

.edit-name-btn:hover {
  background: var(--color-border);
  color: var(--color-ink);
}

.status-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: var(--radius-pill);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.status-pill[data-kind='online'] {
  background: var(--color-ok-soft);
  color: var(--color-ok);
}

.online-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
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
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: var(--touch-min);
  height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
}

.header-power-label {
  display: none;
  text-box: trim-both cap alphabetic;
}

@media (min-width: 520px) {
  .header-power-label {
    display: inline;
  }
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

.parent-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 8px 10px 8px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
}

.parent-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: var(--touch-min);
  padding: 0 4px;
  border: none;
  background: transparent;
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 600;
}

.parent-link-btn:hover {
  color: var(--color-accent-text);
}

.set-main-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-surface-active);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 600;
}

.set-main-btn:disabled {
  opacity: 0.5;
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

.remove-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}

.remove-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.remove-title {
  font-size: var(--text-sm);
  font-weight: 600;
}

.remove-hint {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.remove-btn,
.ghost-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
}

.remove-btn > span,
.ghost-btn {
  text-box: trim-both cap alphabetic;
}

.ghost-btn {
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
}

.remove-btn {
  border: 1px solid var(--color-danger);
  background: var(--color-bg-subtle);
  color: var(--color-danger);
}

.remove-btn:disabled,
.ghost-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.confirm-backdrop {
  position: fixed;
  inset: 0;
  background: var(--color-overlay);
}

.confirm-dialog {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(420px, calc(100vw - 24px));
  padding: 20px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-ink);
  box-shadow: var(--shadow-sheet);
}

.confirm-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.confirm-desc {
  margin-top: var(--space-2);
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  line-height: 1.5;
}

.confirm-error {
  margin-top: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-xs);
  line-height: 1.5;
}

.confirm-actions {
  margin-top: var(--space-4);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}

.detail-page :deep(.control-hero) {
  background: radial-gradient(ellipse at 16% 0%, #324b60, transparent 64%), linear-gradient(124deg,#162433,#101b29);
  border: 1px solid #ffffff14;
  color: #f7faff;
  overflow: hidden;
}
.detail-page :deep(.control-hero .hero-info) { padding: 0 18px; gap: 18px; }
.detail-page :deep(.control-hero .hero-sub) { color: #c0cfde; font-size: 14px; }
.detail-page :deep(.control-hero .hero-power-btn) { max-width: 265px; }
.detail-page :deep(.control-hero .hero-power-btn:not([data-on])) { background: #ffffff12; color: white; border-color: #ffffff45; }
.detail-page :deep(.control-hero .hero-power-btn[data-on]) { background: #ffcf89; color: #392809; border-color: transparent; }
</style>
