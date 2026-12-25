<script setup lang="ts">
import { useRoomView } from '@/composables/useRoomView';
import { useRoomOff } from '@/composables/useRoomOff';
import ViewSwitch from '@/components/ViewSwitch.vue';
import { useGridDrag } from '@/composables/useGridDrag';
import { computed, nextTick, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import {
  mdiClockOutline,
  mdiClose,
  mdiPlus,
  mdiPower,
} from '@mdi/js';
import ConfirmationDialog from "../ConfirmationDialog.vue";
import { ApiHttpError } from '@/api/http';
import type { Device, KioskLayoutPayload, KioskReading, KioskScreensaverConfig } from '@/api/types';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import AmbientLight from '@/components/tiles/AmbientLight.vue';
import WakeIndicator from '@/components/assistant/WakeIndicator.vue';
import AssistantButton from '@/components/assistant/AssistantButton.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import RecoveryNotice from '@/components/RecoveryNotice.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useKioskStore } from '@/stores/kiosk';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import { useUiStore } from '@/stores/ui';
import { readingKind, readValue } from '@/utils/insights';
import { isGroupedChild, isUnavailableEntity, readingName } from '@/utils/deviceGroups';
import { resolveSceneIcon } from '@/utils/deviceMeta';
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
  MAX_KIOSK_READINGS,
  MAX_KIOSK_SCENES,
  MAX_KIOSK_TILES,
  parseKiosk422Errors,
  defaultVehicleTiles,
  selectNextKioskSchedule,
} from '@/utils/kiosk';

import { garagePair } from '@/utils/garage';
import { cancelMorph, morph } from '@/utils/morph';
const GarageStage = defineAsyncComponent(() => import('../details/GarageStage.vue'));
const KioskPickerDialog = defineAsyncComponent(() => import('./KioskPickerDialog.vue'));
const KioskScreensaverSheet = defineAsyncComponent(() => import('./KioskScreensaverSheet.vue'));

const props = defineProps<{
  roomId: string;
}>();

const route = useRoute();
const router = useRouter();
const ui = useUiStore();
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

const { dragState, setTileSlotRef, onEditTilePointerDown, cleanupTileDrag, tileDragStyle, flipTiles } = useGridDrag(
  () => editMode.value && draft.value.tiles.length > 1,
  (from, to) => {
    draft.value = draftReorderTiles(draft.value, from, to);
    editAnnouncement.value = `已调整设备顺序至第 ${to + 1} 位`;
  },
  () => { editAnnouncement.value = '已取消拖动排序'; },
);

const activeRoom = computed(() => roomsStore.roomById(props.roomId));
const roomDevices = computed(() => Object.values(devicesStore.byAlias).filter(d => d.room === props.roomId));
const storedLayout = computed(() => kioskStore.layoutForRoom(props.roomId));
const controllableTypes = new Set(['switch', 'light', 'fan', 'cover', 'climate', 'media_player', 'ev_charger']);
const roomControls = computed(() => roomDevices.value.filter(d => controllableTypes.has(d.type)));

const fallbackLayout = computed<KioskLayoutPayload>(() => {
  const all = Object.values(devicesStore.byAlias);
  const tiles = roomControls.value.slice(0, MAX_KIOSK_TILES).map(d => d.alias);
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
  const layout = storedLayout.value ?? fallbackLayout.value;
  return { ...layout, tiles: defaultVehicleTiles(layout.tiles, roomDevices.value, !!storedLayout.value?.customized) };
});

watch(
  () => props.roomId,
  async (roomId) => {
    if (!roomId) return;
    editMode.value = false;
    kioskStore.setEditMode(false);
    saveErrors.value = [];
    if (!kioskStore.layoutForRoom(roomId)) {
      try { await kioskStore.fetchLayout(roomId); } catch { return; }
    }
    await nextTick();
    if (props.roomId === roomId && route.query.edit === '1') {
      enterEditMode();
      void router.replace({ query: { ...route.query, edit: undefined } });
    }
  },
  { immediate: true },
);

const timeText = computed(() =>
  now.value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }),
);

const readingEntries = computed(() =>
  activePayload.value.readings.map((r, index) => {
    const formatted = formatKioskReading(r, devicesStore.byAlias[r.device], activeRoom.value?.name);
    return { index, raw: r, formatted };
  }),
);

const visibleReadings = computed(() => readingEntries.value
  .filter(({ raw, formatted }) => !devicesStore.isDeviceOffline(raw.device)
    && !['--', '—', 'NaN'].includes(formatted.valueText)
    && !isUnavailableEntity({ state: formatted.valueText }))
  .map(({ raw, formatted }) => {
    const device = devicesStore.byAlias[raw.device];
    let valueText = formatted.valueText;
    let label = formatted.shortLabel ?? formatted.label;
    if (device.type === 'sensor' && 'value' in device && !raw.attr) {
      const kind = formatted.pm25Level ? 'pm25' : readingKind(device) ?? device.device_class;
      if (kind === 'status') valueText = readValue(device, kind, false);
      if (kind === 'temperature' || kind === 'humidity') label = '';
      else if ('filter_threshold' in device || device.filter_level != null || device.alias.endsWith('.purifier_filter')) label = '滤芯';
      else label = readingName(formatted.label, kind, '', devicesStore.byAlias[device.parent ?? '']?.name);
    }
    const value = valueText + formatted.unitText.replace('°C', '°');
    const text = label ? label + ' ' + value : value;
    const reading = formatted.pm25Level ? text + ' μg/m³，' + formatted.pm25Level
      : label && label !== formatted.label ? text + '，' + formatted.label : formatted.label + ' ' + valueText + formatted.unitText;
    return { key: formatted.key, alias: raw.device, label, value, reading };
  }));

const nextSchedule = computed(() =>
  selectNextKioskSchedule(schedulesStore.schedules, activePayload.value),
);

const sceneEntries = computed(() =>
  activePayload.value.scenes.map(id => {
    const scene = scenesStore.sceneById(id);
    return { id, scene };
  }),
);

const tileEntries = computed(() =>
  activePayload.value.tiles
    .map((alias, index) => {
      const dev = devicesStore.byAlias[alias];
      return { alias, index, device: dev };
    })
    .filter((entry): entry is { alias: string; index: number; device: Device } => Boolean(entry.device)),
);

const garage = computed(() => editMode.value ? undefined : garagePair(tileEntries.value.map(e => e.device)));
const stage = ref<InstanceType<typeof GarageStage>>();
const visibleTiles = computed(() => tileEntries.value.filter(({ device }) =>
  device !== garage.value?.vehicle && device !== garage.value?.charger));

const { source, spatial, select, fallback, RoomStage } = useRoomView(() => props.roomId, () => editMode.value || garage.value ? [] : roomDevices.value);
const panel = ref<HTMLElement>();
function show(value: boolean) {
  if (value === spatial.value || !panel.value || ui.screensaverActive || editMode.value) select(value);
  else void morph(panel.value, value, () => select(value));
}
function onFallback(persist: boolean) {
  cancelMorph();
  fallback(persist);
}
watch([() => props.roomId, editMode, () => ui.screensaverActive, () => !!garage.value], cancelMorph);
const selected = ref(false);
const { batchBusy, hasActiveRoomDevices, turnOffAllRoomDevices } = useRoomOff(() => props.roomId, () => tileEntries.value.map(e => e.device));
const others = computed(() => {
  const devices = visibleTiles.value.map(e => e.device);
  // The default card grid stops at 12. Keep unplaced controls accessible in the 3D sheet.
  if (!storedLayout.value?.customized && activePayload.value.tiles.length === MAX_KIOSK_TILES) {
    const listed = new Set(activePayload.value.tiles);
    for (const d of roomControls.value) {
      if (!listed.has(d.alias) && !isGroupedChild(d, devicesStore.byAlias)) devices.push(d);
    }
  }
  return devices.filter(d => !source.value?.layout.devices.some(p => p.alias === d.alias));
});

function openDeviceDetail(alias: string): void {
  void router.push({ name: 'device', params: { alias }, query: route.query });
}

let clockHeld = false;
let clockHold: ReturnType<typeof setTimeout>;
function clearLongPress() { clearTimeout(clockHold); }
function pressClock(event: PointerEvent) {
  if (event.button !== 0) return;
  clockHeld = false;
  clockHold = setTimeout(() => {
    clockHeld = true;
    enterEditMode();
  }, 600);
}

function enterEditMode(): void {
  clearLongPress();
  const nextDraft = cloneKioskDraft({ room: props.roomId, customized: false, ...activePayload.value });
  nextDraft.tiles = nextDraft.tiles.filter((alias) => alias in devicesStore.byAlias);
  draft.value = nextDraft;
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
  flipTiles(() => { draft.value = draftReorderTiles(draft.value, idx, targetIdx!); });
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
  } catch (err) {
    if (err instanceof ApiHttpError && err.status === 422 && err.detail !== undefined) {
      const items = parseKiosk422Errors(err.detail);
      saveErrors.value = items.length ? items : [err.message];
    } else {
      saveErrors.value = [err instanceof Error ? err.message : '保存墙屏布局失败'];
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
  cancelMorph();
  kioskStore.setEditMode(false);
});
</script>

<template>
  <section
    ref="panel"
    class="kiosk-v2"
    :class="{ 'is-edit': editMode, 'is-garage': garage }"
    :aria-label="`${activeRoom?.name ?? roomId} 墙屏`"
  >
    <h1 class="sr-only">{{ activeRoom?.name ?? roomId }}墙屏</h1>
    <AmbientLight v-if="!garage" :devices="spatial ? [] : roomDevices" />
    <div class="sr-only" role="status">{{ editAnnouncement }}</div>
    <GarageStage v-if="garage" ref="stage" v-bind="garage" wall :others="!!(visibleTiles.length || visibleReadings.length)">
      <section v-if="stage?.spatial" class="tile-grid">
        <DeviceTile v-for="entry in visibleTiles" :key="entry.alias" :device="entry.device" @open="openDeviceDetail" />
      </section>
      <button v-for="{ key, alias, reading } in stage?.spatial ? visibleReadings : []" :key="key" class="list-row" @click="openDeviceDetail(alias)">{{ reading }}</button>
    </GarageStage>
    <RoomStage v-if="spatial && source" wall :others="!!others.length" :source="source" :devices="roomDevices" @fallback="onFallback"
      @open="openDeviceDetail" @selected="selected = $event">
      <section class="tile-grid"><DeviceTile v-for="d in others" :key="d.alias" :device="d" @open="openDeviceDetail" /></section>
    </RoomStage>
    <div v-show="!editMode" class="garage-tools">
      <header>
        <div>
          <button class="ambient-clock" :aria-label="timeText + '，长按编辑面板布局'"
            @touchend="clockHeld && $event.preventDefault()" @pointerdown="pressClock" @pointerup="clearLongPress" @pointerleave="clearLongPress"
            @pointercancel="clearLongPress" @blur="clearLongPress" @contextmenu.prevent
            @click="!$event.detail && enterEditMode()">{{ timeText }}</button>
          <div v-if="!stage?.spatial" class="readings-grid">
            <button v-for="{ key, alias, label, value, reading } in visibleReadings" :key="key" class="reading-cell"
              :aria-label="reading + '，打开详情'"
              @click="openDeviceDetail(alias)">
              <span>{{ label ? label + ' ' : '' }}<span>{{ value }}</span></span>
            </button>
          </div>
        </div>
        <RecoveryNotice v-if="connection.status !== 'connected'" class="kiosk-offline-banner" />
        <div class="actions">
          <p v-if="nextSchedule" :class="garage ? 'sr-only' : 'next-schedule'">
            <MdiIcon :path="mdiClockOutline" :size="24" />
            <span>{{ nextSchedule.hhmm }} {{ nextSchedule.schedule.name }}</span>
          </p>
          <AssistantButton v-if="!ui.screensaverActive && !editMode" :room-id="roomId" />
          <ViewSwitch v-if="source" wall :spatial="spatial" @select="show" />
        </div>
      </header>
      <div v-if="garage" id="garage-switch" />
      <div v-if="(!spatial || !selected) && (sceneEntries.length || hasActiveRoomDevices || batchBusy)" class="scenes-dock glass">
        <button v-for="entry in garage ? sceneEntries.slice(0, 3) : sceneEntries" :key="entry.id" class="kiosk-scene-btn"
          :disabled="!entry.scene || connection.controlsBlocked || scenesStore.isRunning(entry.id)"
          @click="scenesStore.executeScene(entry.id, roomId)">
          <MdiIcon :path="resolveSceneIcon(entry.scene?.icon)" :size="26" />
          <span>{{ entry.scene?.name ?? '场景已移除' }}</span>
        </button>
        <button v-if="hasActiveRoomDevices || batchBusy" class="scene-all-off"
          :disabled="batchBusy || connection.controlsBlocked" @click="turnOffAllRoomDevices">
          <MdiIcon :path="mdiPower" :size="26" /><span>{{ batchBusy ? '正在核对' : '本房间全关' }}</span>
        </button>
      </div>
    </div>
    <header v-if="editMode" class="edit-header">
      <WakeIndicator v-if="!ui.screensaverActive" />
      <div class="edit-row">
        <button v-for="entry in readingEntries" :key="entry.formatted.key" class="glass"
          :aria-label="'移除读数 ' + entry.formatted.label" @click="handleRemoveReading(entry.index)">
          <span>{{ entry.formatted.label }}</span><MdiIcon :path="mdiClose" />
        </button>
        <button v-if="activePayload.readings.length < MAX_KIOSK_READINGS" class="reading-add" @click="openPicker('reading')">
          <MdiIcon :path="mdiPlus" />添加读数
        </button>
      </div>
      <div class="edit-row">
        <button v-for="entry in sceneEntries" :key="entry.id" class="glass"
          :aria-label="'移除场景 ' + (entry.scene?.name ?? entry.id)" @click="handleRemoveScene(entry.id)">
          <span>{{ entry.scene?.name ?? entry.id }}</span><MdiIcon :path="mdiClose" />
        </button>
        <button v-if="activePayload.scenes.length < MAX_KIOSK_SCENES" class="scene-add" @click="openPicker('scene')">
          <MdiIcon :path="mdiPlus" />添加场景
        </button>
      </div>
    </header>
    <section v-if="!stage?.spatial && !spatial" class="devices-grid" aria-label="设备控制区" :class="{ dense: tileEntries.length + Number(editMode) > 8 }">
      <div v-for="entry in visibleTiles" :key="entry.alias" :ref="el => setTileSlotRef(entry.index, el)"
        class="tile-slot" :data-tile-idx="entry.index" :style="tileDragStyle(entry.index)" :class="{
          'is-drag-source': dragState?.active && dragState.fromIndex === entry.index,
          'is-drag-over': dragState?.active && dragState.overIndex === entry.index,
        }">
        <DeviceTile v-if="!editMode" class="kiosk-tile" :device="entry.device" @open="openDeviceDetail" />
        <template v-else>
          <DeviceTile inert :device="entry.device" />
          <button class="is-edit-tile" :aria-label="entry.device.name + '，按方向键可调整排序'"
            @pointerdown="onEditTilePointerDown(entry.index, $event)" @keydown="onEditTileKeydown(entry.index, $event)" />
          <button class="x-remove-btn" :aria-label="'移除设备 ' + entry.device.name" @click="handleRemoveTile(entry.alias)">
            <MdiIcon :path="mdiClose" :size="24" />
          </button>
        </template>
      </div>
      <button v-if="editMode && activePayload.tiles.length < MAX_KIOSK_TILES" class="tile-add glass" @click="openPicker('tile')">
        <MdiIcon :path="mdiPlus" :size="24" />添加设备
      </button>
    </section>
    <div v-if="editMode" class="kiosk-edit-dock">
      <ul v-if="saveErrors.length" class="kiosk-error-box" role="alert">
        <li v-for="(errMsg, idx) in saveErrors" :key="idx">{{ errMsg }}</li>
      </ul>

      <div class="kiosk-editbar glass" role="toolbar" aria-label="编辑墙屏布局">
        <button type="button" class="bar-btn" @click="screensaverOpen = true">
          屏保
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
      v-if="pickerKind" @closed="pickerKind = null"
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
      v-model:open="screensaverOpen"
      :screensaver="draft.screensaver"
      @update:screensaver="handleScreensaverUpdate"
    />

    <ConfirmationDialog v-if="confirmResetOpen" title="恢复默认布局？" description="这个房间所有墙屏的布局和屏保都会还原。" confirm-label="确认恢复" :disabled="resetting" @answer="$event ? confirmResetDefault() : confirmResetOpen = false"/>
  </section>
</template>

<style scoped>
.kiosk-v2:has(.room-stage) header { pointer-events: none; }
.kiosk-v2:has(.room-stage) header :is(button,.actions) { pointer-events: auto; }
.kiosk-v2:has(.room-stage) .scenes-dock { position: relative; }
@media (prefers-reduced-motion: no-preference) {
  .kiosk-v2 > .devices-grid {
    animation: view-enter 240ms var(--ease-out) backwards;
  }
}
@keyframes view-enter {
  from { opacity: 0; }
}

.kiosk-v2.is-garage {
  position: relative; display: flex; flex-direction: column; gap: 16px; padding: 46px 46px 148px; overflow-y: auto;
}
.is-garage header, .is-garage header > div:first-child { display: contents; }
.is-garage .garage { flex: none; }

.is-garage .ambient-clock { font-size: 28px; letter-spacing: 0; color: var(--color-ink-muted); order: 2; }
.is-garage .actions { order: 3; margin: 0; }
.is-garage .devices-grid { --wall-height: 136px; }
.is-garage .readings-grid { order: 4; flex-basis: 100%; justify-content: flex-end; min-width: 0; overflow-x: auto; }
.tile-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.is-garage .actions:empty, .is-garage .readings-grid:empty { display: none; }
.is-garage .scenes-dock { display: contents; }
.is-garage .scenes-dock button {
  background: var(--color-surface); box-shadow: var(--glass-shadow); border-radius: 26px; padding: 0 20px;
  flex: none; height: 52px; min-width: 84px; font-size: 20px;
}

.kiosk-v2:not(.is-garage) .garage-tools { display: contents; }
.kiosk-v2:not(.is-garage) .scenes-dock { grid-row: 3; grid-column: 1; }
.garage-tools { position: absolute; inset: 46px 46px auto 32%; flex-wrap: wrap; justify-content: flex-end; display: flex; align-items: center; gap: 12px; min-width: 0; }

.kiosk-v2 {
  height: 100dvh; padding: 36px 44px; display: grid; grid-template-rows: 148px 1fr 92px;
  grid-template-columns: minmax(0,1fr); isolation: isolate; background: var(--color-bg);
}
header, .actions, .next-schedule, .readings-grid, .scenes-dock, .kiosk-editbar, .edit-row, button {
  display: flex; align-items: center; gap: 12px;
}
header { justify-content: space-between; align-items: flex-start; position: relative; }
button {
  border: 0; padding: 0; justify-content: center; min-width: var(--touch-min);
  border-radius: var(--radius-md); background: transparent;
}
button.glass { background: var(--color-surface); }
button:disabled { color: var(--color-ink-muted); }
.ambient-clock {
  font: 300 var(--text-kiosk-clock)/1.08 var(--font-digits); letter-spacing: -.045em;
  touch-action: none; -webkit-touch-callout: none; user-select: none;
}
.readings-grid { gap: 20px; color: var(--color-ink-muted); }
.reading-cell { font-family: var(--font-digits); }
:root:not([data-circadian="night"]) .reading-cell span span { color: var(--color-ink); }
.actions { margin-top: 8px; }
.next-schedule { color: var(--color-ink-muted); min-height: 52px; max-width: 300px; }
.kiosk-offline-banner { position: absolute; top: 8px; left: 50%; transform: translateX(-50%); }
.devices-grid {
  display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); align-content: center; gap: 16px;
}
.kiosk-v2:not(.is-edit, .is-garage) .devices-grid:not(.dense) { align-content: end; padding-bottom: calc(24px - var(--dock-gap, 0px)); }
.dense { --wall-height: 136px; }
.tile-slot { position: relative; }
.scenes-dock, .kiosk-editbar {
  height: 92px; border-radius: var(--radius-xl); padding: 12px;
  border: 1px solid transparent;
  background:
    var(--liquid-sheen) padding-box,
    linear-gradient(var(--glass-float), var(--glass-float)) padding-box,
    var(--liquid-rim) border-box;
  box-shadow: var(--liquid-shadow);
  -webkit-backdrop-filter: blur(28px) saturate(1.9) brightness(var(--liquid-bright));
  backdrop-filter: blur(28px) saturate(1.9) brightness(var(--liquid-bright));
}
@media (prefers-reduced-transparency: reduce) {
  .scenes-dock, .kiosk-editbar {
    background: var(--color-surface-elevated);
    border-color: var(--color-border-control);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
.scenes-dock button, .kiosk-editbar button {
  flex: 1 1 0; height: 100%; font-weight: 500; border-radius: var(--radius-md);
  transition: background-color var(--duration-fast) var(--ease-out), scale var(--duration-spring) var(--ease-spring-snappy);
}
@media (hover: hover) and (pointer: fine) {
  .scenes-dock button:enabled:hover, .kiosk-editbar button:enabled:hover {
    background: var(--color-bg-subtle);
  }
}
button span, .next-schedule span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.edit-header { display: grid; grid-template-columns: minmax(0,1fr); align-content: center; }
.edit-header :deep(.wake-indicator) { position: absolute; top: 0; right: 0; }
.edit-header:has(.wake-indicator) { padding-right: 60px; }
.is-edit :deep(.tile-value), .is-edit :deep(.tile-readout) { visibility: hidden; }
.edit-row button { padding-inline: 16px; }
.reading-add, .scene-add, .scene-all-off { white-space: nowrap; }
.scenes-dock .scene-all-off { min-width: max-content; }
.is-edit-tile { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; cursor: grab; }
.x-remove-btn {
  position: absolute; right: -6px; top: -6px; background: var(--color-surface-elevated);
  box-shadow: var(--glass-shadow); border-radius: 50%;
}
.is-edit .tile-slot:not(.is-drag-source) { transition: transform 240ms var(--ease-spring); }
.is-drag-source { opacity: .96; border-radius: var(--radius-md); box-shadow: var(--shadow-sheet); }
@media (prefers-reduced-motion: reduce) {
  .is-edit .tile-slot:not(.is-drag-source) { transition: none; }
  .is-drag-over { outline: 2px solid var(--color-ink); border-radius: var(--radius-md); }
}
.tile-add { height: var(--wall-height,168px); }
.kiosk-edit-dock { position: relative; }
.kiosk-error-box {
  position: absolute; bottom: 100%; max-height: 180px; overflow: auto; width: 100%;
  padding: 12px; background: var(--color-surface-elevated); color: var(--color-danger);
}
.bar-btn { padding-inline: 20px; }
.bar-done { background: var(--color-accent); color: var(--color-accent-ink); }

@media (min-width: 960px) and (max-height: 783px) {
  .kiosk-v2:not(.is-garage) {
    padding-block: 20px; grid-template-rows: 72px minmax(0, 1fr) 76px; --dock-gap: 12px; row-gap: var(--dock-gap);
  }
  .kiosk-v2:not(.is-garage) header > div:first-child { display: flex; align-items: baseline; gap: 24px; }
  .kiosk-v2:not(.is-garage) .ambient-clock { font-size: 48px; }
  .kiosk-v2:not(.is-garage) .actions { margin-top: 0; }
  .devices-grid { row-gap: 12px; }
  .dense { --wall-height: min(136px, (100dvh - 236px) / 3); --wall-icon: 48px; }
  .scenes-dock, .kiosk-editbar { height: 76px; }
  .kiosk-v2.is-edit { grid-template-rows: auto minmax(0, 1fr) 76px; }
  .is-edit .devices-grid { align-content: start; overflow-y: auto; padding: 6px; margin-inline: -6px; }
  .edit-row { overflow-x: auto; padding: 24px; margin: -24px; pointer-events: none; }
  .edit-row button { pointer-events: auto; }
  .edit-row .glass { max-width: 260px; }
  .reading-add, .scene-add { flex-shrink: 0; }
}
@media (max-width: 959px) {
  .kiosk-v2 { height: auto; min-height: 100dvh; padding: 16px; --dock-gap: 16px; gap: var(--dock-gap); grid-template-rows: auto 1fr auto; }
  .devices-grid { grid-template-columns: repeat(auto-fit,minmax(min(100%, 224px),1fr)); }
  .scenes-dock, .kiosk-editbar, .edit-row, header, .readings-grid { flex-wrap: wrap; height: auto; }
  .scenes-dock button { flex-basis: 120px; }
  .kiosk-offline-banner { position: static; transform: none; }
}
</style>
