<script setup lang="ts">
import { computed } from 'vue';
import { mdiPlus } from '@mdi/js';
import Sheet from '../Sheet.vue';
import type { Device, KioskReading } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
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
  closed: [];
  addTile: [alias: string];
  addReading: [reading: KioskReading];
  addScene: [sceneId: string];
}>();

const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();
const scenesStore = useScenesStore();

const titleText = computed(() => {
  if (props.kind === 'tile') return '添加设备';
  if (props.kind === 'reading') return '添加读数';
  return '添加场景';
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
  <Sheet v-model:open="open" :title="titleText" @closed="emit('closed')">
    <template v-if="kind === 'tile'">
      <p v-if="!availableTileGroups.length">没有更多可添加的设备</p>
      <section v-for="group in availableTileGroups" :key="group.roomId">
        <h3 class="list-sub">{{ group.roomName }}</h3>
        <div>
          <button
            v-for="dev in group.devices"
            :key="dev.alias"
            type="button"
            class="list-row"
            @click="pickTile(dev.alias)"
          >
            <MdiIcon :path="resolveDeviceIcon(dev)" :size="22" />
            <span class="list-name">
              {{ dev.name }}
              <small class="sr-only">{{ dev.alias }}</small>
            </span>
            <MdiIcon :path="mdiPlus" :size="20" class="list-end" />
          </button>
        </div>
      </section>
    </template>

    <template v-else-if="kind === 'reading'">
      <p v-if="!availableReadingGroups.length">
        没有更多可添加的数值或状态读数
      </p>
      <section v-for="group in availableReadingGroups" :key="group.roomId">
        <h3 class="list-sub">{{ group.roomName }}</h3>
        <div>
          <button
            v-for="item in group.items"
            :key="item.key"
            type="button"
            class="list-row"
            @click="pickReading(item)"
          >
            <span class="list-name">
              {{ item.deviceName }} · {{ item.fieldLabel }}
              <small class="list-sub">{{ item.previewText }}</small>
            </span>
            <MdiIcon :path="mdiPlus" :size="20" class="list-end" />
          </button>
        </div>
      </section>
    </template>

    <template v-else>
      <p v-if="!availableScenes.length">所有场景均已添加到本终端</p>
      <div v-else>
        <button
          v-for="sc in availableScenes"
          :key="sc.id"
          type="button"
          class="list-row"
          @click="pickScene(sc.id)"
        >
          <MdiIcon :path="resolveSceneIcon(sc.icon)" :size="22" />
          <span class="list-name">
            {{ sc.name }}
            <small class="sr-only">{{ sc.actions.length }} 项设备动作</small>
          </span>
          <MdiIcon :path="mdiPlus" :size="20" class="list-end" />
        </button>
      </div>
    </template>
  </Sheet>
</template>

<style scoped>
section { padding-top: 12px; }
section + section { padding-top: 16px; }
</style>
