<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Device, DisplayAs } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { DISPLAY_AS_OPTIONS, formatDisplayAs } from '@/utils/deviceMeta';

const props = defineProps<{
  device: Device;
}>();

const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();
const ui = useUiStore();

const savingRoom = ref(false);
const savingDisplay = ref(false);

const hasCurrentRoomOption = computed(() =>
  roomsStore.rooms.some((room) => room.id === props.device.room),
);

const defaultRoomName = computed(() => {
  const id = props.device.default_room ?? props.device.room;
  if (!id) return '未分配';
  return roomsStore.roomById(id)?.name ?? id;
});

const defaultDisplayLabel = computed(() =>
  formatDisplayAs(props.device.default_display_as ?? props.device.type),
);

const displaySelectValue = computed(() =>
  props.device.display_overridden === false ? '' : (props.device.display_as ?? ''),
);

async function onRoomChange(event: Event): Promise<void> {
  const select = event.target as HTMLSelectElement;
  const nextRoom = select.value;
  if (!nextRoom || nextRoom === props.device.room || savingRoom.value) return;

  savingRoom.value = true;
  try {
    await devicesStore.moveDeviceRoom(props.device.alias, nextRoom);
    const roomLabel = roomsStore.roomById(nextRoom)?.name ?? nextRoom;
    ui.pushToast(`已移至「${roomLabel}」`, 'success');
  } catch (err) {
    select.value = props.device.room ?? '';
    ui.pushToast(err instanceof Error ? err.message : '移动设备房间失败', 'error');
  } finally {
    savingRoom.value = false;
  }
}

async function restoreDefaultRoom(): Promise<void> {
  if (savingRoom.value) return;
  savingRoom.value = true;
  try {
    await devicesStore.moveDeviceRoom(props.device.alias, null);
    ui.pushToast('已恢复默认房间', 'success');
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '恢复默认房间失败', 'error');
  } finally {
    savingRoom.value = false;
  }
}

async function onDisplayChange(event: Event): Promise<void> {
  const select = event.target as HTMLSelectElement;
  const raw = select.value;
  if (raw === displaySelectValue.value || savingDisplay.value) return;

  const nextVal = raw === '' ? null : (raw as DisplayAs);
  savingDisplay.value = true;
  try {
    await devicesStore.setDeviceDisplay(props.device.alias, nextVal);
    ui.pushToast(
      nextVal ? `已设为显示为「${formatDisplayAs(nextVal)}」` : '已恢复默认显示类型',
      'success',
    );
  } catch (err) {
    select.value = displaySelectValue.value;
    ui.pushToast(err instanceof Error ? err.message : '修改显示类型失败', 'error');
  } finally {
    savingDisplay.value = false;
  }
}

async function restoreDefaultDisplay(): Promise<void> {
  if (savingDisplay.value) return;
  savingDisplay.value = true;
  try {
    await devicesStore.setDeviceDisplay(props.device.alias, null);
    ui.pushToast('已恢复默认显示类型', 'success');
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '恢复默认显示类型失败', 'error');
  } finally {
    savingDisplay.value = false;
  }
}
</script>

<template>
  <div class="meta-bar" role="region" aria-label="设备归属与显示设置">
    <div class="meta-control" data-meta="room">
      <label for="device-room-select" class="meta-label">房间</label>
      <select
        id="device-room-select"
        name="room"
        class="meta-select"
        :value="device.room ?? ''"
        :disabled="savingRoom"
        @change="onRoomChange"
      >
        <option v-if="!hasCurrentRoomOption" :value="device.room ?? ''">
          {{ device.room || '未分配' }}
        </option>
        <option v-for="room in roomsStore.rooms" :key="room.id" :value="room.id">
          {{ room.name }}
        </option>
      </select>
      <button
        v-if="device.room_overridden"
        type="button"
        class="meta-reset-btn"
        :disabled="savingRoom"
        @click="restoreDefaultRoom"
      >
        恢复默认（{{ defaultRoomName }}）
      </button>
    </div>

    <div class="meta-control" data-meta="display">
      <label for="device-display-select" class="meta-label">显示为</label>
      <select
        id="device-display-select"
        name="display_as"
        class="meta-select"
        :value="displaySelectValue"
        :disabled="savingDisplay"
        @change="onDisplayChange"
      >
        <option value="">默认（{{ defaultDisplayLabel }}）</option>
        <option v-for="opt in DISPLAY_AS_OPTIONS" :key="opt.id" :value="opt.id">
          {{ opt.label }}
        </option>
      </select>
      <button
        v-if="device.display_overridden"
        type="button"
        class="meta-reset-btn"
        :disabled="savingDisplay"
        :title="`恢复默认（${defaultDisplayLabel}）`"
        @click="restoreDefaultDisplay"
      >
        恢复默认
      </button>
    </div>
  </div>
</template>

<style scoped>
.meta-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3) var(--space-4);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
}

.meta-control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.meta-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--color-ink-muted);
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
  white-space: nowrap;
}

.meta-select {
  max-width: 100%;
  min-width: 0;
  min-height: var(--touch-min);
  padding: 10px 36px 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background-color: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
  cursor: pointer;
}

.meta-reset-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 500;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
  white-space: nowrap;
}

.meta-select:disabled,
.meta-reset-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
