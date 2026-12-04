<script setup lang="ts">
import { computed } from 'vue';
import { mdiCheck, mdiClockOutline, mdiClose } from '@mdi/js';
import type { AssistantPendingItem } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useAssistantStore } from '@/stores/assistant';
import {
  formatPendingKindLabel,
  formatPendingStatusLabel,
  formatRemainingTtl,
  getPendingRemainingMs,
} from '@/utils/assistant';

const props = defineProps<{
  pending: AssistantPendingItem;
  compact?: boolean;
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

const statusBadgeText = computed(() =>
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
  <article
    class="pending-card"
    :class="{ compact }"
    :data-status="effectiveStatus"
    :data-pending-id="pending.id"
  >
    <div class="pending-head">
      <span class="kind-pill">{{ formatPendingKindLabel(pending.kind) }}</span>
      <span class="status-pill tabular-nums" :data-status="effectiveStatus">
        <MdiIcon v-if="isPending" :path="mdiClockOutline" :size="14" />
        <span>{{ statusBadgeText }}</span>
      </span>
    </div>

    <p class="pending-summary">{{ pending.summary }}</p>

    <p v-if="errorText" class="pending-error" role="alert">{{ errorText }}</p>

    <div v-if="isPending" class="pending-actions">
      <button
        type="button"
        class="confirm-btn"
        :disabled="isBusy"
        @click="handleConfirm"
      >
        <MdiIcon :path="mdiCheck" :size="16" />
        <span>{{ isBusy ? '处理中…' : '确认' }}</span>
      </button>
      <button
        type="button"
        class="reject-btn"
        :disabled="isBusy"
        @click="handleReject"
      >
        <MdiIcon :path="mdiClose" :size="16" />
        <span>取消</span>
      </button>
    </div>
  </article>
</template>

<style scoped>
.pending-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
}

.pending-card[data-status='pending'] {
  background: var(--color-surface-elevated);
  border-color: color-mix(in srgb, var(--color-accent) 48%, var(--color-border));
}

.pending-card[data-status='confirmed'] {
  background: var(--color-ok-soft);
  border-color: color-mix(in srgb, var(--color-ok) 45%, var(--color-border));
}

.pending-card[data-status='failed'] {
  background: var(--color-danger-soft);
  border-color: var(--color-danger);
}

.pending-card[data-status='expired'],
.pending-card[data-status='rejected'],
.pending-card[data-status='interrupted'] {
  background: var(--color-bg-subtle);
  border-color: var(--color-border);
  color: var(--color-ink-subtle);
}

.pending-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.kind-pill,
.status-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.kind-pill span,
.status-pill span {
  text-box: trim-both cap alphabetic;
}

.kind-pill {
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  text-box: trim-both cap alphabetic;
}

.pending-card[data-status='expired'] .kind-pill,
.pending-card[data-status='rejected'] .kind-pill,
.pending-card[data-status='interrupted'] .kind-pill {
  background: var(--color-surface);
  color: var(--color-ink-muted);
}

.status-pill {
  background: var(--color-bg-subtle);
  color: var(--color-ink-muted);
  border: 1px solid var(--color-border);
}

.status-pill[data-status='confirmed'] {
  background: var(--color-surface);
  color: var(--color-ok);
}

.status-pill[data-status='failed'] {
  background: var(--color-surface);
  color: var(--color-danger);
}

.pending-summary {
  font-size: var(--text-sm);
  line-height: 1.45;
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.pending-error {
  font-size: var(--text-xs);
  color: var(--color-danger);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.pending-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-1);
}

.confirm-btn,
.reject-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-height: var(--touch-min);
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
}

.confirm-btn > span,
.reject-btn > span {
  text-box: trim-both cap alphabetic;
}

.confirm-btn {
  border: none;
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.confirm-btn:hover:not(:disabled) {
  background: var(--color-accent-hover);
}

.reject-btn {
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
}

.confirm-btn:disabled,
.reject-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
