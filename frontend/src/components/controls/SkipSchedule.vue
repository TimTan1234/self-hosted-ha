<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button } from '@ui-sdk/vue/button';
import type { WeeklySchedule } from '@/api/types';
import ConfirmationDialog from '@/components/ConfirmationDialog.vue';
import { useNow } from '@/composables/useRelativeTime';
import { useConnectionStore } from '@/stores/connection';
import { useSchedulesStore } from '@/stores/schedules';
import { useUiStore } from '@/stores/ui';
import { householdTime, nextStart } from '@/utils/upcoming';

const props = defineProps<{ item: WeeklySchedule }>();
const schedules = useSchedulesStore();
const connection = useConnectionStore();
const ui = useUiStore();
const now = useNow();
const due = computed(() => nextStart(props.item));
const pending = ref<{ item: WeeklySchedule; due: string } | null>(null);
const saving = ref(false);
const label = computed(() => props.item.skip ? '撤销跳过' : '跳过下一次');
const canChange = computed(() => due.value && Date.parse(due.value) > now.value);
const description = computed(() => {
  const target = pending.value;
  if (!target) return '';
  const at = householdTime(target.due);
  const what = target.item.until ? '开始和结束动作' : '动作';
  return target.item.skip
    ? '全家将恢复 ' + at + ' 这一轮的' + what + '。'
    : '全家将跳过 ' + at + ' 这一轮的' + what + '。已开始的时段和以后的每周定时照常执行。';
});

async function answer(confirmed: boolean) {
  const target = pending.value;
  pending.value = null;
  if (!target || !confirmed || saving.value || connection.awaitingSnapshot) return;
  saving.value = true;
  try {
    await schedules.changeSkip(target.item, target.due);
    ui.pushToast(target.item.skip ? '已撤销跳过' : '已跳过下一次', 'success');
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '请核对最新定时', 'error');
    void schedules.fetchSchedules().catch(() => {});
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div v-if="item.version && due && (item.skip || (item.enabled && !item.blocked_by_power))" class="skip-row">
    <span v-if="item.skip">已跳过 {{ householdTime(item.skip.at) }}{{ item.skip.until ? ' 至 ' + householdTime(item.skip.until) : '' }}</span>
    <Button v-if="canChange" :disabled="saving || connection.awaitingSnapshot" :aria-label="label + ' ' + item.name"
      @click="pending = { item, due }">{{ label }}</Button>
    <ConfirmationDialog v-if="pending"
      :title="(pending.item.skip ? '撤销跳过' : '跳过下一次') + '「' + pending.item.name + '」？'"
      :description="description" :confirm-label="pending.item.skip ? '确认撤销' : '确认跳过'" @answer="answer" />
  </div>
</template>

<style scoped>
.skip-row { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px;
  font-size: var(--text-xs); color: var(--color-ink-muted); }
button { color: var(--color-accent-text); background: transparent; border: 0;
  padding: 0 6px; min-height: var(--touch-min); font-weight: 600; font-size: var(--text-sm); }
</style>
