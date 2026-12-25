<script setup lang="ts">
import SelectRow from './SelectRow.vue';
import { mdiHomeOutline, mdiShapeOutline, mdiRestore } from '@mdi/js';
import MdiIcon from '@/components/MdiIcon.vue';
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
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '恢复默认显示类型失败', 'error');
  } finally {
    savingDisplay.value = false;
  }
}
</script>

<template>
  <div class="list-group" role="region" aria-label="设备归属与显示设置">
    <div class="meta-control list-group" data-meta="room">
      <SelectRow :icon="mdiHomeOutline" label="房间"
        id="device-room-select"
        name="room"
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
      </SelectRow>
      <button
        v-if="device.room_overridden"
        type="button"
        class="list-row meta-reset-btn"
        :disabled="savingRoom"
        @click="restoreDefaultRoom"
      >
        <MdiIcon :path="mdiRestore" />恢复默认<span class="sr-only">（{{ defaultRoomName }}）</span>
      </button>
    </div>

    <div class="meta-control list-group" data-meta="display">
      <SelectRow :icon="mdiShapeOutline" label="显示为"
        id="device-display-select"
        name="display_as"
        :value="displaySelectValue"
        :disabled="savingDisplay"
        @change="onDisplayChange"
      >
        <option value="">{{ defaultDisplayLabel }}</option>
        <option v-for="opt in DISPLAY_AS_OPTIONS" :key="opt.id" :value="opt.id">
          {{ opt.label }}
        </option>
      </SelectRow>
      <button
        v-if="device.display_overridden"
        type="button"
        class="list-row meta-reset-btn"
        :disabled="savingDisplay"
        :title="`恢复默认（${defaultDisplayLabel}）`"
        @click="restoreDefaultDisplay"
      >
        <MdiIcon :path="mdiRestore" />恢复默认
      </button>
    </div>
  </div>
</template>
