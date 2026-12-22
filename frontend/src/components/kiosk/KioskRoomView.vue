<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  mdiTuneVariant,
  mdiClockOutline,
  mdiClose,
  mdiHomeOutline,
  mdiMicrophoneOutline,
  mdiPencilOutline,
  mdiPlus,
  mdiPower,

} from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import { ApiHttpError } from '@/api/http';
import type { Device, KioskLayoutPayload, KioskReading, KioskScreensaverConfig } from '@/api/types';
import RoomLandscape from '@/components/RoomLandscape.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import { useAssistantStore } from '@/stores/assistant';
import RecoveryNotice from '@/components/RecoveryNotice.vue';
import WakeIndicator from '@/components/assistant/WakeIndicator.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useKioskStore } from '@/stores/kiosk';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import { useUiStore } from '@/stores/ui';
import {
  effectiveDisplayType,
  isControllableActive,
  resolveDeviceIcon,
  resolveMdiName,
  resolveSceneIcon,
} from '@/utils/deviceMeta';
import {
  cloneKioskDraft,
  defaultKioskScreensaver,
  draftAddReading,
  draftAddScene,
  draftAddTile,
  draftRemoveReading,
  draftRemoveScene,
  draftRemoveTile,
  draftReorderTiles,
  formatKioskReading,
  formatKioskTilePresentation,
  MAX_KIOSK_READINGS,
  MAX_KIOSK_SCENES,
  MAX_KIOSK_TILES,
  offActionForKioskDevice,
  parseKiosk422Errors,
  resolveKioskTileVisual,
  selectNextKioskSchedule,
} from '@/utils/kiosk';

const KioskPickerDialog = defineAsyncComponent(() => import('./KioskPickerDialog.vue'));
const KioskScreensaverSheet = defineAsyncComponent(() => import('./KioskScreensaverSheet.vue'));

const props = defineProps<{
  roomId: string;
}>();

const route = useRoute();
const router = useRouter();
const ui = useUiStore();
const assistantStore = useAssistantStore();
const connection = useConnectionStore();
const roomsStore = useRoomsStore();
const devicesStore = useDevicesStore();
const scenesStore = useScenesStore();
const schedulesStore = useSchedulesStore();
const kioskStore = useKioskStore();

const now = ref(new Date());
let clockTimer: ReturnType<typeof setInterval> | null = null;

const editMode = ref(false);
const draft = ref<KioskLayoutPayload>({
  tiles: [],
  readings: [],
  scenes: [],
  screensaver: defaultKioskScreensaver(),
});
const saving = ref(false);
const resetting = ref(false);
const confirmResetOpen = ref(false);
const saveErrors = ref<string[]>([]);
const pickerKind = ref<'tile' | 'reading' | 'scene' | null>(null);
const pickerOpen = ref(false);
const screensaverOpen = ref(false);
const editAnnouncement = ref('');

// Long-press vs quick-tap tracking for view mode
interface LongPressState {
  alias: string;
  pointerId: number;
  startX: number;
  startY: number;
  timer: ReturnType<typeof setTimeout>;
}

let activeLongPress: LongPressState | null = null;
let suppressedClickAlias: string | null = null;

// Pointer drag-and-drop reorder state for edit mode tiles
const tileSlotRefs = new Map<number, HTMLElement>();
const dragState = ref<{
  fromIndex: number;
  overIndex: number;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
} | null>(null);

function setTileSlotRef(idx: number, el: unknown): void {
  if (el instanceof HTMLElement) {
    tileSlotRefs.set(idx, el);
  } else {
    tileSlotRefs.delete(idx);
  }
}

const activeRoom = computed(() => roomsStore.roomById(props.roomId));
const roomDevices = computed(() => Object.values(devicesStore.byAlias).filter(d => d.room === props.roomId));
const roomStatus = computed(() => {
  const known = roomDevices.value.filter(d =>
    !devicesStore.isDeviceOffline(d.alias) && !devicesStore.isDevicePending(d.alias));
  const unknown = roomDevices.value.length - known.length;
  const lights = known.filter(d => effectiveDisplayType(d) === 'light');
  const running = known.filter(d => effectiveDisplayType(d) !== 'light' && isControllableActive(d));
  const summary = [];
  if (lights.length) summary.push(lights.filter(isControllableActive).length + ' 盏灯开启');
  if (running.length) summary.push(running.length + ' 台其他设备运行中');
  if (unknown) summary.push(unknown + ' 台状态待确认');
  return summary.join('　·　');
});
const roomIcon = computed(() => resolveMdiName(activeRoom.value?.icon) ?? mdiHomeOutline);
const storedLayout = computed(() => kioskStore.layoutForRoom(props.roomId));

const fallbackLayout = computed<KioskLayoutPayload>(() => {
  const controllableTypes = new Set([
    'switch',
    'light',
    'fan',
    'cover',
    'climate',
    'media_player',
    'ev_charger',
  ]);
  const all = Object.values(devicesStore.byAlias);
  const tiles = all
    .filter((d) => d.room === props.roomId && controllableTypes.has(d.type))
    .slice(0, MAX_KIOSK_TILES)
    .map((d) => d.alias);
  const readings = all
    .filter((d) => d.room === props.roomId && d.type === 'sensor')
    .slice(0, 3)
    .map((d) => ({ device: d.alias, attr: null }));
  const roomAliasSet = new Set(all.filter((d) => d.room === props.roomId).map((d) => d.alias));
  const scenes = scenesStore.scenes
    .filter((sc) => sc.actions.length && sc.actions.every((a) => roomAliasSet.has(a.device)))
    .slice(0, 4)
    .map((sc) => sc.id);
  return {
    tiles,
    readings,
    scenes,
    screensaver: defaultKioskScreensaver(),
  };
});

const activePayload = computed<KioskLayoutPayload>(() => {
  if (editMode.value) return draft.value;
  if (storedLayout.value) {
    return {
      tiles: storedLayout.value.tiles,
      readings: storedLayout.value.readings,
      scenes: storedLayout.value.scenes,
      screensaver: storedLayout.value.screensaver,
    };
  }
  return fallbackLayout.value;
});

watch(
  () => props.roomId,
  (roomId) => {
    if (!roomId) return;
    editMode.value = false;
    kioskStore.setEditMode(false);
    saveErrors.value = [];
    if (!kioskStore.layoutForRoom(roomId)) {
      void kioskStore.fetchLayout(roomId).catch(() => {});
    }
  },
  { immediate: true },
);

watch(
  () => pickerOpen.value,
  (isOpen) => {
    if (!isOpen) pickerKind.value = null;
  },
);

const timeText = computed(() =>
  now.value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }),
);

const dateText = computed(() => {
  const md = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' }).format(now.value);
  const wd = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(now.value);
  return `${md} ${wd}`;
});

const readingEntries = computed(() =>
  activePayload.value.readings.map((r, index) => {
    const formatted = formatKioskReading(r, devicesStore.byAlias[r.device], activeRoom.value?.name);
    if (devicesStore.isDeviceOffline(r.device)) {
      formatted.valueText = '—';
      formatted.unitText = '';
      formatted.tone = 'default';
    }
    return { index, raw: r, formatted };
  }),
);

const nextSchedule = computed(() =>
  selectNextKioskSchedule(schedulesStore.schedules, activePayload.value),
);

const sceneEntries = computed(() =>
  activePayload.value.scenes.map(id => {
    const scene = scenesStore.sceneById(id);
    return { id, scene, local: scene && scenesStore.localTo(scene, props.roomId) };
  }),
);

const tileEntries = computed(() =>
  activePayload.value.tiles
    .map((alias, index) => {
      const dev = devicesStore.byAlias[alias];
      return { alias, index, device: dev };
    })
    .filter((entry): entry is { alias: string; index: number; device: Device } => Boolean(entry.device))
    .map(entry => {
      const offline = devicesStore.isDeviceOffline(entry.alias);
      const pending = devicesStore.isDevicePending(entry.alias);
      const display = offline && connection.controlsBlocked
        ? { pill: '待确认', subtitle: '等待状态同步', progressPct: null }
        : formatKioskTilePresentation(entry.device, offline, pending);
      return { ...entry, display, offline, pending };
    }),
);

const hasActiveRoomDevices = computed(() =>
  tileEntries.value.some(({ device, alias }) => device.room === props.roomId &&
    !device.protect_power && !devicesStore.isDeviceOffline(alias) &&
    !devicesStore.isDevicePending(alias) && Boolean(offActionForKioskDevice(device))),
);

function tileVisualStyle(device: Device): Record<string, string> | undefined {
  if (!isControllableActive(device)) return undefined;
  const v = resolveKioskTileVisual(device);
  return {
    '--tile-tint': v.tint,
    '--tile-glow': v.glow,
    '--tile-pill-ink': v.pillInk,
  };
}

function openDeviceDetail(alias: string): void {
  void router.push({ name: 'device', params: { alias }, query: route.query });
}

function clearLongPress(): void {
  if (activeLongPress) {
    clearTimeout(activeLongPress.timer);
    activeLongPress = null;
  }
}

function onViewTilePointerDown(alias: string, event: PointerEvent): void {
  if (editMode.value || event.button !== 0) return;
  clearLongPress();
  suppressedClickAlias = null;
  const startX = event.clientX;
  const startY = event.clientY;
  const timer = setTimeout(() => {
    activeLongPress = null;
    suppressedClickAlias = alias;
    openDeviceDetail(alias);
  }, 480);
  activeLongPress = { alias, pointerId: event.pointerId, startX, startY, timer };
}

function onViewTilePointerMove(event: PointerEvent): void {
  if (!activeLongPress || event.pointerId !== activeLongPress.pointerId) return;
  const dist = Math.hypot(event.clientX - activeLongPress.startX, event.clientY - activeLongPress.startY);
  if (dist > 12) {
    clearLongPress();
  }
}

function onViewTilePointerEnd(event: PointerEvent): void {
  if (activeLongPress && event.pointerId === activeLongPress.pointerId) {
    clearLongPress();
  }
}

function onViewTileClick(device: Device, event: MouseEvent): void {
  if (editMode.value) return;
  if (suppressedClickAlias === device.alias) {
    suppressedClickAlias = null;
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (devicesStore.isDeviceOffline(device.alias) || devicesStore.isDevicePending(device.alias)) return;
  const pres = formatKioskTilePresentation(
    device,
    devicesStore.isDeviceOffline(device.alias),
    devicesStore.isDevicePending(device.alias),
  );
  if (pres.canQuickToggle) {
    void devicesStore.toggleDevicePower(device.alias);
  } else {
    openDeviceDetail(device.alias);
  }
}

const batchBusy = ref(false);
const batchResult = ref('');
watch(() => props.roomId, () => { batchResult.value = ''; });

function confirmedOff(device?: Device): boolean {
  if (!device?.available) return false;
  if (device.type === 'cover' && 'moving' in device) return !device.moving && (device.position === 0 ||
    (device.position == null && device.state === 'closed'));
  if (device.type === 'climate' && 'mode' in device) return device.mode === 'off';
  return 'on' in device && device.on === false;
}

async function turnOffAllRoomDevices(): Promise<void> {
  if (editMode.value || batchBusy.value || connection.controlsBlocked) return;
  const room = props.roomId;
  const skipped: string[] = [];
  const targets = tileEntries.value.flatMap(({ alias, device }) => {
    if (device.type === 'ev_charger' || device.type === 'vehicle') return [];
    if (devicesStore.isDeviceOffline(alias) || devicesStore.isDevicePending(alias) ||
      device.protect_power || device.room !== room) {
      skipped.push(device.name);
      return [];
    }
    const act = offActionForKioskDevice(device);
    return act ? [{ alias, name: device.name, ...act }] : [];
  });
  batchBusy.value = true;
  batchResult.value = '';
  try {
    const results = await Promise.all(targets.map(async t =>
      confirmedOff(await devicesStore.dispatchAndConfirm(t.alias, t.action, t.params))));
    if (room !== props.roomId) return;
    const failed = targets.filter((_, i) => !results[i]).map(t => t.name);
    const summary = ['已确认关闭 ' + (targets.length - failed.length) + ' 台'];
    if (failed.length) summary.push('未确认：' + failed.join('、'));
    if (skipped.length) summary.push('跳过：' + skipped.join('、'));
    if (failed.length || skipped.length) batchResult.value = summary.join('。');
    else ui.pushToast(summary[0]!, 'success');
  } finally {
    batchBusy.value = false;
  }
}

function enterEditMode(): void {
  clearLongPress();
  const base = storedLayout.value
    ? cloneKioskDraft(storedLayout.value)
    : cloneKioskDraft({ room: props.roomId, ...fallbackLayout.value, customized: false });
  draft.value = base;
  saveErrors.value = [];
  editMode.value = true;
  kioskStore.setEditMode(true);
}

function cancelEditMode(): void {
  cleanupTileDrag();
  editMode.value = false;
  kioskStore.setEditMode(false);
  saveErrors.value = [];
}

function openPicker(kind: 'tile' | 'reading' | 'scene'): void {
  pickerKind.value = kind;
  pickerOpen.value = true;
}

function handleAddTile(alias: string): void {
  saveErrors.value = [];
  draft.value = draftAddTile(draft.value, alias);
}

function handleRemoveTile(alias: string): void {
  saveErrors.value = [];
  draft.value = draftRemoveTile(draft.value, alias);
}

function handleAddReading(reading: KioskReading): void {
  saveErrors.value = [];
  draft.value = draftAddReading(draft.value, reading, devicesStore.byAlias);
}

function handleRemoveReading(index: number): void {
  saveErrors.value = [];
  draft.value = draftRemoveReading(draft.value, index);
}

function handleAddScene(sceneId: string): void {
  saveErrors.value = [];
  draft.value = draftAddScene(draft.value, sceneId);
}

function handleRemoveScene(sceneId: string): void {
  saveErrors.value = [];
  draft.value = draftRemoveScene(draft.value, sceneId);
}

function handleScreensaverUpdate(next: KioskScreensaverConfig): void {
  saveErrors.value = [];
  draft.value = { ...draft.value, screensaver: next };
}

// Tile drag-and-drop reorder in edit mode
function cleanupTileDrag(): void {
  dragState.value = null;
  if (typeof window !== 'undefined') {
    window.removeEventListener('pointermove', onWindowTileDragMove);
    window.removeEventListener('pointerup', onWindowTileDragUp);
    window.removeEventListener('pointercancel', onWindowTileDragCancel);
    window.removeEventListener('keydown', onWindowTileDragKeydown);
  }
}

function hitTestTileIndex(clientX: number, clientY: number, fallbackIdx: number): number {
  for (const [idx, el] of tileSlotRefs.entries()) {
    const rect = el.getBoundingClientRect();
    if (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      return idx;
    }
  }
  return fallbackIdx;
}

function onEditTilePointerDown(idx: number, event: PointerEvent): void {
  if (!editMode.value || event.button !== 0 || draft.value.tiles.length < 2) return;
  if ((event.target as Element | null)?.closest('.x-remove-btn')) return;

  dragState.value = {
    fromIndex: idx,
    overIndex: idx,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    active: false,
  };
  window.addEventListener('pointermove', onWindowTileDragMove);
  window.addEventListener('pointerup', onWindowTileDragUp);
  window.addEventListener('pointercancel', onWindowTileDragCancel);
  window.addEventListener('keydown', onWindowTileDragKeydown);
}

function onWindowTileDragMove(event: PointerEvent): void {
  const cur = dragState.value;
  if (!cur || event.pointerId !== cur.pointerId) return;
  if (!cur.active) {
    if (Math.hypot(event.clientX - cur.startX, event.clientY - cur.startY) < 8) return;
    cur.active = true;
  }
  cur.overIndex = hitTestTileIndex(event.clientX, event.clientY, cur.overIndex);
}

function onWindowTileDragUp(event: PointerEvent): void {
  const cur = dragState.value;
  if (!cur || event.pointerId !== cur.pointerId) return;
  const { active, fromIndex, overIndex } = cur;
  cleanupTileDrag();
  if (active && fromIndex !== overIndex) {
    draft.value = draftReorderTiles(draft.value, fromIndex, overIndex);
    editAnnouncement.value = `已调整设备顺序至第 ${overIndex + 1} 位`;
  }
}

function onWindowTileDragCancel(): void {
  cleanupTileDrag();
}

function onWindowTileDragKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    cleanupTileDrag();
    editAnnouncement.value = '已取消拖动排序';
  }
}

function onEditTileKeydown(idx: number, event: KeyboardEvent): void {
  if (!editMode.value || draft.value.tiles.length < 2) return;
  let targetIdx: number | null = null;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    targetIdx = idx - 1;
  } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    targetIdx = idx + 1;
  }
  if (targetIdx === null || targetIdx < 0 || targetIdx >= draft.value.tiles.length) return;
  event.preventDefault();
  draft.value = draftReorderTiles(draft.value, idx, targetIdx);
  editAnnouncement.value = `已将设备移至第 ${targetIdx + 1} 位`;
}

async function saveEditMode(): Promise<void> {
  if (saving.value || !props.roomId) return;
  saving.value = true;
  saveErrors.value = [];
  try {
    await kioskStore.saveLayout(props.roomId, draft.value);
    editMode.value = false;
    kioskStore.setEditMode(false);
    ui.pushToast('终端布局已保存', 'success');
  } catch (err) {
    if (err instanceof ApiHttpError && err.status === 422 && err.detail !== undefined) {
      const items = parseKiosk422Errors(err.detail);
      saveErrors.value = items.length ? items : [err.message];
    } else {
      saveErrors.value = [err instanceof Error ? err.message : '保存终端布局失败'];
    }
  } finally {
    saving.value = false;
  }
}

async function confirmResetDefault(): Promise<void> {
  if (resetting.value || !props.roomId) return;
  resetting.value = true;
  saveErrors.value = [];
  try {
    await kioskStore.resetLayout(props.roomId);
    confirmResetOpen.value = false;
    editMode.value = false;
    kioskStore.setEditMode(false);
    ui.pushToast('已恢复房间默认布局', 'success');
  } catch (err) {
    saveErrors.value = [err instanceof Error ? err.message : '恢复默认布局失败'];
  } finally {
    resetting.value = false;
  }
}

onMounted(() => {
  clockTimer = setInterval(() => {
    now.value = new Date();
  }, 15_000);
  if (!schedulesStore.loaded && !schedulesStore.loading) {
    void schedulesStore.fetchSchedules().catch(() => {});
  }
});

onUnmounted(() => {
  if (clockTimer !== null) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
  clearLongPress();
  cleanupTileDrag();
  kioskStore.setEditMode(false);
});
</script>

<template>
  <section
    class="kiosk-v2"
    :class="{ 'is-edit': editMode }"
    :aria-label="`${activeRoom?.name ?? roomId} 壁挂终端`"
  >
    <button v-if="batchResult" class="batch-result" @click="batchResult = ''">
      <span role="status">{{ batchResult }}</span>　关闭提示
    </button>
    <div class="sr-only" role="status" aria-live="polite">{{ editAnnouncement }}</div>

    <div class="kiosk-grid">
      <aside class="kiosk-ambient">
        <div class="room-window">
          <header class="ambient-head">
            <div class="room-title-row">
              <MdiIcon :path="roomIcon" :size="24" />
              <h1 class="room-name-text">{{ activeRoom?.name ?? roomId }}</h1>
            </div>

            <button
              v-if="!editMode"
              type="button"
              class="kiosk-edit-btn"
              @click="enterEditMode"
            >
              <MdiIcon :path="mdiPencilOutline" :size="20" />
              <span>编辑</span>
            </button>
          </header>

          <p class="ambient-date">{{ dateText }}</p>
          <p class="ambient-clock tabular-nums">{{ timeText }}</p>
          <WakeIndicator v-if="!ui.screensaverActive" class="kiosk-mic" />
          <RecoveryNotice v-if="connection.status !== 'connected'" class="kiosk-offline-banner" />
          <RoomLandscape v-else-if="!editMode" class="wall-art" :room="roomId" :devices="roomDevices" />
        </div>

        <p v-if="!editMode && roomStatus" class="room-status">{{ roomStatus }}</p>
        <div v-if="editMode || readingEntries.length" class="readings-grid">
          <div
            v-for="entry in readingEntries"
            :key="`${entry.formatted.key}-${entry.index}`"
            class="reading-cell"
          >
            <p class="reading-val tabular-nums" :data-tone="entry.formatted.tone">
              {{ entry.formatted.valueText }}<small v-if="entry.formatted.unitText">{{ entry.formatted.unitText }}</small>
            </p>
            <p class="reading-lbl">{{ entry.formatted.label }}</p>
            <button
              v-if="editMode"
              type="button"
              class="x-remove-btn reading-x"
              :aria-label="`移除读数 ${entry.formatted.label}`"
              @click="handleRemoveReading(entry.index)"
            >
              <MdiIcon :path="mdiClose" :size="18" />
            </button>
          </div>

          <button
            v-if="editMode && activePayload.readings.length < MAX_KIOSK_READINGS"
            type="button"
            class="add-dashed reading-add"
            @click="openPicker('reading')"
          >
            <MdiIcon :path="mdiPlus" :size="22" />
            <span>读数</span>
          </button>
        </div>

        <p v-if="nextSchedule" class="next-schedule">
          <MdiIcon :path="mdiClockOutline" :size="22" class="next-icon" />
          <span>
            <b>{{ nextSchedule.hhmm }}</b> 自动运行「{{ nextSchedule.schedule.name }}」
          </span>
        </p>

        <div class="scenes-dock">
          <h2 v-if="!editMode && sceneEntries.length" class="dock-title">快捷场景</h2>
          <div
            v-for="entry in sceneEntries"
            :key="entry.id"
            class="scene-slot"
          >
            <button
              v-if="!editMode"
              type="button"
              class="kiosk-scene-btn"
              :disabled="!entry.scene || connection.controlsBlocked || scenesStore.isRunning(entry.id)"
              @click="scenesStore.executeScene(entry.id, roomId)"
            >
              <MdiIcon :path="resolveSceneIcon(entry.scene?.icon)" :size="26" />
              <span class="scene-caption">
                {{ scenesStore.isRunning(entry.id) ? '执行中…' : (entry.scene?.name ?? '场景已移除') }}
                <small v-if="entry.scene && !entry.local">涉及其他房间</small>
              </span>
            </button>

            <div v-else class="kiosk-scene-btn is-edit-card">
              <MdiIcon :path="resolveSceneIcon(entry.scene?.icon)" :size="26" />
              <span>{{ entry.scene?.name ?? entry.id }}</span>
              <button
                type="button"
                class="x-remove-btn"
                :aria-label="`移除场景 ${entry.scene?.name ?? entry.id}`"
                @click="handleRemoveScene(entry.id)"
              >
                <MdiIcon :path="mdiClose" :size="18" />
              </button>
            </div>
          </div>

          <button
            v-if="editMode && activePayload.scenes.length < MAX_KIOSK_SCENES"
            type="button"
            class="add-dashed scene-add"
            @click="openPicker('scene')"
          >
            <MdiIcon :path="mdiPlus" :size="22" />
            <span>添加场景</span>
          </button>

          <button
            type="button"
            class="kiosk-scene-btn scene-all-off"
            :disabled="editMode || batchBusy || connection.controlsBlocked || !hasActiveRoomDevices"
            @click="turnOffAllRoomDevices"
          >
            <MdiIcon :path="mdiPower" :size="24" />
            <span>{{ batchBusy ? '正在核对设备…' : '关闭面板设备' }}</span>
          </button>

          <button
            v-if="!editMode && assistantStore.enabled"
            type="button"
            class="kiosk-scene-btn kiosk-assistant-btn"
            :data-live="assistantStore.liveActive || undefined"
            @click="
              assistantStore.liveActive
                ? assistantStore.stopLive()
                : assistantStore.openPanelAndStartLive(roomId)
            "
          >
            <MdiIcon :path="mdiMicrophoneOutline" :size="24" />
            <span>{{ assistantStore.liveActive ? '结束对话' : `问${assistantStore.name}` }}</span>
            <span v-if="assistantStore.openPending.length" class="kiosk-pending-pill tabular-nums">
              {{ assistantStore.openPending.length }} 待确认
            </span>
          </button>
        </div>
      </aside>

      <section class="kiosk-devices" aria-label="设备控制区">
        <div class="devices-grid">
          <div
            v-for="(entry, idx) in tileEntries"
            :key="entry.alias"
            :ref="(el) => setTileSlotRef(idx, el)"
            class="tile-slot"
            :data-tile-idx="idx"
            :class="{
              'is-wide': !editMode && tileEntries.length % 2 === 1 && idx === tileEntries.length - 1,
              'is-drag-source': dragState?.active && dragState.fromIndex === idx,
              'is-drag-over':
                dragState?.active &&
                dragState.overIndex === idx &&
                dragState.fromIndex !== idx,
            }"
          >
            <button
              v-if="!editMode"
              type="button"
              class="kiosk-tile"
              :data-on="!entry.offline && isControllableActive(entry.device) ? 'true' : 'false'"
              :data-pending="entry.pending ? 'true' : 'false'"
              :aria-disabled="entry.offline || entry.pending"
              :data-disabled="entry.offline ? 'true' : 'false'"
              :data-error="devicesStore.hasDeviceErrorFlash(entry.alias) ? 'true' : 'false'"
              :style="entry.offline ? undefined : tileVisualStyle(entry.device)"
              @pointerdown="onViewTilePointerDown(entry.alias, $event)"
              @pointermove="onViewTilePointerMove"
              @pointerup="onViewTilePointerEnd"
              @pointercancel="onViewTilePointerEnd"
              @contextmenu.prevent
              @click="onViewTileClick(entry.device, $event)"
            >
              <span class="tile-top-row">
                <span class="tile-icon">
                  <MdiIcon
                    :path="resolveDeviceIcon(entry.device, ui.getLightFixtureOverride(entry.alias))"
                    :size="32"
                  />
                </span>
                <span class="tile-pill">
                  {{ entry.display.pill }}
                </span>
              </span>

              <span class="tile-name">{{ entry.device.name }}</span>
              <span class="tile-state tabular-nums">
                {{ entry.display.subtitle }}
              </span>

              <span
                v-if="
                  entry.display.progressPct !== null
                "
                class="tile-bar"
                aria-hidden="true"
              >
                <i
                  :style="{
                    width: `${entry.display.progressPct}%`,
                  }"
                />
              </span>
            </button>

            <div
              v-else
              class="kiosk-tile is-edit-tile"
              :data-on="!entry.offline && isControllableActive(entry.device) ? 'true' : 'false'"
              :style="entry.offline ? undefined : tileVisualStyle(entry.device)"
              tabindex="0"
              role="group"
              :aria-label="`${entry.device.name}，按方向键可调整排序`"
              @pointerdown="onEditTilePointerDown(idx, $event)"
              @keydown="onEditTileKeydown(idx, $event)"
            >
              <span class="tile-top-row">
                <span class="tile-icon">
                  <MdiIcon
                    :path="resolveDeviceIcon(entry.device, ui.getLightFixtureOverride(entry.alias))"
                    :size="32"
                  />
                </span>
              </span>

              <span class="tile-name">{{ entry.device.name }}</span>
              <span class="tile-state tabular-nums">
                {{ entry.display.subtitle }}
              </span>

              <span
                v-if="
                  entry.display.progressPct !== null
                "
                class="tile-bar"
                aria-hidden="true"
              >
                <i
                  :style="{
                    width: `${entry.display.progressPct}%`,
                  }"
                />
              </span>

              <button
                type="button"
                class="x-remove-btn"
                :aria-label="`移除设备 ${entry.device.name}`"
                @pointerdown.stop
                @click.stop="handleRemoveTile(entry.alias)"
              >
                <MdiIcon :path="mdiClose" :size="18" />
              </button>
            </div>
            <button
              v-if="!editMode"
              type="button"
              class="tile-adjust"
              :aria-label="'调节' + entry.device.name"
              @click="openDeviceDetail(entry.alias)"
            >
              <MdiIcon :path="mdiTuneVariant" :size="24" />
            </button>
          </div>

          <button
            v-if="editMode && activePayload.tiles.length < MAX_KIOSK_TILES"
            type="button"
            class="add-dashed tile-add"
            @click="openPicker('tile')"
          >
            <MdiIcon :path="mdiPlus" :size="24" />
            <span>添加设备</span>
          </button>
        </div>

        <p v-if="editMode" class="kiosk-hint">
          <span>拖动设备方块可调整排序</span>
        </p>
      </section>
    </div>

    <div v-if="editMode" class="kiosk-edit-dock">
      <ul v-if="saveErrors.length" class="kiosk-error-box" role="alert">
        <li v-for="(errMsg, idx) in saveErrors" :key="idx">{{ errMsg }}</li>
      </ul>

      <div class="kiosk-editbar" role="toolbar" aria-label="编辑终端布局">
        <span class="editbar-title">编辑本房间终端</span>
        <button type="button" class="bar-btn" @click="screensaverOpen = true">
          屏保与壁纸
        </button>
        <button
          type="button"
          class="bar-btn"
          :disabled="saving || resetting"
          @click="confirmResetOpen = true"
        >
          恢复默认
        </button>
        <button type="button" class="bar-btn" :disabled="saving" @click="cancelEditMode">
          取消
        </button>
        <button
          type="button"
          class="bar-btn bar-done"
          :disabled="saving"
          @click="saveEditMode"
        >
          {{ saving ? '保存中…' : '完成' }}
        </button>
      </div>
    </div>

    <KioskPickerDialog
      v-if="pickerOpen && pickerKind"
      v-model:open="pickerOpen"
      :kind="pickerKind"
      :room-id="roomId"
      :selected-tiles="draft.tiles"
      :selected-readings="draft.readings"
      :selected-scenes="draft.scenes"
      @add-tile="handleAddTile"
      @add-reading="handleAddReading"
      @add-scene="handleAddScene"
    />

    <KioskScreensaverSheet
      v-if="screensaverOpen"
      v-model:open="screensaverOpen"
      :screensaver="draft.screensaver"
      @update:screensaver="handleScreensaverUpdate"
    />

    <Dialog v-if="confirmResetOpen" v-model:open="confirmResetOpen" presentation="auto">
      <DialogBackdrop class="confirm-backdrop" />
      <DialogContent class="confirm-dialog" aria-labelledby="kiosk-reset-title">
        <DialogTitle id="kiosk-reset-title" class="confirm-title">
          恢复房间默认布局？
        </DialogTitle>
        <DialogDescription class="confirm-desc">
          恢复默认后将清除本房间自定义终端配置与壁纸设置，并重新按房间设备与场景自动生成。
        </DialogDescription>
        <div class="confirm-actions">
          <button
            type="button"
            class="bar-btn"
            :disabled="resetting"
            @click="confirmResetOpen = false"
          >
            取消
          </button>
          <button
            type="button"
            class="bar-btn bar-danger"
            :disabled="resetting"
            @click="confirmResetDefault"
          >
            {{ resetting ? '恢复中…' : '确认恢复' }}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  </section>
</template>

<style scoped>
.batch-result {
  position: fixed; z-index: 30; left: 50%; bottom: 20px; transform: translateX(-50%);
  padding: 18px 24px; max-width: 80vw; max-height: 35vh; overflow: auto;
  background: var(--color-surface-elevated); color: var(--color-ink);
  border: 1px solid var(--color-warn); border-radius: 16px; box-shadow: var(--shadow-sheet);
}
.kiosk-v2 {
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  padding: clamp(20px, 2.5vw, 32px) clamp(24px, 3.2vw, 42px);
  background: var(--color-bg);
  color: var(--color-ink);
  font-variant-numeric: tabular-nums;
  user-select: none;
}

.kiosk-v2.is-edit {
  padding-top: 22px;
  padding-bottom: 108px;
}

.kiosk-mic {
  margin-block: var(--space-2);
  border-radius: var(--radius-sm);
}

.kiosk-offline-banner {
  margin-bottom: 18px;
  border-radius: var(--radius-md);
}

.kiosk-grid {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: clamp(24px, 3vw, 40px);
}

@media (min-width: 900px) {
  .kiosk-grid {
    grid-template-columns: minmax(350px, 35fr) minmax(0, 65fr);
  }
}

.kiosk-ambient {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.ambient-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.room-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--color-ink-muted);
  min-width: 0;
}

.room-name-text {
  font-size: var(--text-base);
  font-weight: 500;
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.kiosk-edit-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 52px;
  padding: 0 20px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-ink-subtle);
  font-size: 1rem;
  font-weight: 500;
  line-height: 1.2;
  flex-shrink: 0;
}

.kiosk-edit-btn > span {
  text-box: trim-both cap alphabetic;
}

.kiosk-edit-btn:hover {
  border-color: var(--color-border-control);
  color: var(--color-ink);
}

.ambient-date {
  margin-top: 24px;
  font-size: var(--text-lg);
  color: var(--color-ink-muted);
}

.ambient-clock {
  margin-top: 6px;
  font-size: var(--text-kiosk-clock);
  font-weight: 500;
  line-height: 1;
  letter-spacing: -0.03em;
  color: var(--color-ink);
}

.readings-grid {
  margin-top: 28px;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, auto));
  justify-content: start;
  gap: 18px 34px;
}

.is-edit .readings-grid {
  grid-template-columns: repeat(3, minmax(0, auto)) auto;
}

.reading-cell {
  position: relative;
  min-width: 0;
}

.is-edit .reading-cell {
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  outline: 1px dashed var(--color-border-control);
  outline-offset: 2px;
}

.reading-val {
  font-size: 2.25rem;
  font-weight: 500;
  line-height: 1.1;
  color: var(--color-ink);
}

.reading-val small {
  font-size: var(--text-base);
  font-weight: 400;
  color: var(--color-ink-muted);
  margin-left: 2px;
}

.reading-val[data-tone='good'] {
  color: var(--color-ok);
}

.reading-val[data-tone='warn'] {
  color: var(--color-warn);
}

.reading-val[data-tone='danger'] {
  color: var(--color-danger);
}

.reading-lbl {
  margin-top: 4px;
  font-size: 1rem;
  color: var(--color-ink-subtle);
}

.next-schedule {
  margin-top: 24px;
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--text-base);
  color: var(--color-ink-muted);
}

.next-icon {
  color: var(--color-warm);
  flex-shrink: 0;
}

.next-schedule b {
  color: var(--color-ink);
  font-weight: 600;
}

.scenes-dock {
  margin-top: auto;
  padding-top: 24px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}

.scene-slot {
  position: relative;
  min-width: 0;
}

.kiosk-scene-btn {
  width: 100%;
  min-height: 76px;
  padding: 0 20px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-ink);
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: var(--text-base);
  font-weight: 500;
  line-height: 1.2;
  text-align: left;
}

.kiosk-scene-btn > span {
  text-box: trim-both cap alphabetic;
}

.kiosk-scene-btn > :deep(svg) {
  color: var(--color-accent-text);
  flex-shrink: 0;
}

.is-edit .kiosk-scene-btn {
  min-height: 62px;
}

.is-edit .add-dashed.scene-add {
  min-height: 62px;
}

.is-edit .devices-grid {
  grid-auto-rows: minmax(128px, 1fr);
}

.is-edit .kiosk-tile,
.is-edit .add-dashed.tile-add {
  min-height: 128px;
  padding: 20px 22px;
}

.is-edit .tile-icon {
  width: 52px;
  height: 52px;
  border-radius: var(--radius-md);
}

.is-edit .ambient-date {
  margin-top: 14px;
}

.is-edit .readings-grid {
  margin-top: 16px;
  gap: 18px 34px;
}

.is-edit .scenes-dock {
  padding-top: 14px;
  gap: 12px;
}

.kiosk-scene-btn.is-edit-card {
  position: relative;
  outline: 1px dashed var(--color-border-control);
  outline-offset: 3px;
}

.kiosk-scene-btn.scene-all-off {
  grid-column: 1 / -1;
  justify-content: center;
  background: transparent;
  border-color: var(--color-border-control);
  color: var(--color-ink-muted);
  font-weight: 400;
}

.kiosk-scene-btn.scene-all-off :deep(svg) {
  color: var(--color-ink-muted);
}

.kiosk-scene-btn.kiosk-assistant-btn {
  grid-column: 1 / -1;
  justify-content: center;
  min-height: 68px;
  border-color: var(--color-accent);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-weight: 600;
}

.kiosk-scene-btn.kiosk-assistant-btn > :deep(svg) {
  color: var(--color-accent-ink);
}

.kiosk-scene-btn.kiosk-assistant-btn[data-live] {
  border-color: var(--color-ok);
  background: var(--color-ok);
  color: var(--color-accent-ink);
}

.kiosk-pending-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 10px;
  border-radius: var(--radius-pill);
  background: var(--color-surface);
  color: var(--color-accent-text);
  font-size: var(--text-xs);
  font-weight: 700;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.kiosk-scene-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.kiosk-devices {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.devices-grid {
  flex: 1 1 auto;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-auto-rows: minmax(154px, 1fr);
  gap: 18px;
}

.tile-slot {
  position: relative;
  min-width: 0;
  display: flex;
}

.tile-slot.is-wide {
  grid-column: 1 / -1;
}

.tile-slot.is-drag-source {
  opacity: 0.55;
}

.tile-slot.is-drag-over {
  outline: 2px dashed var(--color-accent);
  outline-offset: 4px;
  border-radius: var(--radius-xl);
}

.kiosk-tile {
  position: relative;
  flex: 1 1 auto;
  width: 100%;
  min-height: 154px;
  padding: 26px 26px 24px;
  border-radius: var(--radius-xl);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  display: flex;
  flex-direction: column;
  text-align: left;
  transition:
    background-color var(--duration-base) var(--ease-out),
    border-color var(--duration-base) var(--ease-out),
    box-shadow var(--duration-base) var(--ease-out);
}

.kiosk-tile[data-on='true'] {
  background:
    radial-gradient(120% 90% at 20% 0%, var(--tile-glow, var(--color-accent-soft)), transparent 62%),
    var(--color-surface-active);
  border-color: color-mix(in oklab, var(--tile-tint, var(--color-accent)) 45%, var(--color-border));
  box-shadow: var(--shadow-tile-active);
}

.kiosk-tile[data-disabled='true'] {
  opacity: 0.65;
  border-style: dashed;
}

.kiosk-tile[data-error='true'] {
  border-color: var(--color-danger);
}

.kiosk-tile.is-edit-tile {
  cursor: grab;
  touch-action: none;
  outline: 1px dashed var(--color-border-control);
  outline-offset: 4px;
}

.tile-top-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.tile-icon {
  width: 64px;
  height: 64px;
  border-radius: var(--radius-md);
  display: grid;
  place-items: center;
  background: var(--color-surface);
  color: var(--color-ink-subtle);
  flex-shrink: 0;
}

.kiosk-tile[data-on='true'] .tile-icon {
  background: color-mix(in oklab, var(--tile-tint, var(--color-accent)) 22%, transparent);
  color: color-mix(in oklab, var(--tile-tint, var(--color-accent)) 82%, var(--color-ink));
}

.tile-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 1rem;
  line-height: 1.2;
  padding: 6px 14px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  color: var(--color-ink-muted);
  white-space: nowrap;
  text-box: trim-both cap alphabetic;
}

.kiosk-tile[data-on='true'] .tile-pill {
  border-color: transparent;
  background: var(--tile-tint, var(--color-accent));
  color: var(--tile-pill-ink, var(--color-accent-ink));
  font-weight: 600;
}

.tile-name {
  margin-top: auto;
  padding-top: 14px;
  font-size: var(--text-xl);
  font-weight: 500;
  line-height: 1.2;
  overflow-wrap: anywhere;
}

.tile-state {
  margin-top: 8px;
  font-size: var(--text-base);
  color: var(--color-ink-subtle);
}

.kiosk-tile[data-on='true'] .tile-state {
  color: var(--color-ink-muted);
}

.tile-bar {
  margin-top: 14px;
  height: 8px;
  border-radius: var(--radius-pill);
  background: color-mix(in oklab, var(--color-ink) 10%, transparent);
  overflow: hidden;
  display: block;
}

.tile-bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: color-mix(in oklab, var(--tile-tint, var(--color-accent)) 84%, var(--color-ink));
}

.kiosk-hint {
  margin-top: 14px;
  display: flex;
  align-items: center;
  gap: 24px;
  font-size: 1rem;
  color: var(--color-ink-subtle);
}

.x-remove-btn {
  position: absolute;
  top: -12px;
  right: -12px;
  z-index: 4;
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 3px solid var(--color-bg);
  background: var(--color-danger);
  color: var(--color-accent-ink);
}

.x-remove-btn :deep(svg) {
  color: var(--color-accent-ink);
}

.x-remove-btn.reading-x {
  top: -16px;
  right: -16px;
}

.add-dashed {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 52px;
  border-radius: var(--radius-xl);
  border: 2px dashed var(--color-border-control);
  background: transparent;
  color: var(--color-accent-text);
  font-size: 1.1875rem;
  font-weight: 500;
  line-height: 1.2;
}

.add-dashed > span {
  text-box: trim-both cap alphabetic;
}

.add-dashed.reading-add {
  border-radius: var(--radius-md);
  font-size: 1rem;
  padding: 0 18px;
  align-self: center;
}

.add-dashed.scene-add {
  border-radius: var(--radius-lg);
  min-height: 76px;
}

.add-dashed.tile-add {
  min-height: 154px;
}

.kiosk-edit-dock {
  position: fixed;
  left: 50%;
  bottom: 22px;
  transform: translateX(-50%);
  z-index: 45;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: calc(100vw - 32px);
}

.kiosk-error-box {
  width: min(680px, 100%);
  padding: 12px 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-danger);
  background: var(--color-surface-elevated);
  color: var(--color-danger);
  font-size: var(--text-xs);
  font-weight: 600;
  list-style: disc inside;
  box-shadow: var(--shadow-sheet);
}

.kiosk-editbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 10px 10px 22px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-ink-muted);
  box-shadow: var(--shadow-sheet);
}

.editbar-title {
  font-size: var(--text-sm);
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
  margin-right: 4px;
  white-space: nowrap;
}

.bar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 20px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: transparent;
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
  white-space: nowrap;
}

.bar-done {
  border: none;
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-weight: 600;
}

.bar-danger {
  border: none;
  background: var(--color-danger);
  color: var(--color-accent-ink);
  font-weight: 600;
}

.confirm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 64;
  background: var(--color-overlay);
}

.confirm-dialog {
  position: fixed;
  z-index: 65;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(460px, calc(100vw - 24px));
  padding: 24px;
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
  margin-top: 8px;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  line-height: 1.5;
}

.confirm-actions {
  margin-top: 20px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

@media (prefers-reduced-motion: reduce) {
  .kiosk-tile {
    transition: none;
  }
}
.room-status {
  color: var(--color-ink-muted); margin-top: 18px;
  font-size: 17px; line-height: 1.5; text-align: center;
}
.scene-caption { display: grid; gap: 4px; overflow-wrap: anywhere; }
.scene-caption small { color: var(--color-ink-muted); font-size: 14px; font-weight: 400; }
.dock-title { grid-column: 1 / -1; font-size: 19px; }
.wall-art { display: none; }
.tile-adjust {
  position: absolute; top: 30px; right: 22px; width: 50px; height: 50px;
  display: grid; place-items: center; border-radius: 50%;
  border: 1px solid var(--color-border); color: var(--color-ink);
  background: var(--color-surface);
}
.tile-adjust:hover { border-color: var(--color-accent); }
.kiosk-tile:not(.is-edit-tile) .tile-top-row { padding-right: 58px; }
@media (min-width: 900px) {
  .kiosk-v2:not(.is-edit) .room-window {
    position: relative; isolation: isolate; overflow: hidden;
    padding: 20px 24px 0; color: #f6f9fb;
    background: linear-gradient(130deg, #203448, #334e60);
    border-radius: 26px;
  }
  .kiosk-v2:not(.is-edit) .kiosk-offline-banner {
    min-height: clamp(88px, 18vh, 190px);
    margin: 4px auto 0;
    padding: 8px 0;
    background: transparent;
    border-radius: 0;
    border-bottom: 0;
    border-top: 1px solid #ffffff33;
    gap: 10px;
  }
  .kiosk-offline-banner :deep(button) { padding: 0 10px; }
  .wall-art { display: block; margin: 4px auto 0; height: clamp(88px, 18vh, 190px); width: 100%; }
  .kiosk-mic + .wall-art { height: clamp(56px, 18vh - 76px, 124px); }
  .kiosk-mic + .kiosk-offline-banner { min-height: clamp(56px, 18vh - 76px, 124px); }
  .room-window .room-title-row, .room-window .room-name-text, .room-window .ambient-clock { color: inherit; }
  .room-window .room-name-text { font-size: 24px; font-weight: 600; }
  .room-window .ambient-clock { font-size: clamp(54px, 5.3vw, 84px); }
  .room-window .ambient-date { margin-top: 12px; font-size: 18px; }
  .kiosk-v2:not(.is-edit) .ambient-date { color: #cddce6; }
  .room-window .kiosk-edit-btn { color: inherit; border-color: #ffffff55; padding: 0 16px; }
  .kiosk-v2:not(.is-edit) .readings-grid { gap: 14px; margin-top: 20px; justify-content: space-evenly; }
  .kiosk-v2:not(.is-edit) .reading-val { font-size: clamp(26px, 2.4vw, 38px); overflow-wrap: anywhere; }
  .kiosk-v2:not(.is-edit) .kiosk-scene-btn { min-height: 64px; padding: 8px 14px; }
  .scenes-dock { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-height: 760px) {
  .wall-art { height: 88px; }
  .kiosk-v2:not(.is-edit) .kiosk-offline-banner { min-height: 88px; }
  .room-window .ambient-date { margin-top: 0; }
  .kiosk-v2:not(.is-edit) .kiosk-tile { padding: 18px; }
  .tile-adjust { top: 25px; right: 16px; }
}
html[data-circadian="night"] .kiosk-v2:not(.is-edit) .room-window {
  background: linear-gradient(130deg, #172330, #1b2b35); color: #e3dace;
}
html[data-circadian="night"] .wall-art { filter: brightness(.65) saturate(.65); }
html[data-circadian="night"] .kiosk-tile[data-on='true'] {
  background: linear-gradient(135deg, color-mix(in srgb, var(--tile-tint) 9%, var(--color-surface)), var(--color-surface));
}

@media (max-width: 520px) {
  .devices-grid, .is-edit .devices-grid { grid-template-columns: minmax(0,1fr); gap: 12px; }
  .readings-grid, .is-edit .readings-grid { grid-template-columns: repeat(auto-fit,minmax(104px,1fr)); gap: 12px; }
  .reading-val { font-size: 26px; overflow-wrap: anywhere; }
  .kiosk-tile { min-width: 0; padding: 18px; }
  .tile-adjust { top: 24px; right: 18px; }
}

</style>
