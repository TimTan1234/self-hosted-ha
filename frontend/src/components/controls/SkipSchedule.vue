<script setup lang="ts">
import { computed, ref } from 'vue';
import MdiIcon from '../MdiIcon.vue';
import { mdiSkipNextOutline } from '@mdi/js';
import { Button } from '@ui-sdk/vue/button';
import type { WeeklySchedule } from '@/api/types';
import ConfirmationDialog from '@/components/ConfirmationDialog.vue';
import { useNow } from '@/composables/useRelativeTime';
import { useConnectionStore } from '@/stores/connection';
import { useSchedulesStore } from '@/stores/schedules';
import { useUiStore } from '@/stores/ui';
import { householdTime, nextStart } from '@/utils/upcoming';

const props = defineProps<{ item: WeeklySchedule; formatTime: (iso: string) => string; disabled?: boolean }>();
const emit = defineEmits<{ changed: [] }>();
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
  if (target.item.skip) return at + '会照常执行。';
  return at + (target.item.until ? '这一次的开始和结束都不执行，之后照常。' : '这一次不执行，之后照常。');
});

async function answer(confirmed: boolean) {
  const target = pending.value;
  pending.value = null;
  if (!target || props.disabled || !confirmed || saving.value || connection.awaitingSnapshot) return;
  saving.value = true;
  try {
    await schedules.changeSkip(target.item, target.due);
    emit('changed');
  } catch (err) {
    ui.pushToast(err instanceof Error ? err.message : '请核对最新定时', 'error');
    void schedules.fetchSchedules().catch(() => {});
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <template v-if="item.version && due && (item.skip || (item.enabled && !item.blocked_by_power))">
    <Button class="list-row" type="button" v-if="canChange" :disabled="disabled || saving || connection.awaitingSnapshot" :aria-label="label + ' ' + item.name"
      @click="pending = { item, due }"><MdiIcon :path="mdiSkipNextOutline" />{{ label }}<span class="list-end">{{ formatTime(due) }}</span></Button>
    <ConfirmationDialog v-if="pending"
      :title="(pending.item.skip ? '撤销跳过' : '跳过下一次') + '“' + pending.item.name + '”？'"
      :description="description" :confirm-label="pending.item.skip ? '确认撤销' : '确认跳过'" @answer="answer" />
  </template>
</template>
