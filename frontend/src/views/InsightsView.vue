<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { mdiChevronRight } from '@mdi/js';
import MdiIcon from '@/components/MdiIcon.vue';
import LoadingRows from '@/components/LoadingRows.vue';
import SensorHistoryChart from '@/components/controls/SensorHistoryChart.vue';
import DetailValue from '@/components/details/DetailValue.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useConnectionStore } from '@/stores/connection';
import { defaultReading, readingRooms } from '@/utils/insights';

const props = defineProps<{ sensor?: string }>();
const devices = useDevicesStore();
const rooms = useRoomsStore();
const connection = useConnectionStore();
const router = useRouter();
const groups = computed(() => readingRooms(devices.byAlias, devices.isDeviceOffline));
const ids = computed(() => [...new Set([...rooms.rooms.map(r => r.id), ...groups.value.keys()])].filter(id => groups.value.has(id)));
const selected = ref<string>();
const requestedRoom = computed(() => props.sensor ? ids.value.find(id =>
  groups.value.get(id)?.some(r => r.alias === props.sensor && r.history)) : undefined);
const active = computed(() => ids.value.find(id => id === selected.value) ??
  requestedRoom.value ??
  ids.value.find(id => groups.value.get(id)?.some(r => r.history && !r.offline && r.kind === 'temperature')) ?? ids.value[0]);
const tabs = computed(() => ids.value.slice().sort((a,b) => Number(b === active.value) - Number(a === active.value)));
const nav = ref<HTMLElement>();
const chosen = ref('');
const sample = ref<{ value: string; time: string } | null>(null);
const metrics = computed(() => groups.value.get(active.value) ?? []);
const source = computed(() => metrics.value.find(r => r.history &&
  (chosen.value ? r.key === chosen.value : r.alias === props.sensor)) ?? defaultReading(metrics.value));
const reading = computed(() => sample.value?.value ?? source.value?.value ?? '—');
watch(() => props.sensor, () => {
  selected.value = undefined;
  chosen.value = '';
});
watch(active, () => {
  chosen.value = '';
  if (nav.value) nav.value.scrollLeft = 0;
});
watch(() => source.value?.key, () => { sample.value = null; });
function open(alias: string) { void router.push({ name: 'device', params: { alias } }); }
function name(id: string) { return rooms.roomById(id)?.name || '未分配'; }
</script>

<template>
  <section class="insights control-page">
    <header class="control-header">
      <h1 v-if="ids.length < 2">{{ ids.length ? name(active) : '环境' }}</h1>
      <template v-else>
        <h1 class="sr-only">{{ name(active) }}</h1>
        <nav ref="nav" class="room-tabs" aria-label="切换房间">
          <button v-for="id in tabs" :key="id" :aria-current="id === active ? 'page' : undefined" @click="selected = id">{{ name(id) }}</button>
        </nav>
      </template>
    </header>
    <LoadingRows v-if="!ids.length && connection.awaitingSnapshot" label="正在加载环境读数…" />
    <p v-else-if="!ids.length" class="page-empty">还没有环境读数</p>
    <template v-if="source">
      <button class="reading" :aria-label="name(active) + ' ' + source.name + ' ' + (reading === '—' ? '--' : reading + source.unit) + '，打开详情'" @click="open(source.alias)">
        <DetailValue :value="reading" :unit="source.unit" :muted="source.offline">{{ sample?.time }}</DetailValue>
      </button>
      <SensorHistoryChart detail spacious :alias="source.alias" :precision="source.precision" :unit="source.unit" :offline="source.offline"
        @sample="sample = $event" />
    </template>
    <div class="metrics">
      <button v-for="r in metrics" :key="r.key" :aria-pressed="r.history ? source?.key === r.key : undefined"
        @click="r.history ? chosen = r.key : open(r.alias)">
        <span>{{ r.name }}</span><b :class="{ text: !Number.isFinite(Number(r.value)), long: (r.value + r.unit).length > 6 }">{{ r.value }}<small :class="{ spaced: r.unit && r.unit !== '%' && r.unit !== '°' }">{{ r.unit }}</small></b><MdiIcon v-if="!r.history" :path="mdiChevronRight" :size="18" />
      </button>
    </div>
  </section>
</template>

<style scoped>
.insights { position: relative; gap: 0; }
button { border: 0; padding: 0; background: none; }
.room-tabs button { min-height: 44px; font: inherit; color: inherit; }
.room-tabs button[aria-current] { color: var(--color-ink); }
.reading { text-align: left; justify-self: start; max-width: 100%; overflow-wrap: anywhere; }
.insights :deep(.history-box.detail) { margin-top: 0; min-width: 0; }
.insights :deep(.ranges) { width: 100%; }
.insights :deep(.ranges button) { flex: 1; }
.metrics { margin-top: 26px; display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 10px; }
.metrics button { height: 64px; border-radius: 22px; padding-inline: 10px; display: flex; align-items: center; gap: 4px; background: var(--color-surface); box-shadow: var(--glass-shadow); color: var(--color-ink-muted); font-size: 17px; font-weight: 500; text-align: left; }
.metrics span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.metrics b { font: 500 20px/1 var(--font-digits); color: var(--color-ink); margin-left: auto; overflow-wrap: anywhere; }
.metrics .spaced { margin-inline-start: 3px; }
.metrics small { white-space: nowrap; font-size: max(15px, .85em); }
.metrics b.long, .metrics b.text { font-size: 17px; }
.metrics b { flex-shrink: 0; white-space: nowrap; text-align: right; }
.metrics b.text { max-width: 68%; white-space: normal; }
.metrics svg { flex: none; }
.metrics [aria-pressed=true] { background: var(--color-surface-active); color: var(--color-ink); }
@media (max-width: 360px) { .metrics button { padding-inline: 10px; } }
@media (min-width: 960px) {
  .metrics { grid-template-columns: repeat(5,minmax(0,1fr)); }
  .insights:has(.history-box) .control-header { margin-right: 320px; }
  .insights :deep(.history-head) { position: absolute; right: 0; top: 20px; width: 300px; }
  .insights :deep(.ranges) { margin-top: 0; }
}
</style>
