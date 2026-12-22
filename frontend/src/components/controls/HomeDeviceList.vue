<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { Input } from '@ui-sdk/vue/input';
import { Button } from '@ui-sdk/vue/button';
import { mdiMagnify, mdiPower } from '@mdi/js';
import MdiIcon from '@/components/MdiIcon.vue';
import PlaybackButton from './PlaybackButton.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { formatDisplayAs, resolveDeviceIcon } from '@/utils/deviceMeta';
import type { MediaPlayerDevice } from '@/api/types';
import { mediaStatus } from '@/utils/media';
import { directPower, type HomeDeviceRow } from '@/utils/homeDevices';

const props = defineProps<{ rows: HomeDeviceRow[] }>();
const emit = defineEmits<{ open: [alias: string] }>();
const devices = useDevicesStore();
const rooms = useRoomsStore();
const all = ref(false);
const query = ref('');
const heading = ref<HTMLElement>();
const roomName = (room: string) => rooms.roomById(room)?.name || '未分配';
const labels = { on: '开启', off: '关闭', unknown: '待确认', read: '查看详情' };
function status(row: HomeDeviceRow) {
  if (row.device.type === 'media_player' && row.state !== 'unknown') {
    return mediaStatus(row.device as MediaPlayerDevice);
  }
  return labels[row.state];
}
const groups = computed(() => {
  const search = query.value.trim().toLocaleLowerCase();
  const rows = props.rows.filter(({ device: d, visual, children }) => !search ||
    [d.name, roomName(d.room), formatDisplayAs(visual), ...children.map(c => c.name)]
      .some(text => text.toLocaleLowerCase().includes(search)));
  const sections = all.value || search
    ? [{ name: search ? '搜索结果' : '全部设备', rows }]
    : [{ name: '正在运行', rows: rows.filter(r => r.state === 'on') },
       { name: '状态待确认', rows: rows.filter(r => r.state === 'unknown') }];
  return sections.map(section => {
    const byRoom = new Map<string, HomeDeviceRow[]>();
    for (const row of section.rows) {
      const id = row.device.room || '';
      if (!byRoom.has(id)) byRoom.set(id, []);
      byRoom.get(id)!.push(row);
    }
    const order = (room: string) => rooms.rooms.findIndex(r => r.id === room) + 1 || Infinity;
    return { ...section, rooms: [...byRoom].sort(([a], [b]) => order(a) - order(b)) };
  });
});
async function power(row: HomeDeviceRow) {
  const action = directPower(row);
  const alias = row.device.alias;
  if (!action || devices.isDeviceOffline(alias) || devices.isDevicePending(alias)) return;
  await devices.dispatchAction(alias, action);
  await nextTick();
  if (document.activeElement === document.body) heading.value?.focus();
}
</script>

<template>
  <section class="device-list" aria-label="全屋设备清单">
    <header>
      <div class="search">
        <MdiIcon :path="mdiMagnify" :size="20" />
        <Input v-model="query" type="search" aria-label="搜索设备或房间" placeholder="搜索设备或房间" />
      </div>
      <Button v-if="!query.trim()" :aria-pressed="all" class="filter" @click="all = !all">
        {{ all ? '只看运行和待确认' : '全部设备' }}
      </Button>
      <Button v-else class="filter" @click="query = ''">清除搜索</Button>
    </header>
    <div ref="heading" tabindex="-1" class="contents">
      <p class="sr-only" role="status">{{ query.trim() ? '找到 ' + groups[0]?.rows.length + ' 台设备' : '' }}</p>
      <section v-for="group in groups" :key="group.name">
        <h2>{{ group.name }} <small>{{ group.rows.length }}</small></h2>
        <p v-if="!group.rows.length">{{ query.trim() ? '没有匹配的设备，试试房间名' :
          group.name === '正在运行' ? '暂无确认正在运行的设备' : '没有待确认的设备' }}</p>
        <div v-for="[id, entries] in group.rooms" :key="id" class="room">
          <h3>{{ roomName(id) }}</h3>
          <ul>
            <li v-for="row in entries" :key="row.device.alias">
              <button type="button" class="detail" :class="{ illuminated: row.state === 'on' }"
                @click="emit('open', row.device.alias)">
                <MdiIcon :path="resolveDeviceIcon(row.device)" :size="21" />
                <span>{{ row.device.name }}
                  <small>{{ status(row) }}{{ row.device.protect_power ? ' · 断电保护' : '' }}</small>
                  <small v-if="row.children.length">{{ row.children.map(c => c.name).join('、') }}</small>
                </span>
              </button>
              <Button v-if="directPower(row)" class="power" :class="{ active: row.state === 'on' }"
                :aria-label="(row.state === 'on' ? '关闭' : '开启') + roomName(id) + '的' + row.device.name"
                @click="power(row)">
                <MdiIcon :path="mdiPower" :size="21" />
              </Button>
              <PlaybackButton v-else-if="row.device.type === 'media_player' && row.state !== 'unknown'"
                :device="row.device as MediaPlayerDevice" compact />
            </li>
          </ul>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
button, input { background: transparent; border: 0; color: inherit; }
.search:focus-within { box-shadow: var(--ring-focus); }
.search input::placeholder { color: var(--color-ink-muted); opacity: 1; }
.device-list li { border-bottom: 1px solid var(--color-border); }
.device-list .power { border: 1px solid var(--color-border-control); flex: none; }
.device-list .detail { border-radius: var(--radius-sm); }
.device-list { padding: 16px; border-radius: var(--radius-md); background: var(--color-surface); }
header, .search, li, .detail, .power { display: flex; align-items: center; gap: 10px; }
header { flex-wrap: wrap; }
.search { flex: 1 1 155px; padding-inline: 10px; border: 1px solid var(--color-border-control); border-radius: var(--radius-sm); }
.search input { min-width: 0; width: 100%; min-height: var(--touch-min); font-size: 16px; }
.filter, .power { min-height: var(--touch-min); padding: 0 12px; border-radius: var(--radius-sm); background: var(--color-bg-subtle); }
h2 { font-size: 17px; margin: 18px 0 6px; }
h3, p, small { font-size: 14px; color: var(--color-ink-muted); }
.room { padding-block: 10px; border-top: 1px solid var(--color-border); }
ul { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(240px,100%),1fr)); gap: 4px 24px; list-style: none; padding: 0; }
.detail { text-align: start; flex: 1; min-height: var(--touch-min); min-width: 0; padding: 8px 0; overflow-wrap: anywhere; }
.detail:hover span { text-decoration: underline; text-underline-offset: 4px; }
.detail small { display: block; }
.detail svg { flex-shrink: 0; }
.power { border-radius: 50%; justify-content: center; width: var(--touch-min); padding: 0; }
.active, .illuminated svg, .filter[aria-pressed=true] { color: var(--color-accent-text); }
.active, .filter[aria-pressed=true] { background: var(--color-accent-soft); }
</style>
