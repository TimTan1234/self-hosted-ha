<script setup lang="ts">
import LoadingRows from '@/components/LoadingRows.vue';
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { mdiAlertOutline, mdiClockOutline, mdiPlayOutline, mdiRefresh } from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import type {
  AssistantAcceptSuggestionResponse,
  AutomationRule,
  Scene,
  WeeklySchedule,
} from '@/api/types';
import ConnectionPill from '@/components/ConnectionPill.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import { useMinBusy } from '@/composables/useMinBusy';
import { formatRelativeTime } from '@/composables/useRelativeTime';
import { useAssistantStore } from '@/stores/assistant';
import { useAutomationsStore } from '@/stores/automations';
import { useConnectionStore } from '@/stores/connection';
import { useSchedulesStore } from '@/stores/schedules';

const AssistantSuggestionsSection = defineAsyncComponent(
  () => import('@/components/assistant/AssistantSuggestionsSection.vue'),
);

const router = useRouter();
const assistantStore = useAssistantStore();
const automationsStore = useAutomationsStore();
const refreshBusy = useMinBusy(() => automationsStore.loading);
const connection = useConnectionStore();
const schedulesStore = useSchedulesStore();
const weeklyScheduleRef = ref<{ openEdit: (item: WeeklySchedule) => void } | null>(null);
const pendingRunRule = ref<AutomationRule | null>(null);

const search = ref('');
const filter = ref('全部');
const filters = ['全部', '已启用', '已停用', '需关注'];
const enabledCount = computed(() => automationsStore.rules.filter(r => r.enabled && !r.load_error).length);
const needsAttention = (r: AutomationRule) => Boolean(r.load_error || (r.last_result && r.last_result !== 'ok'));
const issueCount = computed(() => automationsStore.rules.filter(needsAttention).length);
const visibleRules = computed(() => {
  const query = search.value.trim().toLowerCase();
  return automationsStore.rules.filter(r => {
    if (filter.value === '需关注' && !needsAttention(r)) return false;
    if (filter.value === '已启用' && (!r.enabled || r.load_error)) return false;
    if (filter.value === '已停用' && (r.enabled || r.load_error)) return false;
    return [r.description, r.name, ...r.triggers].join(' ').toLowerCase().includes(query);
  });
});

const now = ref(Date.now());
let clock: ReturnType<typeof setInterval>;
const activeSchedules = computed(() => schedulesStore.schedules.filter(s => s.enabled));
const nextSchedule = computed(() => activeSchedules.value
  .filter(s => s.next_run && Date.parse(s.next_run) > now.value)
  .sort((a, b) => Date.parse(a.next_run!) - Date.parse(b.next_run!))[0]);
const nextTime = computed(() => {
  if (schedulesStore.error) return '更新失败';
  if (!schedulesStore.loaded) return '读取中…';
  if (!nextSchedule.value?.next_run) return activeSchedules.value.length ? '时间待更新' : '暂无启用的定时';
  return new Date(nextSchedule.value.next_run).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
});

async function refresh(): Promise<void> {
  try {
    const tasks: Promise<unknown>[] = [
      automationsStore.fetchAutomations(),
      schedulesStore.fetchSchedules(),
    ];
    if (assistantStore.enabled) {
      tasks.push(assistantStore.fetchSuggestions());
    }
    await Promise.all(tasks);
  } catch {
    // Error message stored in store
  }
}

function handleSuggestionAccepted(res: AssistantAcceptSuggestionResponse): void {
  if (res.kind === 'schedule') {
    weeklyScheduleRef.value?.openEdit(res.created as WeeklySchedule);
    return;
  }
  const created = res.created as Scene;
  void router.push({ name: 'scenes', query: { edit: created.id } });
}

function handleVisibilityChange(): void {
  if (document.visibilityState === 'visible') {
    now.value = Date.now();
    if (!automationsStore.loading) {
      void automationsStore.fetchAutomations().catch(() => {});
    }
    if (!schedulesStore.loading) {
      void schedulesStore.fetchSchedules().catch(() => {});
    }
  }
}

function toggleEnabled(rule: AutomationRule, nextEnabled: boolean): void {
  void automationsStore.setEnabled(rule.name, nextEnabled);
}

function openRunConfirm(rule: AutomationRule): void {
  pendingRunRule.value = rule;
}

function closeRunConfirm(): void {
  pendingRunRule.value = null;
}

async function confirmRunNow(): Promise<void> {
  const rule = pendingRunRule.value;
  pendingRunRule.value = null;
  if (!rule) return;
  await automationsStore.runNow(rule.name);
}

function formatClock(iso: string | null): string {
  if (!iso) return '尚未运行';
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

function formatLastResult(rule: AutomationRule): { text: string; tone: string } {
  if (!rule.last_result) return { text: '未运行', tone: 'neutral' };
  if (rule.last_result === 'ok') return { text: '成功', tone: 'ok' };
  return { text: '失败', tone: 'error' };
}

onMounted(() => {
  clock = setInterval(() => { now.value = Date.now(); }, 15000);
  if (!automationsStore.loading) {
    void refresh();
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }
});

onUnmounted(() => {
  clearInterval(clock);
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  }
});
</script>

<template>
  <section class="automations-page">
    <header class="page-head">
      <div>
        <h1>自动化规则</h1>
        <p class="page-sub">定时、日落与传感器触发规则控制与运行记录</p>
      </div>
      <div class="head-right">
        <ConnectionPill />
        <button
          type="button"
          class="refresh-btn"
          :disabled="refreshBusy"
          :aria-busy="refreshBusy"
          aria-label="刷新自动化规则"
          @click="refresh"
        >
          <span class="refresh-icon" :data-busy="refreshBusy"><MdiIcon :path="mdiRefresh" :size="18" /></span>
          <span>刷新</span>
        </button>
      </div>
    </header>

    <section class="schedule-summary tabular-nums" aria-label="自动化概览">
      <MdiIcon :path="mdiClockOutline" :size="48" />
      <div class="upcoming">
        <span>每周定时 · 下次执行</span>
        <strong>{{ nextTime }}</strong>
        <span v-if="nextSchedule && !schedulesStore.error">{{ nextSchedule.name }}</span>
      </div>
      <div>
        <span>已启用规则</span>
        <strong>{{ automationsStore.loaded ? enabledCount + ' / ' + automationsStore.rules.length : '—' }}</strong>
      </div>
      <div>
        <span>需关注规则</span>
        <strong>{{ automationsStore.loaded ? issueCount : '—' }}</strong>
      </div>
    </section>

    <AssistantSuggestionsSection
      v-if="assistantStore.enabled"
      @accepted="handleSuggestionAccepted"
    />

    <WeeklyScheduleCard ref="weeklyScheduleRef" />

    <section class="rules-section" aria-labelledby="automation-rules-heading">
      <div class="rule-tools">
        <h2 id="automation-rules-heading" class="rules-heading">自动规则</h2>
        <div role="group" aria-label="按状态筛选">
          <button v-for="item in filters" :key="item" type="button"
            :aria-pressed="filter === item" @click="filter = item">{{ item }}</button>
        </div>
        <input v-model="search" type="search" aria-label="搜索自动规则" placeholder="搜索名称或触发条件" />
      </div>
      <p v-if="filter === '需关注'" class="page-sub">显示加载失败或最近一次执行失败的规则。</p>

      <div
        v-if="automationsStore.error && !automationsStore.rules.length"
        class="state-box state-error"
        role="alert"
      >
        <span>{{ automationsStore.error }}</span>
        <button type="button" class="retry-btn" @click="refresh">重试</button>
      </div>

      <LoadingRows v-else-if="automationsStore.loading && !automationsStore.rules.length" label="正在加载自动化规则…" />

      <p v-else-if="!automationsStore.rules.length" class="empty-note">暂无可用自动化规则</p>

      <div v-else class="rule-list">
        <div v-if="automationsStore.error" class="state-box state-error" role="alert">
          <span>{{ automationsStore.error }}</span>
          <button type="button" class="retry-btn" @click="refresh">重试</button>
        </div>

        <div v-if="!visibleRules.length" class="state-box" role="status">
          没有匹配的规则
          <button type="button" class="retry-btn" @click="filter = '全部'; search = ''">清除筛选</button>
        </div>
        <article
          v-for="rule in visibleRules"
          :key="rule.name"
          class="rule-card"
          :data-unavailable="Boolean(rule.load_error) || undefined"
        >
          <div class="rule-top-row">
            <div class="rule-info">
              <div class="rule-title-line">
                <h3>{{ rule.description || rule.name }}</h3>
                <span class="rule-code-name">{{ rule.name }}</span>
              </div>
              <div v-if="rule.triggers.length" class="trigger-row">
                <span v-for="(trig, idx) in rule.triggers" :key="`${rule.name}-t-${idx}`" class="trigger-pill">
                  {{ trig }}
                </span>
              </div>
            </div>

            <div class="rule-actions">
              <Switch
                :checked="rule.enabled"
                :disabled="Boolean(rule.load_error || automationsStore.toggling[rule.name])"
                :aria-label="`${rule.enabled ? '禁用' : '启用'}自动化 ${rule.description || rule.name}`"
                class="sdk-switch"
                @checked-change="toggleEnabled(rule, $event)"
              >
                <SwitchThumb class="sdk-switch-thumb" />
              </Switch>
            </div>
          </div>

          <div v-if="rule.load_error" class="load-error-box" role="alert">
            <MdiIcon :path="mdiAlertOutline" :size="18" />
            <span>规则加载失败（不可用）：{{ rule.load_error }}</span>
          </div>

          <div class="rule-meta-row tabular-nums">
            <div class="rule-meta-stats">
              <span>最近运行：{{ formatClock(rule.last_run) }}</span>
              <span v-if="rule.last_result" class="result-badge" :data-tone="formatLastResult(rule).tone">
                {{ formatLastResult(rule).text }}
              </span>
              <span>累计 {{ rule.run_count }} 次</span>
              <span v-if="typeof rule.last_duration_ms === 'number'">
                耗时 {{ Math.round(rule.last_duration_ms) }} ms
              </span>
            </div>

            <button
              type="button"
              class="run-now-btn"
              :disabled="Boolean(connection.controlsBlocked || rule.load_error || automationsStore.running[rule.name])"
              :aria-label="`立即运行 ${rule.description || rule.name}`"
              @click="openRunConfirm(rule)"
            >
              <MdiIcon :path="mdiPlayOutline" :size="17" />
              <span>{{ automationsStore.running[rule.name] ? '运行中…' : '立即运行' }}</span>
            </button>
          </div>

          <p v-if="rule.last_error" class="last-error-note">
            上次失败原因：{{ rule.last_error }}
          </p>
        </article>
      </div>
    </section>

    <Dialog
      v-if="pendingRunRule"
      :open="Boolean(pendingRunRule)"
      presentation="auto"
      @update:open="(v) => !v && closeRunConfirm()"
    >
      <DialogBackdrop class="confirm-backdrop" />
      <DialogContent class="confirm-dialog" aria-labelledby="run-rule-dialog-title">
        <DialogTitle id="run-rule-dialog-title" class="confirm-title">
          确认立即运行该自动化？
        </DialogTitle>
        <DialogDescription class="confirm-desc">
          将立即手动触发「{{ pendingRunRule.description || pendingRunRule.name }}」，跳过启用开关与触发条件直接执行动作。
        </DialogDescription>
        <div class="confirm-actions">
          <button
            type="button"
            class="ghost-btn"
            autofocus
            @click="closeRunConfirm"
          >
            取消
          </button>
          <button type="button" class="primary-confirm-btn" :disabled="connection.controlsBlocked" @click="confirmRunNow">
            确认运行
          </button>
        </div>
      </DialogContent>
    </Dialog>
  </section>
</template>

<style scoped>
.schedule-summary {
  display: flex;
  align-items: center;
  gap: clamp(14px, 3vw, 42px);
  padding: 24px 4%;
  border-radius: 22px;
  color: #ffcf89;
  background: radial-gradient(ellipse at 10% 130%, #446477, transparent 65%), linear-gradient(110deg,#203448,#2d4454);
}
.schedule-summary div { display: grid; gap: 5px; min-width: 0; font-size: 13px; color: #d4e2eb; }
.schedule-summary .upcoming { flex: 1; overflow-wrap: anywhere; }
.schedule-summary strong { color: white; font-size: clamp(18px, 2vw, 27px); font-weight: 500; }
.upcoming strong { color: #ffcf89; }
.schedule-summary div + div { border-left: 1px solid #ffffff30; padding-left: 4%; min-width: 16%; }
.rule-tools { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
.rule-tools div { display: flex; padding: 4px; border-radius: 16px; background: var(--color-bg-subtle); }
.rule-tools button, .rule-tools input {
  border-radius: 12px;
  padding: 0 12px;
  font-size: 13px;
  min-height: 38px;
}
.rule-tools button { border: none; background: transparent; color: var(--color-ink-muted); }
.rule-tools button:hover { color: var(--color-ink); }
.rule-tools button[aria-pressed="true"] { background: var(--color-surface); box-shadow: 0 2px 6px #0001; color: var(--color-accent-text); }
.rule-tools input::placeholder { color: var(--color-ink-muted); }
.rule-tools input { margin-left: auto; background: var(--color-surface); border: 1px solid var(--color-border); }
@media (max-width: 640px) {
  .schedule-summary svg { display: none; }
  .schedule-summary div + div { min-width: 70px; }
  .rule-tools input { width: 100%; }
}

.automations-page {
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

.rules-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.rules-heading {
  font-size: var(--text-base);
  font-weight: 600;
}

.rule-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.rule-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}

.rule-card[data-unavailable] {
  background: var(--color-bg-subtle);
  border-style: dashed;
}

.rule-top-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}

.rule-info {
  min-width: 0;
  flex: 1 1 auto;
}

.rule-title-line {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-2);
}

.rule-title-line h2,
.rule-title-line h3 {
  font-size: var(--text-base);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.rule-code-name {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--color-ink-subtle);
  overflow-wrap: anywhere;
}

.trigger-row {
  margin-top: var(--space-2);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.trigger-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 8px;
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  font-size: var(--text-xs);
  line-height: 1.2;
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
  text-box: trim-both cap alphabetic;
}

.rule-actions :deep([data-slot='switch']) {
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

.rule-actions :deep([data-slot='switch'][data-checked]) {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

.rule-actions :deep([data-slot='switch-thumb']) {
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

.rule-actions :deep([data-slot='switch'][data-checked] [data-slot='switch-thumb']) {
  transform: translateX(20px);
  background: var(--color-accent-ink);
}

.rule-actions :deep([data-slot='switch'][data-disabled]) {
  opacity: 0.45;
  cursor: not-allowed;
}

.load-error-box {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-xs);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.rule-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding-top: var(--space-2);
  border-top: 1px solid var(--color-border);
}

.rule-meta-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.result-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 8px;
  border-radius: var(--radius-pill);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  text-box: trim-both cap alphabetic;
}

.result-badge[data-tone='ok'] {
  background: var(--color-ok-soft);
  color: var(--color-ok);
}

.result-badge[data-tone='error'] {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.run-now-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
}

.run-now-btn > span {
  text-box: trim-both cap alphabetic;
}

.run-now-btn:hover:not(:disabled) {
  border-color: var(--color-accent);
  color: var(--color-accent-text);
}

.run-now-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.last-error-note {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  overflow-wrap: anywhere;
}

.state-box {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-4);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
  font-size: var(--text-sm);
  color: var(--color-ink-muted);
}

.state-error {
  border-color: var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.retry-btn,
.ghost-btn,
.primary-confirm-btn {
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

.empty-note {
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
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
</style>
