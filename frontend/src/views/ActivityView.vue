<script setup lang="ts">
import { sceneFailures, sceneSuffix } from '@/utils/activity';
import LoadingRows from '@/components/LoadingRows.vue';
import { computed, onMounted, ref } from 'vue';
import type { ActivityItem } from '@/api/types';
import { failureDetail } from '@/utils/actionResult';
import { HISTORY_LIMIT, useActivityStore } from '@/stores/activity';
import { useAutomationsStore } from '@/stores/automations';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { formatActionChinese, formatDisplayAs } from '@/utils/deviceMeta';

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
const groups = computed(() => activityStore.groupedByDate.map(group => ({
  ...group, items: group.items.filter(item => filter.value === '全部' ||
    (filter.value === '失败' ? !item.ok : automated(item))).map(item => ({ item, title: targetTitle(item) })),
})).filter(group => group.items.length));

const COUNTDOWN_LABELS: Record<string, string> = {
  set: '设置倒计时', extend: '延长倒计时', cancel: '取消倒计时', acknowledge: '已核对倒计时',
};

const SCENE_EDIT_LABELS: Record<string, string> = {
  create: '新建场景',
  update: '编辑场景',
  delete: '删除场景',
  reorder: '调整场景顺序',
};

const KIOSK_EDIT_LABELS: Record<string, string> = {
  update: '墙屏布局保存',
  reset: '墙屏恢复默认',
  wallpaper_add: '上传壁纸',
  wallpaper_delete: '删除壁纸',
};

// The name recorded with the entry survives a later rename or delete.
function sceneTitle(item: ActivityItem, id: string): string {
  if (typeof item.params?.name === 'string') return item.params.name;
  return scenesStore.scenes.find((s) => s.id === id)?.name ?? item.message?.match(/^scene '(.+)' run/)?.[1] ?? id;
}

function targetTitle(item: ActivityItem): [string, string?] {
  if (item.kind === 'scene' || item.kind === 'scene_auto') {
    const fail = sceneFailures(item, devicesStore.byAlias);
    return [sceneTitle(item, item.action) + sceneSuffix(item, fail?.count)];
  }
  if (item.kind === 'kiosk_edit') {
    const label = KIOSK_EDIT_LABELS[item.action] ?? item.action;
    const roomId = typeof item.params?.room === 'string' ? item.params.room : '';
    const roomName = roomId ? (roomsStore.roomById(roomId)?.name ?? roomId) : '';
    return [roomName ? `${label} ${roomName}` : label];
  }
  if (item.kind === 'automation') {
    const ruleName = item.source.startsWith('rule:') ? item.source.slice(5) : item.action;
    return [`自动化 ${automationsStore.displayName(ruleName)}`];
  }
  if (item.kind === 'scene_edit') {
    const label = SCENE_EDIT_LABELS[item.action] ?? item.action;
    const scId = typeof item.params?.scene === 'string' ? item.params.scene : '';
    const scName = scId ? sceneTitle(item, scId) : '';
    return [scName ? `${label} ${scName}` : label];
  }
  const dev = item.alias ? devicesStore.byAlias[item.alias] : undefined;
  const devName = dev?.name ?? (item.alias && /[一-鿿]/.test(item.alias) ? item.alias : '未知设备');
  if (item.kind === 'countdown') {
    return [devName, COUNTDOWN_LABELS[item.action] ?? '倒计时'];
  }
  if (item.kind === 'rename') {
    const newName = typeof item.params?.name === 'string' ? item.params.name : '';
    return [devName, newName ? `重命名为“${newName}”` : '恢复默认名称'];
  }
  if (item.kind === 'move_room') {
    const roomId = typeof item.params?.room === 'string' ? item.params.room : '';
    const roomName = roomId ? (roomsStore.roomById(roomId)?.name ?? roomId) : '';
    return [devName, roomName ? `移至房间“${roomName}”` : '调整房间'];
  }
  if (item.kind === 'display') {
    const displayAs = typeof item.params?.display_as === 'string' ? item.params.display_as : '';
    return [devName, displayAs ? `显示为“${formatDisplayAs(displayAs)}”` : '恢复默认显示类型'];
  }
  if (item.kind === 'device_add') {
    return [devName, '添加新设备'];
  }
  if (item.kind === 'device_remove') {
    return [devName, '从系统移除'];
  }
  if (item.kind === 'assistant') {
    return [item.message?.replaceAll('待确认', '需确认') || '管家操作'];
  }
  if (item.kind === 'schedule' && item.action.startsWith('scene:')) {
    const scId = item.action.slice(6);
    const scName = scenesStore.scenes.find((s) => s.id === scId)?.name ?? scId;
    return [`定时执行场景 ${scName}`];
  }
  return [devName, formatActionChinese(item.action, item.params, dev?.type)];
}

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatError(item: ActivityItem): string {
  if (item.kind === 'scene' || item.kind === 'scene_auto') return sceneFailures(item, devicesStore.byAlias)?.detail ?? '';
  // Schedule messages include the internal job name and phase in English.
  return failureDetail(item.error, devicesStore.byAlias, item.kind === 'schedule' && item.error ? null : item.message);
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
        <li v-for="{ item, title: [name, action] } in group.items" :key="item.id" class="entry-item list-row" :data-failed="!item.ok || undefined">
          <time :datetime="item.ts">{{ formatClock(item.ts) }}</time>
          <div class="entry-main">
            {{ name }} <span v-if="action" class="action">{{ action }}</span>
            <p v-if="!item.ok && formatError(item)" class="list-error">{{ formatError(item) }}</p>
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
