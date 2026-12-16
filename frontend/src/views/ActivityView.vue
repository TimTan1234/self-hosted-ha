<script setup lang="ts">
import LoadingRows from '@/components/LoadingRows.vue';
import { computed, onMounted, ref } from 'vue';
import { mdiRefresh, mdiAlertCircleOutline, mdiLightningBoltOutline, mdiCogSyncOutline, mdiGestureTap, mdiCreation } from '@mdi/js';
import { formatErrorMessage, type ActivityItem } from '@/api/types';
import ConnectionPill from '@/components/ConnectionPill.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import { useMinBusy } from '@/composables/useMinBusy';
import { formatRelativeTime } from '@/composables/useRelativeTime';
import { useActivityStore } from '@/stores/activity';
import { useAutomationsStore } from '@/stores/automations';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import { formatActionChinese, formatDisplayAs } from '@/utils/deviceMeta';

const activityStore = useActivityStore();
const refreshBusy = useMinBusy(() => activityStore.loading);
const automationsStore = useAutomationsStore();
const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();
const scenesStore = useScenesStore();
const schedulesStore = useSchedulesStore();

const filters = ['全部', '自动化与定时', '失败'] as const;
const filter = ref<typeof filters[number]>('全部');
function automated(item: ActivityItem) {
  return item.kind === 'scene_auto' || item.kind === 'schedule' || /^(auto|rule|schedule):/.test(item.source);
}
function entryIcon(item: ActivityItem) {
  if (!item.ok) return mdiAlertCircleOutline;
  if (automated(item)) return mdiCogSyncOutline;
  if (item.source.startsWith('ai:')) return mdiCreation;
  if (item.kind === 'scene' || item.source.startsWith('scene:')) return mdiLightningBoltOutline;
  return mdiGestureTap;
}
const groups = computed(() => activityStore.groupedByDate.map(group => ({
  ...group, items: group.items.filter(item => filter.value === '全部' ||
    (filter.value === '失败' ? !item.ok : automated(item))),
})).filter(group => group.items.length));
const failed = computed(() => activityStore.items.filter(item => !item.ok).length);

function formatSource(source: string): string {
  if (source.startsWith('user:')) return '手动操作';
  if (source.startsWith('ai:')) return 'AI 管家';
  if (source.startsWith('auto:')) return '自动触发';
  if (source.startsWith('scene:')) {
    const scId = source.slice(6);
    const scName = scenesStore.scenes.find((s) => s.id === scId)?.name ?? scId;
    return `场景：${scName}`;
  }
  if (source.startsWith('rule:')) {
    const ruleName = source.slice(5);
    return `自动化：${automationsStore.displayName(ruleName)}`;
  }
  if (source.startsWith('schedule:')) {
    const schedId = source.slice(9);
    return `定时：${schedulesStore.displayName(schedId)}`;
  }
  if (source.startsWith('ha:') || source === 'state_changed') return '设备实体变化';
  return source;
}

const SCENE_EDIT_LABELS: Record<string, string> = {
  create: '新建场景',
  update: '编辑场景',
  delete: '删除场景',
  reorder: '调整场景顺序',
};

const KIOSK_EDIT_LABELS: Record<string, string> = {
  update: '壁挂终端布局保存',
  reset: '壁挂终端恢复默认',
  wallpaper_add: '上传壁纸',
  wallpaper_delete: '删除壁纸',
};

function targetTitle(item: ActivityItem): string {
  if (item.kind === 'scene') {
    const scName = scenesStore.scenes.find((s) => s.id === item.action)?.name ?? item.action;
    return `执行场景 · ${scName}`;
  }
  if (item.kind === 'scene_auto') {
    const scName = scenesStore.scenes.find((s) => s.id === item.action)?.name ?? item.action;
    const trig = typeof item.params?.trigger === 'string' ? item.params.trigger : '';
    return trig ? `自动执行场景 · ${scName}（${trig}）` : `自动执行场景 · ${scName}`;
  }
  if (item.kind === 'kiosk_edit') {
    const label = KIOSK_EDIT_LABELS[item.action] ?? item.action;
    const roomId = typeof item.params?.room === 'string' ? item.params.room : '';
    const roomName = roomId ? (roomsStore.roomById(roomId)?.name ?? roomId) : '';
    return roomName ? `${label} · ${roomName}` : label;
  }
  if (item.kind === 'automation') {
    const ruleName = item.source.startsWith('rule:') ? item.source.slice(5) : item.action;
    return `自动化 · ${automationsStore.displayName(ruleName)}`;
  }
  if (item.kind === 'scene_edit') {
    const label = SCENE_EDIT_LABELS[item.action] ?? item.action;
    const scId = typeof item.params?.scene === 'string' ? item.params.scene : '';
    const scName = scId ? (scenesStore.scenes.find((s) => s.id === scId)?.name ?? scId) : '';
    return scName ? `${label} · ${scName}` : label;
  }
  const dev = item.alias ? devicesStore.byAlias[item.alias] : undefined;
  const devName = dev?.name ?? item.alias ?? '设备';
  if (item.kind === 'rename') {
    const newName = typeof item.params?.name === 'string' ? item.params.name : '';
    return `${devName} · ${newName ? `重命名为「${newName}」` : '恢复默认名称'}`;
  }
  if (item.kind === 'move_room') {
    const roomId = typeof item.params?.room === 'string' ? item.params.room : '';
    const roomName = roomId ? (roomsStore.roomById(roomId)?.name ?? roomId) : '';
    return `${devName} · ${roomName ? `移至房间「${roomName}」` : '调整房间'}`;
  }
  if (item.kind === 'display') {
    const displayAs = typeof item.params?.display_as === 'string' ? item.params.display_as : '';
    return `${devName} · ${displayAs ? `显示为「${formatDisplayAs(displayAs)}」` : '恢复默认显示类型'}`;
  }
  if (item.kind === 'device_add') {
    return `${devName} · 添加新设备`;
  }
  if (item.kind === 'device_remove') {
    return `${devName} · 从系统移除`;
  }
  if (item.kind === 'assistant') {
    return item.message || 'AI 管家操作';
  }
  if (item.kind === 'schedule' && item.action.startsWith('scene:')) {
    const scId = item.action.slice(6);
    const scName = scenesStore.scenes.find((s) => s.id === scId)?.name ?? scId;
    return `定时执行场景 · ${scName}`;
  }
  return `${devName} · ${formatActionChinese(item.action, item.params, dev?.type)}`;
}

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatError(item: ActivityItem): string {
  if (item.ok) return '成功';
  if (item.message) return item.message;
  return formatErrorMessage(item.error);
}

async function refresh(): Promise<void> {
  try {
    await activityStore.fetchActivity(50);
  } catch {
    // Error message is stored in activityStore.error
  }
}

onMounted(() => {
  if (!activityStore.loaded && !activityStore.loading) {
    void refresh();
  }
  if (!automationsStore.loaded && !automationsStore.loading) {
    void automationsStore.fetchAutomations().catch(() => {});
  }
  if (!schedulesStore.loaded && !schedulesStore.loading) {
    void schedulesStore.fetchSchedules().catch(() => {});
  }
});
</script>

<template>
  <section class="activity-page">
    <header class="page-head">
      <div>
        <h1>家庭动态</h1>
        <p class="page-sub">设备操作、场景与自动化记录</p>
      </div>
      <div class="head-right">
        <ConnectionPill />
        <button
          type="button"
          class="refresh-btn"
          :disabled="refreshBusy"
          :aria-busy="refreshBusy"
          aria-label="刷新家庭动态"
          @click="refresh"
        >
          <span class="refresh-icon" :data-busy="refreshBusy"><MdiIcon :path="mdiRefresh" :size="18" /></span>
          <span>刷新</span>
        </button>
      </div>
    </header>

    <div v-if="activityStore.items.length" class="toolbar">
      <div class="filters" role="group" aria-label="筛选家庭动态">
        <button v-for="option in filters" :key="option" type="button" :aria-pressed="option === filter"
          @click="filter = option">{{ option }}<span v-if="option === '失败' && failed">{{ failed }}</span></button>
      </div>
      <span>共 {{ activityStore.items.length }} 条记录</span>
    </div>

    <div v-if="activityStore.error" class="error-banner" role="alert">
      <span>{{ activityStore.error }}</span>
      <button
        type="button"
        class="retry-btn"
        :disabled="activityStore.loading"
        @click="refresh"
      >
        重试
      </button>
    </div>

    <LoadingRows v-if="activityStore.loading && !activityStore.items.length" label="正在加载动态记录…" />

    <p v-else-if="!activityStore.items.length && !activityStore.error" class="empty-note">暂无动态记录</p>

    <p v-else-if="activityStore.items.length && !groups.length" class="empty-note" role="status">
      {{ filter === '失败' ? '当前记录中没有失败的操作' : '当前记录中没有自动化或定时操作' }}
    </p>
    <div v-else class="groups">
      <section v-for="group in groups" :key="group.dateKey" class="group">
        <h2 class="group-title">{{ group.label }}</h2>
        <ul class="entry-list">
          <li
            v-for="item in group.items"
            :key="item.id"
            class="entry-item"
            :data-failed="!item.ok || undefined"
          >
            <span class="activity-icon"><MdiIcon :path="entryIcon(item)" :size="20" /></span>
            <div class="entry-main">
              <p class="entry-target">{{ targetTitle(item) }}</p>
              <p class="entry-meta tabular-nums">
                <span>{{ formatClock(item.ts) }}</span>
                <span>·</span>
                <span>{{ formatSource(item.source) }}</span>
                <span v-if="formatRelativeTime(item.ts)">· {{ formatRelativeTime(item.ts) }}</span>
              </p>
              <p v-if="!item.ok" class="entry-error">{{ formatError(item) }}</p>
            </div>
            <span class="entry-badge" :data-ok="item.ok || undefined">
              {{ item.ok ? '成功' : '失败' }}
            </span>
          </li>
        </ul>
      </section>
    </div>
  </section>
</template>

<style scoped>
.activity-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.page-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.page-head h1 {
  font-size: var(--text-page-title);
  font-weight: 600;
}

.page-sub {
  margin-top: var(--space-1);
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
}

.head-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.head-right :deep(.conn-pill) {
  min-height: var(--touch-min);
}

.refresh-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  font-size: var(--text-sm);
  line-height: 1.2;
}

.refresh-btn > span:last-child {
  text-box: trim-both cap alphabetic;
}

.refresh-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.groups {
  display: flex;
  flex-direction: column;
  gap: var(--space-5);
}

.group-title {
  margin-bottom: var(--space-2);
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

.toolbar, .filters, .filters button, .entry-item {
  display: flex;
  align-items: center;
}
.toolbar {
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 12px;
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
}
.filters {
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  padding: 4px;
  border-radius: 24px;
}
.filters button {
  padding: 8px 17px;
  gap: 8px;
  background: transparent;
  border: 0;
  border-radius: 21px;
  min-height: 38px;
}
.filters button:hover { color: var(--color-ink); }
.filters button[aria-pressed='true'] {
  color: var(--color-ink);
  background: var(--color-surface);
  box-shadow: var(--shadow-control);
}
.filters span {
  background: var(--color-danger-soft);
  color: var(--color-danger);
  padding: 2px 7px;
  border-radius: 12px;
  font-size: 12px;
}
.entry-list {
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  overflow: hidden;
}
.entry-item {
  gap: 16px;
  padding: 16px 20px;
}
.entry-item + .entry-item { border-top: 1px solid var(--color-border); }
.activity-icon {
  border-radius: 14px;
  width: 42px;
  height: 42px;
  display: grid;
  place-items: center;
  color: var(--color-cool);
  background: var(--color-cool-soft);
}
.entry-item[data-failed] .activity-icon {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.entry-main {
  min-width: 0;
  flex: 1 1 auto;
}

.entry-target {
  font-weight: 600;
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.entry-meta {
  margin-top: 2px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1);
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.entry-error {
  margin-top: 4px;
  font-size: var(--text-xs);
  color: var(--color-danger);
  font-weight: 500;
  overflow-wrap: anywhere;
}

.entry-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  white-space: nowrap;
  flex-shrink: 0;
  text-box: trim-both cap alphabetic;
}

.error-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-sm);
}

.retry-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.empty-note {
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
}

.entry-badge[data-ok] {
  background: var(--color-ok-soft);
  color: var(--color-ok);
}
</style>
