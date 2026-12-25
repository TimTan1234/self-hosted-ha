<script setup lang="ts">
import { computed } from 'vue';
import type { AssistantPendingItem } from '@/api/types';
import { useAssistantStore } from '@/stores/assistant';
import {
  formatPendingStatusLabel,
  formatRemainingTtl,
  getPendingRemainingMs,
} from '@/utils/assistant';

const props = defineProps<{
  pending: AssistantPendingItem;
}>();

const assistantStore = useAssistantStore();

const remainingMs = computed(() =>
  getPendingRemainingMs(props.pending.expires_at, assistantStore.nowTick),
);

const effectiveStatus = computed(() => {
  if (props.pending.status === 'pending' && remainingMs.value <= 0) {
    return 'expired' as const;
  }
  return props.pending.status;
});

const isPending = computed(() => effectiveStatus.value === 'pending');
const isBusy = computed(() => Boolean(assistantStore.pendingBusy[props.pending.id]));
const errorText = computed(() => assistantStore.pendingErrors[props.pending.id] ?? '');

const resultText = computed(() =>
  isPending.value
    ? formatRemainingTtl(remainingMs.value)
    : formatPendingStatusLabel(effectiveStatus.value),
);

function handleConfirm(): void {
  void assistantStore.confirmPending(props.pending.id);
}

function handleReject(): void {
  void assistantStore.rejectPending(props.pending.id);
}
</script>

<template>
  <article class="pending-card glass" :data-status="effectiveStatus" :data-pending-id="pending.id">
    <p class="pending-summary">{{ pending.summary }}</p>
    <p v-if="errorText" class="list-error" role="alert">{{ errorText }}</p>
    <div v-if="isPending" class="pending-actions">
      <span aria-live="off">{{ resultText }}</span>
      <button class="reject-btn" :disabled="isBusy" @click="handleReject">取消</button>
      <button class="confirm-btn page-action" :disabled="isBusy" @click="handleConfirm">确认</button>
    </div>
    <p v-else-if="!errorText" :class="{ 'list-error': effectiveStatus === 'failed' }">{{ resultText }}</p>
  </article>
</template>
<style scoped>
.pending-card { padding: 16px; font-size: var(--text-base); border-radius: 24px; display: grid; gap: 12px; overflow-wrap: anywhere; }
.pending-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pending-actions span { margin-right: auto; font-size: var(--text-sm); color: var(--ink-muted-float); }
.reject-btn { min-width: 56px; height: var(--touch-min); background: none; border: none; }
</style>
