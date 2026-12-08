<script setup lang="ts">
import { computed } from 'vue';
import { mdiClose, mdiPlus } from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import type { Device, KioskReading } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useUiStore } from '@/stores/ui';
import { resolveDeviceIcon, resolveSceneIcon } from '@/utils/deviceMeta';
import { availableReadingOptions, type AvailableReadingOption } from '@/utils/kiosk';

const props = defineProps<{
  kind: 'tile' | 'reading' | 'scene';
  roomId: string;
  selectedTiles: string[];
  selectedReadings: KioskReading[];
  selectedScenes: string[];
}>();

const open = defineModel<boolean>('open', { default: false });

const emit = defineEmits<{
  addTile: [alias: string];
  addReading: [reading: KioskReading];
  addScene: [sceneId: string];
}>();

const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();
const scenesStore = useScenesStore();
const ui = useUiStore();

const titleText = computed(() => {
  if (props.kind === 'tile') return '添加设备方块';
  if (props.kind === 'reading') return '添加环境读数';
  return '添加快捷场景';
});

const descText = computed(() => {
  if (props.kind === 'tile') return '可跨房间选择需要显示在本终端上的设备';
  if (props.kind === 'reading') return '仅列出可用于环境展示的数值或二元传感器字段';
  return '选择需要显示在本终端左下角的快捷场景';
});

const roomOrderMap = computed(() => {
  const map = new Map<string, number>();
  roomsStore.rooms.forEach((r, idx) => map.set(r.id, r.id === props.roomId ? -1 : idx));
  return map;
});

function roomNameOf(roomId: string): string {
  return roomsStore.roomById(roomId)?.name ?? roomId;
}

const availableTileGroups = computed(() => {
  const chosen = new Set(props.selectedTiles);
  const candidates = Object.values(devicesStore.byAlias).filter(
    (d) => d.type !== 'event' && !chosen.has(d.alias),
  );
  const byRoom = new Map<string, Device[]>();
  for (const d of candidates) {
    const list = byRoom.get(d.room) ?? [];
    list.push(d);
    byRoom.set(d.room, list);
  }
  return [...byRoom.entries()]
    .sort((a, b) => (roomOrderMap.value.get(a[0]) ?? 999) - (roomOrderMap.value.get(b[0]) ?? 999))
    .map(([roomId, devices]) => ({
      roomId,
      roomName: roomNameOf(roomId),
      isCurrent: roomId === props.roomId,
      devices,
    }));
});

const availableReadingGroups = computed(() => {
  const options = availableReadingOptions(
    Object.values(devicesStore.byAlias),
    props.selectedReadings,
  );
  const byRoom = new Map<string, AvailableReadingOption[]>();
  for (const opt of options) {
    const list = byRoom.get(opt.room) ?? [];
    list.push(opt);
    byRoom.set(opt.room, list);
  }
  return [...byRoom.entries()]
    .sort((a, b) => (roomOrderMap.value.get(a[0]) ?? 999) - (roomOrderMap.value.get(b[0]) ?? 999))
    .map(([roomId, items]) => ({
      roomId,
      roomName: roomNameOf(roomId),
      isCurrent: roomId === props.roomId,
      items,
    }));
});

const availableScenes = computed(() => {
  const chosen = new Set(props.selectedScenes);
  return scenesStore.scenes.filter((sc) => !chosen.has(sc.id));
});

function pickTile(alias: string): void {
  emit('addTile', alias);
  open.value = false;
}

function pickReading(opt: AvailableReadingOption): void {
  emit('addReading', { device: opt.device, attr: opt.attr });
  open.value = false;
}

function pickScene(sceneId: string): void {
  emit('addScene', sceneId);
  open.value = false;
}
</script>

<template>
  <Dialog v-model:open="open" presentation="auto">
    <DialogBackdrop class="picker-backdrop" />
    <DialogContent class="picker-dialog" aria-labelledby="kiosk-picker-title">
      <header class="picker-head">
        <div>
          <DialogTitle id="kiosk-picker-title" class="picker-title">{{ titleText }}</DialogTitle>
          <DialogDescription class="picker-desc">{{ descText }}</DialogDescription>
        </div>
        <DialogClose class="picker-close" aria-label="关闭选择">
          <MdiIcon :path="mdiClose" :size="22" />
        </DialogClose>
      </header>

      <div class="picker-body">
        <template v-if="kind === 'tile'">
          <p v-if="!availableTileGroups.length" class="picker-empty">没有更多可添加的设备</p>
          <section
            v-for="group in availableTileGroups"
            :key="group.roomId"
            class="picker-group"
          >
            <h3 class="group-heading">
              {{ group.roomName }}<span v-if="group.isCurrent" class="current-tag">当前房间</span>
            </h3>
            <div class="option-grid">
              <button
                v-for="dev in group.devices"
                :key="dev.alias"
                type="button"
                class="pick-item"
                @click="pickTile(dev.alias)"
              >
                <span class="pick-icon">
                  <MdiIcon :path="resolveDeviceIcon(dev, ui.getLightFixtureOverride(dev.alias))" :size="22" />
                </span>
                <span class="pick-copy">
                  <strong>{{ dev.name }}</strong>
                  <small>{{ dev.alias }}</small>
                </span>
                <MdiIcon :path="mdiPlus" :size="20" class="pick-plus" />
              </button>
            </div>
          </section>
        </template>

        <template v-else-if="kind === 'reading'">
          <p v-if="!availableReadingGroups.length" class="picker-empty">
            没有更多可添加的数值或状态读数
          </p>
          <section
            v-for="group in availableReadingGroups"
            :key="group.roomId"
            class="picker-group"
          >
            <h3 class="group-heading">
              {{ group.roomName }}<span v-if="group.isCurrent" class="current-tag">当前房间</span>
            </h3>
            <div class="option-grid">
              <button
                v-for="item in group.items"
                :key="item.key"
                type="button"
                class="pick-item"
                @click="pickReading(item)"
              >
                <span class="pick-copy">
                  <strong>{{ item.deviceName }} · {{ item.fieldLabel }}</strong>
                  <small class="tabular-nums">当前：{{ item.previewText }}</small>
                </span>
                <MdiIcon :path="mdiPlus" :size="20" class="pick-plus" />
              </button>
            </div>
          </section>
        </template>

        <template v-else>
          <p v-if="!availableScenes.length" class="picker-empty">所有场景均已添加到本终端</p>
          <div v-else class="option-grid">
            <button
              v-for="sc in availableScenes"
              :key="sc.id"
              type="button"
              class="pick-item"
              @click="pickScene(sc.id)"
            >
              <span class="pick-icon">
                <MdiIcon :path="resolveSceneIcon(sc.icon)" :size="22" />
              </span>
              <span class="pick-copy">
                <strong>{{ sc.name }}</strong>
                <small>{{ sc.actions.length }} 项设备动作</small>
              </span>
              <MdiIcon :path="mdiPlus" :size="20" class="pick-plus" />
            </button>
          </div>
        </template>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.picker-backdrop {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: var(--color-overlay);
}

.picker-dialog {
  position: fixed;
  z-index: 61;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(680px, calc(100vw - 32px));
  max-height: 82dvh;
  display: flex;
  flex-direction: column;
  padding: 24px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-ink);
  box-shadow: var(--shadow-sheet);
}

.picker-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}

.picker-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.picker-desc {
  margin-top: 4px;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

.picker-close {
  display: grid;
  place-items: center;
  min-width: 52px;
  min-height: 52px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  flex-shrink: 0;
}

.picker-body {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-right: 4px;
}

.picker-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.group-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--color-ink-muted);
}

.current-tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 8px;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  font-size: var(--text-xs);
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.option-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 10px;
}

.pick-item {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 60px;
  padding: 10px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-ink);
  text-align: left;
}

.pick-item:hover {
  border-color: var(--color-accent);
  background: var(--color-surface-active);
}

.pick-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  color: var(--color-accent-text);
  flex-shrink: 0;
}

.pick-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.pick-copy strong {
  font-size: var(--text-sm);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.pick-copy small {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.pick-plus {
  color: var(--color-accent-text);
  flex-shrink: 0;
}

.picker-empty {
  padding: 24px 0;
  text-align: center;
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}
</style>
