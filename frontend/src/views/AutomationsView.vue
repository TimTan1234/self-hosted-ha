<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { mdiAirFilter, mdiCalendarWeekOutline, mdiChevronRight, mdiCreation, mdiLightbulbOffOutline, mdiPlus } from '@mdi/js';
import type { AssistantAcceptSuggestionResponse, AutomationRule, Scene, WeeklySchedule } from '@/api/types';
import { getMe } from '@/api/http';
import LoadingRows from '@/components/LoadingRows.vue';
import ConfirmationDialog from '@/components/ConfirmationDialog.vue';
import Sheet from '@/components/Sheet.vue';
import MdiIcon from '@/components/MdiIcon.vue';
import ScheduleReview from '@/components/ScheduleReview.vue';
import SharedControlSwitch from '@/components/controls/SharedControlSwitch.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import HouseholdTemplates from '@/components/controls/HouseholdTemplates.vue';
import AssistantSuggestionsSection from '@/components/assistant/AssistantSuggestionsSection.vue';
import { useAssistantStore } from '@/stores/assistant';
import { useAutomationsStore } from '@/stores/automations';
import { useConnectionStore } from '@/stores/connection';
import { useSchedulesStore } from '@/stores/schedules';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { useNow } from '@/composables/useRelativeTime';
import { householdTime, upcoming } from '@/utils/upcoming';
import { sortedRules, triggerText, needsAttention } from '@/utils/automation';
import { failureDetail } from '@/utils/actionResult';

const router = useRouter();
const route = useRoute();
const ai = useAssistantStore();
const store = useAutomationsStore();
const connection = useConnectionStore();
const schedules = useSchedulesStore();
const devices = useDevicesStore();
const scenes = useScenesStore();
const weekly = ref<InstanceType<typeof WeeklyScheduleCard>>();
const templates = ref<InstanceType<typeof HouseholdTemplates>>();
const suggestions = ref<InstanceType<typeof AssistantSuggestionsSection>>();
const search = ref('');
const filter = ref('全部');
const searchable = computed(() => store.rules.length > 8);
const visibleRules = computed(() => sortedRules(store.rules).filter(r => {
  if (!searchable.value) return true;
  if (filter.value === '需关注' && !needsAttention(r)) return false;
  if (filter.value === '已启用' && (!r.enabled || r.load_error)) return false;
  if (filter.value === '已停用' && (r.enabled || r.load_error)) return false;
  return [r.description, r.name, ...r.triggers, ...r.triggers.map(t => triggerText(t, devices.byAlias))]
    .join(' ').toLowerCase().includes(search.value.trim().toLowerCase());
}));
const now = useNow();
const error = computed(() => store.error || schedules.error || (ai.enabled && ai.suggestionsError));
const hasRules = computed(() => store.rules.length || templates.value?.hasRules);
const split = computed(() => hasRules.value &&
  (schedules.schedules.length || upcoming(now.value, [], schedules.countdowns).length));
const empty = computed(() => !hasRules.value && !schedules.schedules.length &&
  !upcoming(now.value, [], schedules.countdowns).length && !connection.awaitingSnapshot &&
  !(ai.enabled && (ai.suggestions.length || ai.suggestionsRefreshing)));
const loading = computed(() => store.loading || schedules.loading || (ai.enabled && ai.suggestionsLoading));
const adding = ref(false);
const choices = [
  ['weekly', '每周定时', mdiCalendarWeekOutline], ['vacancy', '没人时关灯', mdiLightbulbOffOutline],
  ['filter', '滤芯提醒', mdiAirFilter], ['ai', '让 AI 找找习惯', mdiCreation],
] as const;
let choice: typeof choices[number][0] | undefined;
function start() {
  if (choice === 'weekly') weekly.value?.openCreate();
  else if (choice === 'ai') suggestions.value?.analyze();
  else if (choice) templates.value?.open(choice);
  choice = undefined;
}
function accepted(res: AssistantAcceptSuggestionResponse) {
  if (res.kind === 'schedule') weekly.value?.openEdit(res.created as WeeklySchedule);
  else void router.push({ name: 'scenes', query: { edit: (res.created as Scene).id } });
}
const ruleOpen = ref(false);
const selected = ref('');
const rule = computed(() => store.rules.find(r => r.name === selected.value));
const admin = ref(false);
const confirming = ref(false);
const blocked = computed(() => connection.controlsBlocked || !rule.value || !!rule.value.load_error || store.running[rule.value.name]);
const title = (r: AutomationRule) => r.description || r.name;
const toggleDisabled = (r: AutomationRule) => !!(r.load_error || store.toggling[r.name]);
const targets = computed(() => [
  ...(rule.value?.target_aliases ?? []).map(alias => devices.byAlias[alias]?.name ?? '未知设备'),
  ...(rule.value?.target_scenes ?? []).map(id => scenes.scenes.find(s => s.id === id)?.name ?? '未知场景'),
].join('、'));
function clock(iso: string) {
  const offset = iso.match(/(Z|[+-]\d\d:\d\d)$/)?.[1];
  const diff = now.value - Date.parse(iso.slice(0,10) + 'T00:00:00' + (offset ?? ''));
  return diff >= 0 && diff < 86400000 ? '今天 ' + iso.slice(11,16) : householdTime(iso);
}
function refresh() {
  if (!store.loading) void store.fetchAutomations().catch(() => {});
  if (!schedules.loading) void schedules.fetchSchedules().catch(() => {});
  if (ai.enabled && !ai.suggestionsLoading) void ai.fetchSuggestions().catch(() => {});
}
watch([() => route.hash, () => schedules.loaded, () => store.loaded], async ([hash]) => {
  if (!(hash?.startsWith('#schedule-') || hash === '#household-templates')) return;
  await nextTick();
  document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: 'start' });
}, { immediate: true });
watch(() => ai.enabled, enabled => { if (enabled) refresh(); });
function resume() { if (document.visibilityState === 'visible') refresh(); }
onMounted(() => {
  refresh();
  void getMe().then(me => { admin.value = me.admin === true; }).catch(() => {});
  document.addEventListener('visibilitychange', resume);
});
onUnmounted(() => document.removeEventListener('visibilitychange', resume));
</script>

<template>
  <section class="automations-page control-page" :class="{ split }">
    <header class="control-header">
      <h1>自动化</h1>
      <button v-if="!empty" class="detail-round" aria-label="新建" @click="adding = true"><MdiIcon :path="mdiPlus" /></button>
    </header>
    <div v-if="error" class="page-error" role="alert">{{ error }}<button @click="refresh">重试</button></div>
    <AssistantSuggestionsSection v-if="ai.enabled" ref="suggestions" @accepted="accepted" />
    <LoadingRows v-if="empty && loading" label="正在加载自动化…" />
    <div v-else-if="empty && !error" class="page-empty">还没有自动化<button class="page-action" @click="adding = true">新建</button></div>
    <div class="columns">
      <div>
        <WeeklyScheduleCard ref="weekly" />
        <ScheduleReview />
      </div>
      <section id="household-templates">
        <h2 v-if="hasRules" class="page-label">规则</h2>
        <div v-if="searchable" class="filters">
          <input v-model="search" class="field" type="search" placeholder="搜索规则" aria-label="搜索自动规则" />
          <div class="segments" role="group" aria-label="规则状态">
            <button v-for="item in ['全部','已启用','已停用','需关注']" :key="item" :aria-pressed="filter === item" @click="filter = item">{{ item }}</button>
          </div>
        </div>
        <div class="page-group">
          <div v-for="r in visibleRules" :key="r.name" class="list-row rule-row">
            <button class="rule-name" @click="selected = r.name; ruleOpen = true">
              <span>{{ title(r) }}</span>
              <small v-if="needsAttention(r)" class="list-error">{{ r.load_error ? '无法使用' : '上次没有完成' }}</small>
            </button>
            <SharedControlSwitch kind="自动化" :name="title(r)" :checked="r.enabled" :disabled="toggleDisabled(r)" @change="store.setEnabled(r.name, $event)" />
          </div>
          <p v-if="searchable && !visibleRules.length" class="list-row">没有匹配的规则<button class="page-action" @click="search = ''; filter = '全部'">清除筛选</button></p>
          <HouseholdTemplates ref="templates" />
        </div>
      </section>
    </div>

    <Sheet v-model:open="adding" title="新建" @closed="start">
      <div class="list-group">
        <template v-for="[id, label, icon] in choices" :key="id">
          <button v-if="id !== 'ai' || ai.enabled" :id="'template-' + id" class="list-row" @click="choice = id; adding = false">
            <MdiIcon :path="icon" />{{ label }}<MdiIcon class="list-end" :path="mdiChevronRight" />
          </button>
        </template>
      </div>
    </Sheet>
    <Sheet v-if="rule" v-model:open="ruleOpen" :title="title(rule)" @closed="selected = ''">
      <template #action>
        <SharedControlSwitch kind="自动化" :name="title(rule)" :checked="rule.enabled" :disabled="toggleDisabled(rule)" @change="store.setEnabled(rule.name, $event)" />
      </template>
      <div class="list-group">
        <div v-for="(t, i) in rule.triggers" :key="i" class="list-row">{{ triggerText(t, devices.byAlias) }}</div>
        <div v-if="targets" class="list-row">控制<span class="list-end">{{ targets }}</span></div>
        <div class="list-row">上次运行<span class="list-end">{{ rule.last_run ? clock(rule.last_run) : '尚未运行' }}</span></div>
        <div v-if="rule.next_run" class="list-row">下次运行<span class="list-end">{{ clock(rule.next_run) }}</span></div>
        <p v-if="rule.load_error" class="list-row list-error"><span v-if="admin">规则文件有错，没有载入<span class="list-sub">{{ rule.load_error }}</span></span><span v-else>无法使用</span></p>
        <p v-else-if="rule.last_error || needsAttention(rule)" class="list-row list-error">{{ rule.last_error ? failureDetail(rule.last_error, devices.byAlias) : '上次没有完成' }}</p>
      </div>
      <template #footer><button :disabled="blocked" @click="confirming = true">立即运行</button></template>
      <ConfirmationDialog v-if="confirming" positive :disabled="blocked" :title="'立即运行“' + title(rule) + '”？'"
        description="会跳过触发条件，直接执行一次。" confirm-label="确认运行"
        @answer="confirming = false; $event && !blocked && store.runNow(rule.name)" />
    </Sheet>
  </section>
</template>

<style scoped>
.automations-page { gap: 0; }
.list-group .list-row::before { left: 0; }
.filters { display: grid; gap: 10px; margin-bottom: 12px; }
.rule-name { background: none; border: 0; padding: 6px 0; min-height: 56px; text-align: left; min-width: 0; flex: 1; }
.rule-name span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.rule-name small { font-size: 15px; display: block; }
@media (min-width: 960px) {
  .automations-page:not(.split) { max-width: 680px; margin-inline: auto; }
  .split .columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px; }
}
</style>
