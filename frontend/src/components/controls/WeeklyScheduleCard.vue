<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue';
import { mdiDeleteOutline, mdiPencilOutline, mdiPlayOutline, mdiPlus } from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import type { Scene, ScheduleTarget, WeeklySchedule } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { formatRelativeTime } from '@/composables/useRelativeTime';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { useConnectionStore } from '@/stores/connection';
import { useSchedulesStore } from '@/stores/schedules';
import {
  formatScheduleDays,
  formatScheduleTarget,
  isCrossMidnight,
} from '@/utils/actionSchema';

const props = defineProps<{
  deviceAlias?: string;
}>();

const ScheduleEditorDialog = defineAsyncComponent(
  () => import('@/components/controls/ScheduleEditorDialog.vue'),
);

const devicesStore = useDevicesStore();
const scenesStore = useScenesStore();
const connection = useConnectionStore();
const schedulesStore = useSchedulesStore();

const editorOpen = ref(false);
const editingSchedule = ref<WeeklySchedule | null>(null);
const pendingRunSchedule = ref<WeeklySchedule | null>(null);
const pendingDeleteSchedule = ref<WeeklySchedule | null>(null);
const deleteBusy = ref(false);

const items = computed(() =>
  props.deviceAlias
    ? schedulesStore.schedulesForDevice(props.deviceAlias)
    : schedulesStore.schedules,
);

const scenesById = computed<Record<string, Scene>>(() => {
  const out: Record<string, Scene> = {};
  for (const sc of scenesStore.scenes) {
    out[sc.id] = sc;
  }
  return out;
});

function formatTarget(target: ScheduleTarget): string {
  return formatScheduleTarget(target, devicesStore.byAlias, scenesById.value);
}

function formatTimeRange(s: WeeklySchedule): string {
  if (!s.until) return s.at;
  return `${s.at} – ${s.until.at}`;
}

function formatRunTimestamp(iso: string | null, emptyText: string): string {
  if (!iso) return emptyText;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const clock = d.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const rel = formatRelativeTime(iso);
  return rel ? `${clock} · ${rel}` : clock;
}

function openCreate(): void {
  editingSchedule.value = null;
  editorOpen.value = true;
}

function openEdit(item: WeeklySchedule): void {
  editingSchedule.value = item;
  editorOpen.value = true;
}

defineExpose({
  openEdit,
});

async function confirmRunNow(): Promise<void> {
  const target = pendingRunSchedule.value;
  pendingRunSchedule.value = null;
  if (!target) return;
  await schedulesStore.runNow(target.id);
}

async function confirmDelete(): Promise<void> {
  const target = pendingDeleteSchedule.value;
  if (!target || deleteBusy.value) return;
  deleteBusy.value = true;
  try {
    await schedulesStore.deleteSchedule(target.id);
    pendingDeleteSchedule.value = null;
  } catch {
    // Error toast/handling can remain non-blocking
  } finally {
    deleteBusy.value = false;
  }
}

onMounted(() => {
  if (!schedulesStore.loaded && !schedulesStore.loading) {
    void schedulesStore.fetchSchedules().catch(() => {});
  }
});
</script>

<template>
  <section class="schedule-box" aria-labelledby="weekly-schedule-heading">
    <header class="schedule-head">
      <div>
        <h2 id="weekly-schedule-heading">每周定时</h2>
        <p class="schedule-sub">中枢按周历自动触发场景或设备控制</p>
      </div>
      <button type="button" class="add-schedule-btn" @click="openCreate">
        <MdiIcon :path="mdiPlus" :size="16" />
        <span>新建定时</span>
      </button>
    </header>

    <div
      v-if="schedulesStore.error && !schedulesStore.loaded"
      class="schedule-state-err"
      role="alert"
    >
      <span>{{ schedulesStore.error }}</span>
      <button
        type="button"
        class="retry-btn"
        @click="schedulesStore.fetchSchedules().catch(() => {})"
      >
        重试
      </button>
    </div>

    <p v-else-if="schedulesStore.loading && !schedulesStore.loaded" class="empty-hint">
      正在加载每周定时…
    </p>

    <p v-else-if="!items.length" class="empty-hint">
      {{ deviceAlias ? '该设备暂无每周定时，点击右上角添加' : '暂无每周定时，点击右上角添加' }}
    </p>

    <ul v-else class="schedule-list">
      <li v-for="item in items" :key="item.id" class="schedule-item">
        <div class="item-top">
          <div class="item-titles">
            <div class="item-name-row">
              <h3>{{ item.name }}</h3>
              <span
                v-if="item.until && isCrossMidnight(item.at, item.until.at)"
                class="midnight-badge"
              >
                次日 {{ item.until.at }}
              </span>
            </div>
            <p class="item-when tabular-nums">
              <span>{{ formatScheduleDays(item.days) }}</span>
              <span>·</span>
              <span>{{ formatTimeRange(item) }}</span>
            </p>
          </div>

          <Switch
            :checked="item.enabled"
            :disabled="Boolean(schedulesStore.toggling[item.id])"
            :aria-label="`${item.enabled ? '禁用' : '启用'}定时 ${item.name}`"
            class="sdk-switch"
            @checked-change="schedulesStore.toggleEnabled(item, $event)"
          >
            <SwitchThumb class="sdk-switch-thumb" />
          </Switch>
        </div>

        <p class="item-target">
          <span>{{ item.at }}：{{ formatTarget(item.then) }}</span>
          <template v-if="item.until">
            <span> · </span>
            <span>
              {{ isCrossMidnight(item.at, item.until.at) ? '次日 ' : '' }}{{ item.until.at }}：{{
                formatTarget(item.until.then)
              }}
            </span>
          </template>
        </p>

        <div class="item-meta tabular-nums">
          <span>下次执行：{{ item.enabled ? formatRunTimestamp(item.next_run, '待计算') : '已停用' }}</span>
          <span>上次执行：{{ formatRunTimestamp(item.last_run, '尚未执行') }}</span>
          <span
            v-if="item.last_result"
            class="result-pill"
            :data-tone="item.last_result"
          >
            {{ item.last_result === 'ok' ? '成功' : '失败' }}
          </span>
        </div>

        <p v-if="item.last_error" class="item-error">
          上次失败原因：{{ item.last_error }}
        </p>

        <div class="item-actions">
          <button
            type="button"
            class="action-pill"
            :disabled="Boolean(connection.controlsBlocked || schedulesStore.running[item.id])"
            :aria-label="`立即执行定时 ${item.name}`"
            @click="pendingRunSchedule = item"
          >
            <MdiIcon :path="mdiPlayOutline" :size="16" />
            <span>{{ schedulesStore.running[item.id] ? '执行中…' : '立即执行' }}</span>
          </button>
          <button
            type="button"
            class="action-pill"
            :aria-label="`编辑定时 ${item.name}`"
            @click="openEdit(item)"
          >
            <MdiIcon :path="mdiPencilOutline" :size="16" />
            <span>编辑</span>
          </button>
          <button
            type="button"
            class="action-pill danger"
            :aria-label="`删除定时 ${item.name}`"
            @click="pendingDeleteSchedule = item"
          >
            <MdiIcon :path="mdiDeleteOutline" :size="16" />
            <span>删除</span>
          </button>
        </div>
      </li>
    </ul>

    <ScheduleEditorDialog
      v-if="editorOpen"
      v-model:open="editorOpen"
      :schedule="editingSchedule"
      :default-device-alias="deviceAlias"
    />

    <Dialog
      v-if="pendingRunSchedule"
      :open="Boolean(pendingRunSchedule)"
      presentation="auto"
      @update:open="(v) => !v && (pendingRunSchedule = null)"
    >
      <DialogBackdrop class="confirm-backdrop" />
      <DialogContent class="confirm-dialog" aria-labelledby="run-schedule-title">
        <DialogTitle id="run-schedule-title" class="confirm-title">
          确认立即执行定时「{{ pendingRunSchedule.name }}」？
        </DialogTitle>
        <DialogDescription class="confirm-desc">
          将立即执行该定时的开始动作（{{ formatTarget(pendingRunSchedule.then) }}），不影响原有定时计划。
        </DialogDescription>
        <div class="confirm-actions">
          <button
            type="button"
            class="ghost-btn"
            autofocus
            @click="pendingRunSchedule = null"
          >
            取消
          </button>
          <button type="button" class="primary-confirm-btn" :disabled="connection.controlsBlocked" @click="confirmRunNow">
            确认执行
          </button>
        </div>
      </DialogContent>
    </Dialog>

    <Dialog
      v-if="pendingDeleteSchedule"
      :open="Boolean(pendingDeleteSchedule)"
      presentation="auto"
      @update:open="(v) => !v && !deleteBusy && (pendingDeleteSchedule = null)"
    >
      <DialogBackdrop class="confirm-backdrop" />
      <DialogContent class="confirm-dialog" aria-labelledby="delete-schedule-title">
        <DialogTitle id="delete-schedule-title" class="confirm-title">
          确认删除定时「{{ pendingDeleteSchedule.name }}」？
        </DialogTitle>
        <DialogDescription class="confirm-desc">
          删除后将移除对应定时任务且无法撤销。
        </DialogDescription>
        <div class="confirm-actions">
          <button
            type="button"
            class="ghost-btn"
            autofocus
            :disabled="deleteBusy"
            @click="pendingDeleteSchedule = null"
          >
            取消
          </button>
          <button
            type="button"
            class="danger-confirm-btn"
            :disabled="deleteBusy"
            @click="confirmDelete"
          >
            {{ deleteBusy ? '删除中…' : '确认删除' }}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  </section>
</template>

<style scoped>
.schedule-box {
  padding: 14px 16px;
  border-radius: var(--radius-md);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.schedule-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.schedule-head h2 {
  font-size: var(--text-base);
  font-weight: 600;
}

.schedule-sub {
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.add-schedule-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.add-schedule-btn > span {
  text-box: trim-both cap alphabetic;
}

.add-schedule-btn:hover {
  border-color: var(--color-accent);
  color: var(--color-accent-text);
}

.empty-hint {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.schedule-state-err {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-xs);
}

.retry-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.schedule-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.schedule-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}

.item-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.item-titles {
  min-width: 0;
  flex: 1 1 auto;
}

.item-name-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.item-name-row h3 {
  font-size: var(--text-sm);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.midnight-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 8px;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.item-when {
  margin-top: 2px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.item-target {
  font-size: var(--text-xs);
  color: var(--color-ink);
  overflow-wrap: anywhere;
}

.item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.result-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 8px;
  border-radius: var(--radius-pill);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.result-pill[data-tone='ok'] {
  background: var(--color-ok-soft);
  color: var(--color-ok);
}

.result-pill[data-tone='error'] {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.item-error {
  font-size: var(--text-xs);
  color: var(--color-danger);
  overflow-wrap: anywhere;
}

.item-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--color-border);
}

.action-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.action-pill > span {
  text-box: trim-both cap alphabetic;
}

.action-pill:hover:not(:disabled) {
  border-color: var(--color-border-control);
}

.action-pill.danger:hover:not(:disabled) {
  border-color: var(--color-danger);
  color: var(--color-danger);
}

.action-pill:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.item-top :deep([data-slot='switch']) {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 48px;
  height: 28px;
  padding: 3px;
  flex-shrink: 0;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out);
}

.item-top :deep([data-slot='switch'][data-checked]) {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

.item-top :deep([data-slot='switch-thumb']) {
  display: block;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--color-ink);
  transition:
    transform var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}

.item-top :deep([data-slot='switch'][data-checked] [data-slot='switch-thumb']) {
  transform: translateX(20px);
  background: var(--color-accent-ink);
}

.item-top :deep([data-slot='switch'][data-disabled]) {
  opacity: 0.45;
  cursor: not-allowed;
}

.confirm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: var(--color-overlay);
}

.confirm-dialog {
  position: fixed;
  z-index: 51;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(420px, calc(100vw - 24px));
  padding: 20px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border);
  background: var(--color-surface-elevated);
  color: var(--color-ink);
  box-shadow: var(--shadow-sheet);
}

.confirm-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.confirm-desc {
  margin-top: var(--space-2);
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
  line-height: 1.5;
}

.confirm-actions {
  margin-top: var(--space-5);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}

.ghost-btn,
.primary-confirm-btn,
.danger-confirm-btn {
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

.primary-confirm-btn {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent-ink);
}

.danger-confirm-btn {
  background: var(--color-danger);
  border-color: var(--color-danger);
  color: var(--color-accent-ink);
}

@media (prefers-reduced-motion: reduce) {
  .item-top :deep([data-slot='switch-thumb']) {
    transition: background-color var(--duration-fast) var(--ease-out);
  }
}
</style>
