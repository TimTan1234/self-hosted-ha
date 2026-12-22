<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { mdiArrowDown, mdiArrowUp, mdiClose, mdiDragVertical } from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import type { Device } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { filterVisibleGridDevices } from '@/utils/deviceGroups';
import { resolveDeviceIcon } from '@/utils/deviceMeta';

const open = defineModel<boolean>('open', { default: false });

const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();
const ui = useUiStore();

const draftOrder = ref<string[]>([]);
const initialOrder = ref<string[]>([]);
const dragIndex = ref<number | null>(null);
const dragOverIndex = ref<number | null>(null);
const saving = ref(false);
const errorText = ref('');

const candidateDevices = computed(() =>
  filterVisibleGridDevices(Object.values(devicesStore.byAlias), devicesStore.byAlias),
);

const candidateByAlias = computed(() => {
  const map: Record<string, Device> = {};
  for (const d of candidateDevices.value) {
    map[d.alias] = d;
  }
  return map;
});

const draftSelectedSet = computed(() => new Set(draftOrder.value));

const orderedSelectedDevices = computed(() =>
  draftOrder.value
    .map((alias) => candidateByAlias.value[alias])
    .filter((d): d is Device => Boolean(d)),
);

const groupedDevices = computed(() => {
  const byRoom = new Map<string, Device[]>();
  for (const dev of candidateDevices.value) {
    const key = dev.room || '__unassigned__';
    const list = byRoom.get(key) ?? [];
    list.push(dev);
    byRoom.set(key, list);
  }

  const out: Array<{ roomId: string; roomName: string; devices: Device[] }> = [];
  for (const room of roomsStore.rooms) {
    const list = byRoom.get(room.id);
    if (list?.length) {
      out.push({ roomId: room.id, roomName: room.name, devices: list });
      byRoom.delete(room.id);
    }
  }
  for (const [roomId, list] of byRoom.entries()) {
    if (!list.length) continue;
    out.push({
      roomId,
      roomName: roomId === '__unassigned__' ? '未分配' : roomId,
      devices: list,
    });
  }
  return out;
});

watch(
  open,
  (isOpen) => {
    if (!isOpen) return;
    errorText.value = '';
    dragIndex.value = null;
    dragOverIndex.value = null;
    const sorted = [...candidateDevices.value]
      .filter((d) => d.favorite)
      .sort((a, b) => {
        const ao = typeof a.favorite_order === 'number' ? a.favorite_order : Number.MAX_SAFE_INTEGER;
        const bo = typeof b.favorite_order === 'number' ? b.favorite_order : Number.MAX_SAFE_INTEGER;
        return ao - bo;
      })
      .map((d) => d.alias);
    draftOrder.value = sorted;
    initialOrder.value = [...sorted];
  },
  { immediate: true },
);

function toggleAlias(alias: string): void {
  if (draftSelectedSet.value.has(alias)) {
    draftOrder.value = draftOrder.value.filter((a) => a !== alias);
  } else {
    draftOrder.value = [...draftOrder.value, alias];
  }
}

function moveItem(index: number, delta: -1 | 1): void {
  const target = index + delta;
  if (target < 0 || target >= draftOrder.value.length) return;
  const copy = [...draftOrder.value];
  const [moved] = copy.splice(index, 1);
  copy.splice(target, 0, moved!);
  draftOrder.value = copy;
}

function onDragStart(index: number, event: DragEvent): void {
  dragIndex.value = index;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(index));
  }
}

function onDragOver(index: number): void {
  if (dragIndex.value === null || dragIndex.value === index) return;
  dragOverIndex.value = index;
}

function onDrop(targetIndex: number): void {
  const from = dragIndex.value;
  dragIndex.value = null;
  dragOverIndex.value = null;
  if (from === null || from === targetIndex) return;
  const copy = [...draftOrder.value];
  const [moved] = copy.splice(from, 1);
  if (!moved) return;
  copy.splice(targetIndex, 0, moved);
  draftOrder.value = copy;
}

function onDragEnd(): void {
  dragIndex.value = null;
  dragOverIndex.value = null;
}

const hasOrderOrSelectionChanged = computed(() => {
  if (draftOrder.value.length !== initialOrder.value.length) return true;
  return draftOrder.value.some((alias, idx) => alias !== initialOrder.value[idx]);
});

async function handleSave(): Promise<void> {
  if (saving.value) return;
  if (!hasOrderOrSelectionChanged.value) {
    open.value = false;
    return;
  }

  saving.value = true;
  errorText.value = '';
  try {
    const nextSet = draftSelectedSet.value;
    const removed = initialOrder.value.filter((alias) => !nextSet.has(alias));
    if (removed.length > 0) {
      await Promise.all(removed.map((alias) => devicesStore.setDeviceFavorite(alias, false)));
    }
    await devicesStore.reorderFavoriteDevices(draftOrder.value);
    open.value = false;
    ui.pushToast('已更新常用设备与排序', 'success');
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '保存常用设备失败';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog v-model:open="open" presentation="auto">
    <DialogBackdrop class="fav-backdrop" />
    <DialogContent class="fav-dialog" aria-labelledby="fav-editor-title">
      <header class="fav-head">
        <div>
          <DialogTitle id="fav-editor-title" class="fav-title">编辑常用设备</DialogTitle>
          <DialogDescription class="fav-desc tabular-nums">
            已选 {{ draftOrder.length }} 台，所有终端同步
          </DialogDescription>
        </div>
        <DialogClose class="fav-close" aria-label="关闭">
          <MdiIcon :path="mdiClose" :size="20" />
        </DialogClose>
      </header>

      <div class="fav-body">
        <section v-if="orderedSelectedDevices.length" class="fav-order-section" aria-label="常用设备排序">
          <h3 class="fav-room-title">已选设备</h3>
          <ul class="order-list">
            <li
              v-for="(dev, idx) in orderedSelectedDevices"
              :key="dev.alias"
              class="order-row"
              :data-dragging="dragIndex === idx || undefined"
              :data-drag-over="dragOverIndex === idx || undefined"
              :draggable="!saving"
              @dragstart="onDragStart(idx, $event)"
              @dragover.prevent="onDragOver(idx)"
              @drop.prevent="onDrop(idx)"
              @dragend="onDragEnd"
            >
              <span class="drag-handle" aria-hidden="true">
                <MdiIcon :path="mdiDragVertical" :size="18" />
              </span>
              <span class="fav-icon is-active" aria-hidden="true">
                <MdiIcon
                  :path="resolveDeviceIcon(dev, ui.getLightFixtureOverride(dev.alias))"
                  :size="17"
                />
              </span>
              <span class="fav-name">{{ dev.name }}</span>
              <div class="order-tools">
                <button
                  type="button"
                  class="order-btn"
                  :disabled="saving || idx === 0"
                  :aria-label="`上移 ${dev.name}`"
                  @click="moveItem(idx, -1)"
                >
                  <MdiIcon :path="mdiArrowUp" :size="16" />
                </button>
                <button
                  type="button"
                  class="order-btn"
                  :disabled="saving || idx === orderedSelectedDevices.length - 1"
                  :aria-label="`下移 ${dev.name}`"
                  @click="moveItem(idx, 1)"
                >
                  <MdiIcon :path="mdiArrowDown" :size="16" />
                </button>
                <button
                  type="button"
                  class="order-btn is-remove"
                  :disabled="saving"
                  :aria-label="`移出常用 ${dev.name}`"
                  @click="toggleAlias(dev.alias)"
                >
                  <MdiIcon :path="mdiClose" :size="16" />
                </button>
              </div>
            </li>
          </ul>
        </section>

        <p v-if="!groupedDevices.length" class="fav-empty">暂无可选择的设备</p>

        <section
          v-for="group in groupedDevices"
          :key="group.roomId"
          class="fav-room-group"
        >
          <h3 class="fav-room-title">{{ group.roomName }}</h3>
          <ul class="fav-list">
            <li v-for="dev in group.devices" :key="dev.alias" class="fav-item">
              <label class="fav-row" :data-checked="draftSelectedSet.has(dev.alias) || undefined">
                <input
                  type="checkbox"
                  class="fav-checkbox"
                  :checked="draftSelectedSet.has(dev.alias)"
                  :disabled="saving"
                  @change="toggleAlias(dev.alias)"
                />
                <span class="fav-icon" aria-hidden="true">
                  <MdiIcon
                    :path="resolveDeviceIcon(dev, ui.getLightFixtureOverride(dev.alias))"
                    :size="18"
                  />
                </span>
                <span class="fav-name">{{ dev.name }}</span>
              </label>
            </li>
          </ul>
        </section>
      </div>

      <p v-if="errorText" class="fav-error" role="alert">{{ errorText }}</p>

      <footer class="fav-actions">
        <button type="button" class="ghost-btn" :disabled="saving" @click="open = false">
          取消
        </button>
        <button type="button" class="primary-btn" :disabled="saving" @click="handleSave">
          <span>{{ saving ? '保存中…' : '保存' }}</span>
        </button>
      </footer>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.fav-backdrop {
  position: fixed;
  inset: 0;
  z-index: 54;
  background: var(--color-overlay);
}

.fav-dialog {
  position: fixed;
  z-index: 55;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(540px, calc(100vw - 24px));
  max-height: min(84dvh, 720px);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-ink);
  box-shadow: var(--shadow-sheet);
}

@media (max-width: 639px) {
  .fav-dialog {
    left: 0;
    right: 0;
    top: auto;
    bottom: 0;
    transform: none;
    width: 100%;
    max-height: 88dvh;
    padding-bottom: calc(var(--space-4) + env(safe-area-inset-bottom, 0px));
    border-radius: var(--radius-lg) var(--radius-lg) 0 0;
  }
}

.fav-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--color-border);
}

.fav-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.fav-desc {
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.fav-close {
  display: inline-grid;
  place-items: center;
  width: var(--touch-min);
  height: var(--touch-min);
  border: none;
  border-radius: 50%;
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  flex-shrink: 0;
}

.fav-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding-right: 2px;
}

.fav-order-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--color-border);
}

.order-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.order-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: var(--touch-min);
  padding: 6px 8px 6px 6px;
  border-radius: var(--radius-sm);
  border: 1px solid color-mix(in srgb, var(--color-accent) 36%, var(--color-border));
  background: color-mix(in srgb, var(--color-accent) 7%, var(--color-surface));
  cursor: grab;
  transition:
    opacity var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out);
}

.order-row[data-dragging] {
  opacity: 0.45;
  cursor: grabbing;
}

.order-row[data-drag-over] {
  border-color: var(--color-accent);
  box-shadow: 0 0 0 2px var(--color-accent-soft);
}

.drag-handle {
  display: inline-grid;
  place-items: center;
  width: 24px;
  color: var(--color-ink-subtle);
  flex-shrink: 0;
}

.order-tools {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.order-btn {
  display: inline-grid;
  place-items: center;
  width: var(--touch-min);
  height: var(--touch-min);
  padding: 0;
  border-radius: 8px;
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  color: var(--color-ink-muted);
}

.order-btn:hover:not(:disabled) {
  background: var(--color-surface-active);
  color: var(--color-ink);
}

.order-btn.is-remove:hover:not(:disabled) {
  color: var(--color-danger);
  border-color: var(--color-danger);
}

.order-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.fav-empty {
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

.fav-room-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.fav-room-title {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--color-ink-subtle);
}

.fav-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.fav-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: var(--touch-min);
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out);
}

.fav-row[data-checked] {
  border-color: color-mix(in srgb, var(--color-accent) 45%, var(--color-border));
  background: color-mix(in srgb, var(--color-accent) 8%, var(--color-surface));
}

.fav-checkbox {
  width: 18px;
  height: 18px;
  accent-color: var(--color-accent);
  flex-shrink: 0;
  cursor: pointer;
}

.fav-icon {
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  flex-shrink: 0;
}

.fav-icon.is-active,
.fav-row[data-checked] .fav-icon {
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
}

.fav-name {
  flex: 1;
  font-size: var(--text-sm);
  font-weight: 500;
  overflow-wrap: anywhere;
  min-width: 0;
}

.fav-error {
  font-size: var(--text-xs);
  color: var(--color-danger);
  font-weight: 600;
}

.fav-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  padding-top: var(--space-2);
  border-top: 1px solid var(--color-border);
}

.ghost-btn,
.primary-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
}

.ghost-btn {
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
}

.primary-btn {
  border: none;
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.primary-btn:hover:not(:disabled) {
  background: var(--color-accent-hover);
}

.ghost-btn:disabled,
.primary-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
