<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { mdiMagnify, mdiArrowDown, mdiArrowUp, mdiMinusCircleOutline, mdiPlusCircleOutline } from '@mdi/js';
import { Radio, RadioGroup } from '@ui-sdk/vue/radio';
import Sheet from '../Sheet.vue';
import type { Device } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useConnectionStore } from '@/stores/connection';
import { useRoomsStore } from '@/stores/rooms';
import { filterVisibleGridDevices } from '@/utils/deviceGroups';

defineEmits<{ closed: [] }>();

const open = defineModel<boolean>('open', { default: false });
const props = defineProps<{
  trigger?: HTMLElement;
  localOrder: string[] | null;
  sharedOrder: string[];
  saveLocalOrder: (order: string[] | null) => void;
}>();

const devicesStore = useDevicesStore();
const connection = useConnectionStore();
const roomsStore = useRoomsStore();

const scope = ref('shared');
const initialLocal = ref<string[] | null>(null);
const initialShared = ref<string[]>([]);
const localDraft = ref<string[]>([]);
const sharedDraft = ref<string[]>([]);
const personal = computed(() => scope.value === 'local');
const restoring = computed(() => !personal.value && initialLocal.value !== null);
const dragIndex = ref<number | null>(null);
const dragOverIndex = ref<number | null>(null);
const saving = ref(false);
const errorText = ref('');
const search = ref('');
const query = computed(() => search.value.trim().toLocaleLowerCase());

const candidateDevices = computed(() =>
  filterVisibleGridDevices(Object.values(devicesStore.byAlias), devicesStore.byAlias),
);

const candidateByAlias = computed(() => {
  const map: Record<string, Device> = Object.create(null);
  for (const d of candidateDevices.value) {
    map[d.alias] = d;
  }
  return map;
});

const draftOrder = computed({
  get() {
    const order = personal.value ? localDraft.value : restoring.value ? props.sharedOrder : sharedDraft.value;
    return order.filter(alias => candidateByAlias.value[alias]);
  },
  set(order: string[]) {
    if (personal.value) localDraft.value = order;
    else sharedDraft.value = order;
  },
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
    if (draftSelectedSet.value.has(dev.alias)) continue;
    const key = dev.room || '__unassigned__';
    if (query.value && ![dev.name, roomsStore.roomById(key)?.name ?? '未分配']
      .some(label => label.toLocaleLowerCase().includes(query.value))) continue;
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
    scope.value = props.localOrder === null ? 'shared' : 'local';
    initialLocal.value = props.localOrder;
    initialShared.value = [...props.sharedOrder];
    sharedDraft.value = [...props.sharedOrder];
    localDraft.value = [...(props.localOrder ?? props.sharedOrder)];
  },
  { immediate: true },
);

watch(scope, () => {
  errorText.value = '';
  search.value = '';
  onDragEnd();
});

const searchInput = ref<HTMLInputElement>();
async function toggleAlias(alias: string, event: Event) {
  const button = event.currentTarget as HTMLButtonElement;
  const body = button.closest('.sheet-body')!;
  const selector = draftSelectedSet.value.has(alias) ? '.remove' : '.add';
  const buttons = () => Array.from(body.querySelectorAll<HTMLButtonElement>(selector));
  const index = buttons().indexOf(button);
  if (draftSelectedSet.value.has(alias)) {
    draftOrder.value = draftOrder.value.filter((a) => a !== alias);
  } else {
    draftOrder.value = [...draftOrder.value, alias];
  }
  await nextTick();
  const remaining = buttons();
  (remaining[index] ?? remaining[index - 1] ?? searchInput.value)?.focus();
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

function sameOrder(a: string[] | null, b: string[] | null) {
  return a === b || (a && b && a.length === b.length && a.every((item, i) => item === b[i]));
}

async function handleSave(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  errorText.value = '';
  try {
    if (!sameOrder(initialLocal.value, props.localOrder)) {
      throw new Error('本机常用设备已在其他页面更改，请关闭后重新编辑。');
    }
    if (personal.value || restoring.value) {
      props.saveLocalOrder(personal.value ? draftOrder.value : null);
      open.value = false;
      return;
    }
    if (sameOrder(initialShared.value, draftOrder.value)) {
      open.value = false;
      return;
    }
    if (connection.awaitingSnapshot || connection.usingCachedSnapshot) {
      throw new Error('等待中控重新连接后再保存家庭共享。');
    }
    if (!sameOrder(initialShared.value, props.sharedOrder)) {
      throw new Error('家庭常用设备已变化，请关闭后重新编辑。');
    }
    await devicesStore.saveSharedFavorites(draftOrder.value, initialShared.value);
    open.value = false;
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '保存常用设备失败';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Sheet v-model:open="open" :trigger="trigger" title="常用设备" @closed="$emit('closed')">
    <RadioGroup v-model:value="scope" class="segments" aria-label="常用设备范围" :disabled="saving">
      <Radio value="shared">家庭共享</Radio>
      <Radio value="local">仅本机</Radio>
    </RadioGroup>
    <p v-if="personal || restoring" class="list-sub">{{ restoring ? '本机列表会清除' : '只保存在这台设备' }}</p>
    <section v-if="!query && orderedSelectedDevices.length" aria-label="常用设备排序">
      <div v-for="(dev, idx) in orderedSelectedDevices" :key="dev.alias" class="fav"
        :draggable="!restoring && !saving" data-drawer-no-drag :class="{ restoring, over: dragOverIndex === idx }"
        @dragstart="onDragStart(idx, $event)" @dragover.prevent="onDragOver(idx)" @drop.prevent="onDrop(idx)" @dragend="onDragEnd">
        <button v-if="!restoring" class="remove" :aria-label="'移出常用 ' + dev.name" :disabled="saving" @click="toggleAlias(dev.alias, $event)">
          <MdiIcon :path="mdiMinusCircleOutline" :size="24" />
        </button>
        <span class="txt"><span class="list-name">{{ dev.name }}</span><span class="list-sub">{{ roomsStore.roomById(dev.room)?.name || '未分配' }}</span></span>
        <template v-if="!restoring">
          <button :aria-label="'上移 ' + dev.name" :disabled="saving || !idx" @click="moveItem(idx, -1)"><MdiIcon :path="mdiArrowUp" /></button>
          <button :aria-label="'下移 ' + dev.name" :disabled="saving || idx === draftOrder.length - 1" @click="moveItem(idx, 1)"><MdiIcon :path="mdiArrowDown" /></button>
        </template>
      </div>
    </section>
    <template v-if="!restoring">
      <label class="device-search">
        <MdiIcon :path="mdiMagnify" :size="22" />
        <input ref="searchInput" v-model="search" class="field" type="search" aria-label="搜索设备或房间" placeholder="搜索设备或房间" />
      </label>
      <p v-if="query && !groupedDevices.length" role="status">没有匹配的设备</p>
      <section v-for="group in groupedDevices" :key="group.roomId">
        <h3 class="list-sub">{{ group.roomName }}</h3>
        <button v-for="dev in group.devices" :key="dev.alias" class="add list-row" :disabled="saving"
          :aria-label="'添加 ' + dev.name" @click="toggleAlias(dev.alias, $event)">
          <MdiIcon :path="mdiPlusCircleOutline" /><span class="list-name">{{ dev.name }}</span>
        </button>
      </section>
    </template>
    <template #footer>
      <p v-if="errorText" class="list-error" role="alert">{{ errorText }}</p>
      <button :disabled="saving" @click="handleSave">{{ restoring ? '恢复家庭共享' : '保存' }}</button>
    </template>
  </Sheet>
</template>

<style scoped>
.fav { position: relative; display: flex; align-items: center; min-height: 60px; margin-inline: -10px; }
.fav .txt { flex: 1; min-width: 0; padding: 6px 4px; display: grid; gap: 2px; overflow-wrap: anywhere; }
.fav button { width: 44px; align-self: stretch; border: 0; padding: 0; background: none; color: var(--ink-muted-float); display: grid; place-items: center; flex: none; }
.fav button[disabled] { opacity: .3; }
.fav + .fav::before { content: ''; position: absolute; left: 48px; right: 10px; top: 0; height: 1px; background: var(--color-border); }
.fav.restoring { margin-inline: 0; }
.fav.restoring .txt { padding-inline: 0; }
.fav.restoring::before { left: 0; right: 0; }
.fav.over { background: var(--glass-chip); }
h3 { font-weight: 500; }
[data-kiosk=true] .fav button { width: 52px; }
</style>
