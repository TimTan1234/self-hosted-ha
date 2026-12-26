<script setup lang="ts">
import { activityError, activityTitle } from '@/utils/activity';
import LoadingRows from '@/components/LoadingRows.vue';
import { computed, onMounted, ref } from 'vue';
import type { ActivityItem } from '@/api/types';
import { HISTORY_LIMIT, useActivityStore } from '@/stores/activity';
import { useAutomationsStore } from '@/stores/automations';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';

const activityStore = useActivityStore();
const automationsStore = useAutomationsStore();
const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();
const scenesStore = useScenesStore();

const filters = ['全部', '自动', '失败'] as const;
const filter = ref<typeof filters[number]>('全部');
function automated(item: ActivityItem) {
  return item.kind === 'scene_auto' || item.kind === 'automation' || item.kind === 'schedule' || item.kind === 'countdown' || /^(auto|rule|schedule|countdown):/.test(item.source);
}
function source(item: ActivityItem) {
  if (/^(schedule|countdown):/.test(item.source) || item.kind === 'schedule') return '定时';
  if (item.source.startsWith('ai:') || item.kind === 'assistant') return '管家';
  if (automated(item)) return '自动';
  if (item.source.startsWith('scene:')) return '场景';
  return item.source.startsWith('user:') ? item.source.slice(5) : '其他来源';
}
const names = {
  room: (id: string) => roomsStore.roomById(id)?.name,
  scene: (id: string) => scenesStore.sceneById(id)?.name,
  rule: (id: string) => automationsStore.displayName(id),
};
const groups = computed(() => activityStore.groupedByDate.map(group => ({
  ...group, items: group.items.filter(item => filter.value === '全部' ||
    (filter.value === '失败' ? !item.ok : automated(item))).map(item => ({
    item, title: activityTitle(item, devicesStore.byAlias, names),
    error: item.ok ? '' : activityError(item, devicesStore.byAlias),
  })),
})).filter(group => group.items.length));

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

async function refresh(): Promise<void> {
  try {
    await activityStore.fetchActivity(HISTORY_LIMIT);
  } catch {
    // Error message is stored in activityStore.error
  }
}

onMounted(() => {
  if (!activityStore.historyRequested && (!activityStore.loaded || activityStore.items.length >= 50)) {
    void refresh();
  }
  if (!automationsStore.loaded && !automationsStore.loading) {
    void automationsStore.fetchAutomations().catch(() => {});
  }
});
</script>

<template>
  <section class="activity-page control-page">
    <header class="control-header"><h1>动态</h1></header>
    <div v-if="activityStore.error" class="page-error" role="alert">{{ activityStore.error }}<button @click="refresh">重试</button></div>
    <div class="segments" role="group" aria-label="筛选家庭动态">
      <button v-for="option in filters" :key="option" :aria-pressed="option === filter" @click="filter = option">{{ option }}</button>
    </div>
    <LoadingRows v-if="activityStore.loading && !activityStore.items.length" label="正在加载动态…" />
    <p v-else-if="!groups.length && !activityStore.error" class="page-empty">
      {{ filter === '全部' ? '还没有动态' : filter === '失败' ? '没有失败的操作' : '没有自动执行的操作' }}
    </p>
    <section v-for="group in groups" :key="group.dateKey">
      <h2 class="page-label">{{ group.label }}</h2>
      <ul class="entry-list page-group">
        <li v-for="{ item, title: [name, action], error } in group.items" :key="item.id" class="entry-item list-row" :data-failed="!item.ok || undefined">
          <time :datetime="item.ts">{{ formatClock(item.ts) }}</time>
          <div class="entry-main">
            {{ name }} <span v-if="action" class="action">{{ action }}</span>
            <p v-if="error" class="list-error">{{ error }}</p>
          </div>
          <span class="source" :title="source(item)">{{ source(item) }}<span v-if="item.source.startsWith('rule:')" class="sr-only">自动化：{{ automationsStore.displayName(item.source.slice(5)) }}</span></span>
        </li>
      </ul>
    </section>
  </section>
</template>

<style scoped>
.activity-page { max-width: 680px; margin-inline: auto; gap: 0; }
.segments { margin-top: 24px; }
.entry-list { margin: 0; list-style: none; }
.entry-item { gap: 12px; padding-block: 8px; }
.action { display: inline-block; max-width: 100%; overflow-wrap: anywhere; }
.entry-main { flex: 1; min-width: 0; }
.entry-main:not(:has(.action)) { text-wrap: balance; }
.list-error, .source { font-size: 15px; }
.source { max-width: 40%; display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow-wrap: anywhere; color: var(--color-ink-muted); overflow: hidden; text-overflow: ellipsis; }
time { flex: none; width: 52px; color: var(--color-ink-muted); font: 500 17px var(--font-digits); font-variant-numeric: tabular-nums; }
</style>
