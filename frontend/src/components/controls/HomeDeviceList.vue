<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue';
import { mdiMagnify } from '@mdi/js';
import MdiIcon from '../MdiIcon.vue';
import Sheet from '../Sheet.vue';
import DeviceTile from '../tiles/DeviceTile.vue';
import { useRoomsStore } from '@/stores/rooms';
import { formatDisplayAs } from '@/utils/deviceMeta';
import type { HomeDeviceRow } from '@/utils/homeDevices';

const props = defineProps<{ rows: HomeDeviceRow[] }>();
const emit = defineEmits<{ open: [alias: string]; closed: [] }>();
const open = ref(true);
const rooms = useRoomsStore();
const all = ref(false);
const query = ref('');
const running = new Set<string>();
watchEffect(() => {
  for (const row of props.rows) {
    if (row.state === 'on') running.add(row.device.alias);
  }
}, { flush: 'sync' });
const roomName = (room: string) => rooms.roomById(room)?.name || '未分配';
const groups = computed(() => {
  const search = query.value.trim().toLocaleLowerCase();
  const rows = props.rows.filter(({ device: d, visual, children }) => !search ||
    [d.name, roomName(d.room), formatDisplayAs(visual), ...children.map(c => c.name)]
      .some(text => text.toLocaleLowerCase().includes(search)));
  const byRoom = new Map<string, HomeDeviceRow[]>();
  const unknown: HomeDeviceRow[] = [];
  for (const row of rows) {
    if (!all.value && !running.has(row.device.alias)) {
      if (row.state === 'unknown') unknown.push(row);
      continue;
    }
    const room = row.device.room;
    if (!byRoom.has(room)) byRoom.set(room, []);
    byRoom.get(room)!.push(row);
  }
  const order = (room: string) => rooms.rooms.findIndex(r => r.id === room) + 1 || Infinity;
  const result = [...byRoom].sort(([a], [b]) => order(a) - order(b))
    .map(([room, items]) => ({ room, name: roomName(room), items }));
  if (unknown.length) result.push({ room: '__unknown', name: '状态未知', items: unknown });
  return result;
});
</script>

<template>
  <Sheet v-model:open="open" :title="all ? '全部设备' : '正在运行'" @closed="emit('closed')">
    <template #action>
      <button class="filter" @click="all = !all; query = ''">{{ all ? '正在运行' : '全部设备' }}</button>
    </template>
    <template v-if="all">
      <label class="device-search">
        <MdiIcon :path="mdiMagnify" :size="22" />
        <input v-model="query" class="field" type="search" aria-label="搜索设备或房间" placeholder="搜索设备或房间" />
      </label>
      <p v-if="groups.length" class="sr-only" role="status">{{ groups.reduce((sum, group) => sum + group.items.length, 0) }} 台设备</p>
      <p v-else role="status">没有匹配的设备</p>
    </template>
    <section v-for="group in groups" :key="group.room" :aria-label="group.name">
      <h3 class="list-sub">{{ group.name }}</h3>
      <div class="tile-grid" data-drawer-no-drag>
        <DeviceTile v-for="row in group.items" :key="row.device.alias" context="room" :device="row.device" @open="emit('open', $event)" />
      </div>
    </section>
  </Sheet>
</template>

<style scoped>
.filter { height: 44px; padding: 0 18px; border: 0; border-radius: 22px; background: var(--glass-chip); color: var(--color-ink); font-size: 17px; font-weight: 500; }
h3 { font-weight: 500; }
.tile-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); margin: 8px 0 0; }
</style>
