<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue';
import { mdiPlay, mdiDeleteOutline, mdiPlus } from '@mdi/js';
import ConfirmationDialog from '@/components/ConfirmationDialog.vue';
import SharedControlSwitch from './SharedControlSwitch.vue';
import CountdownCard from './CountdownCard.vue';
import SkipSchedule from './SkipSchedule.vue';
import { householdTime, upcoming } from '@/utils/upcoming';
import type { Scene, ScheduleRunScope, ScheduleTarget, WeeklySchedule } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { formatRelativeTime, useNow } from '@/composables/useRelativeTime';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useConnectionStore } from '@/stores/connection';
import { useSchedulesStore } from '@/stores/schedules';
import { failureDetail, failureLabel } from '@/utils/actionResult';
import {
  scheduleSummary, formatScheduleDays,
  isCrossMidnight,
} from '@/utils/actionSchema';

const props = defineProps<{
  deviceAlias?: string;
}>();

const ScheduleEditorDialog = defineAsyncComponent(
  () => import('@/components/controls/ScheduleEditorDialog.vue'),
);

const devicesStore = useDevicesStore();
const rooms = useRoomsStore();
const scenesStore = useScenesStore();
const connection = useConnectionStore();
const schedulesStore = useSchedulesStore();

const now = useNow();
const agenda = computed(() => upcoming(now.value, schedulesStore.schedules, schedulesStore.countdowns));

const countdown = ref<InstanceType<typeof CountdownCard>>();
const mountedEditor = ref(false);
const trigger = ref<HTMLElement>();
function showEditor(event?: Event) {
  trigger.value = (event?.currentTarget ?? document.activeElement) as HTMLElement;
  mountedEditor.value = true;
  editorOpen.value = true;
}
function editorClosed() {
  mountedEditor.value = false;
  if (!trigger.value?.isConnected) document.querySelector<HTMLElement>('.automations-page [aria-label="新建"]')?.focus();
}
const editorOpen = ref(false);
const editingSchedule = ref<WeeklySchedule | null>(null);
const pendingRunSchedule = ref<{
  id: string; name: string; version?: string; description: string; scope: ScheduleRunScope;
} | null>(null);
const pendingDeleteSchedule = ref<WeeklySchedule | null>(null);
const deleteBusy = ref(false);
const deleteError = ref('');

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

function summary(target: ScheduleTarget, includeDevice = false) {
  return scheduleSummary(target, devicesStore.byAlias, scenesById.value, includeDevice ? undefined : props.deviceAlias);
}

function skippedTime(iso: string) {
  const offset = iso.match(/(Z|[+-]\d\d:\d\d)$/)?.[1];
  if (!offset) return householdTime(iso);
  const midnight = Date.parse(iso.slice(0, 10) + 'T00:00:00' + offset);
  const days = Math.ceil((midnight - now.value) / 86_400_000);
  if (days === 0 || days === 1) return (days ? '明天 ' : '今天 ') + iso.slice(11, 16);
  return householdTime(iso);
}

function formatRunTimestamp(iso: string | null, emptyText: string): string {
  if (!iso) return emptyText;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const clock = householdTime(iso);
  const rel = formatRelativeTime(iso, now.value);
  return rel ? `${clock} · ${rel}` : clock;
}

function openCreate(event?: Event): void {
  deleteError.value = '';
  editingSchedule.value = null;
  showEditor(event);
}

function openEdit(item: WeeklySchedule, event?: Event): void {
  deleteError.value = '';
  editingSchedule.value = item;
  showEditor(event);
}

defineExpose({
  openCreate, openEdit, showAdd: computed(() => !!items.value.length || !!countdown.value?.visible),
});

function reviewRun(item: WeeklySchedule) {
  const scene = 'scene' in item.then ? scenesById.value[item.then.scene] : undefined;
  const aliases = 'device' in item.then ? [item.then.device] : scene?.actions.map(a => a.device) ?? [];
  const targets = Object.fromEntries(aliases.map(alias => [alias, devicesStore.byAlias[alias]?.room || null]));
  const names = Object.values(targets).map(id => (id && rooms.roomById(id)?.name) || '位置未知');
  const roomNames = [...new Set(names)].join('、') || '位置未知';
  const action = 'scene' in item.then
    ? `场景 ${summary(item.then)}，涉及${roomNames}`
    : `${roomNames}的${summary(item.then, true)}`;
  pendingRunSchedule.value = {
    id: item.id, name: item.name, version: item.version, description: action + '。原来的定时不变。',
    scope: { rooms: targets, scene_version: scene?.version },
  };
}

async function confirmRunNow(): Promise<void> {
  const target = pendingRunSchedule.value;
  pendingRunSchedule.value = null;
  if (!target || connection.controlsBlocked) return;
  await schedulesStore.runNow(target.id, target.version, target.scope);
}

async function confirmDelete(): Promise<void> {
  const target = pendingDeleteSchedule.value;
  if (!target || deleteBusy.value) return;
  deleteBusy.value = true;
  try {
    await schedulesStore.deleteSchedule(target.id, target.version);
    editorOpen.value = false;
  } catch (err) {
    deleteError.value = err instanceof Error ? err.message : '删除失败，请重新载入定时';
  } finally {
    pendingDeleteSchedule.value = null;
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
  <CountdownCard ref="countdown" v-if="deviceAlias" :key="deviceAlias" :alias="deviceAlias" />
  <section v-if="!deviceAlias && (agenda.length || connection.awaitingSnapshot || schedulesStore.error)" aria-label="未来 24 小时">
    <h2 class="page-label">接下来</h2>
    <div class="page-group">
      <p v-if="connection.awaitingSnapshot || schedulesStore.error" class="list-row">正在等待最新安排</p>
      <ol v-else class="agenda">
        <li v-for="entry in agenda" :key="entry.key" class="list-row">
          <time :datetime="entry.due">{{ entry.due.slice(11,16) }}</time>
          <span>{{ summary(entry.target) }}<span class="sr-only">{{ entry.phase }} · {{ entry.name }}</span></span>
        </li>
      </ol>
    </div>
  </section>
  <section :aria-label="deviceAlias || items.length ? '每周定时' : undefined">
    <h2 v-if="!deviceAlias && items.length" class="page-label">每周定时</h2>
    <div
      v-if="deviceAlias && schedulesStore.error && !schedulesStore.loaded"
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

    <p v-else-if="deviceAlias && schedulesStore.loading && !schedulesStore.loaded" class="empty-hint">
      正在加载每周定时…
    </p>

    <ul v-else-if="items.length" class="schedule-list" :class="{ 'page-group': !deviceAlias }">
      <li v-for="item in items" :key="item.id" :id="deviceAlias ? undefined : 'schedule-' + item.id" class="schedule-item list-row">
        <button class="edit" @click="openEdit(item, $event)">
          <span class="sr-only">编辑定时 {{ item.name }}，</span>
          <span class="when">{{ item.at }}<template v-if="item.until">–{{ item.until.at }}<small v-if="isCrossMidnight(item.at, item.until.at)"> 次日</small></template></span>
          <span class="list-sub">{{ formatScheduleDays(item.days) }}　{{ summary(item.then) }}<template v-if="item.until"> → {{ summary(item.until.then) }}</template></span>
          <span v-if="item.skip" class="list-sub">已跳过 {{ skippedTime(item.skip.at) }}</span>
          <span v-if="item.blocked_by_power" class="list-sub list-error">断电保护已拦截</span>
          <span v-if="item.last_error || item.last_result === 'error'" class="list-sub list-error">
            {{ failureDetail(item.last_error, devicesStore.byAlias) }}
          </span>
          <span class="sr-only item-meta">
            下次执行：{{ !item.enabled ? '已停用' : formatRunTimestamp(schedulesStore.nextForDevice(item, deviceAlias), '待计算') }}
            上次执行：{{ formatRunTimestamp(item.last_run, '尚未执行') }}
            {{ item.last_result === 'ok' ? '成功' : item.last_result ? failureLabel(item.last_error) : '' }}
          </span>
        </button>
        <SharedControlSwitch kind="定时" :name="item.name" :has-end="!!item.until" :checked="item.enabled"
          :disabled="Boolean(schedulesStore.toggling[item.id] || item.blocked_by_power)"
          @change="schedulesStore.toggleEnabled(item, $event)" />
      </li>
    </ul>
    <button v-else-if="deviceAlias && !countdown?.visible" class="list-row" @click="openCreate"><MdiIcon :path="mdiPlus" />新建定时</button>
    <ScheduleEditorDialog v-if="mountedEditor" :trigger="trigger" @closed="editorClosed" v-model:open="editorOpen" :schedule="editingSchedule" :default-device-alias="deviceAlias">
      <template #actions="{ item, disabled }">
        <div class="item-actions">
          <button type="button" class="list-row" :disabled="disabled || deleteBusy || connection.controlsBlocked || !!item.blocked_by_power || schedulesStore.running[item.id]"
            :aria-label="'立即执行定时 ' + item.name" @click="reviewRun(item)"><MdiIcon :path="mdiPlay" />立即执行</button>
          <SkipSchedule :format-time="skippedTime" :item="item" :disabled="disabled || deleteBusy" @changed="editorOpen = false" />
          <button type="button" class="list-row list-error" :disabled="disabled || deleteBusy"
            :aria-label="'删除定时 ' + item.name" @click="pendingDeleteSchedule = item"><MdiIcon :path="mdiDeleteOutline" />删除</button>
        </div>
        <p v-if="deleteError" role="alert" class="list-error">{{ deleteError }}</p>
        <ConfirmationDialog v-if="pendingRunSchedule" positive :title="`现在执行“${pendingRunSchedule.name}”？`"
          :description="pendingRunSchedule.description"
          confirm-label="确认执行" @answer="$event && !disabled ? confirmRunNow() : pendingRunSchedule = null" />
        <ConfirmationDialog v-if="pendingDeleteSchedule" :title="`删除“${pendingDeleteSchedule.name}”？`"
          description="删除后不能恢复。" confirm-label="确认删除"
          @answer="$event && !disabled ? confirmDelete() : pendingDeleteSchedule = null" />
      </template>
    </ScheduleEditorDialog>
  </section>
</template>

<style scoped>
.when small { font: 400 15px var(--font-sans); color: var(--ink-muted-float); }
.agenda { list-style: none; padding: 0; margin: 0; }
.agenda time { font: 500 17px var(--font-digits); color: var(--color-ink-muted); flex: none; width: 52px; }
.schedule-list.page-group { padding-inline: 16px; }
.page-group .list-sub { color: var(--color-ink-muted); }
.page-group .list-sub.list-error { color: var(--color-danger); }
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
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.schedule-list { margin: 0; padding: 0; list-style: none; }
.schedule-item { min-height: 76px; scroll-margin-block: 96px; }
.schedule-item + .schedule-item::before { left: 0; }
.edit { text-align: left; padding: 10px 0; min-width: 0; flex: 1; background: none; border: none; overflow-wrap: anywhere; }
.when { font: 500 28px/1 var(--font-digits); font-variant-numeric: tabular-nums; }
.item-actions :deep(button:disabled) { opacity: .45; }
</style>
