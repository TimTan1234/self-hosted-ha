<script setup lang="ts">
import { ref, watch } from 'vue';
import { mdiAlertCircleOutline, mdiCheckCircleOutline, mdiChevronDown, mdiClose, mdiInformationOutline } from '@mdi/js';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';
import MdiIcon from './MdiIcon.vue';

const ui = useUiStore();
const devicesStore = useDevicesStore();
const expanded = ref<Record<string, boolean>>({});

watch(
  () => ui.toasts.map((t) => t.id),
  (activeIds) => {
    const activeSet = new Set(activeIds);
    for (const id of Object.keys(expanded.value)) {
      if (!activeSet.has(id)) {
        delete expanded.value[id];
      }
    }
  },
);

function toggleDetails(id: string): void {
  expanded.value[id] = !expanded.value[id];
  ui.holdToast(id, 'details', expanded.value[id]);
}

function dismissToast(id: string): void {
  delete expanded.value[id];
  ui.dismissToast(id);
}

function resolveDeviceName(alias: string | null): string {
  if (!alias) return '未知设备';
  return devicesStore.byAlias[alias]?.name ?? alias;
}

function variantIcon(variant: string): string {
  if (variant === 'info') return mdiInformationOutline;
  if (variant === 'success') return mdiCheckCircleOutline;
  return mdiAlertCircleOutline;
}
</script>

<template>
  <TransitionGroup tag="div" name="toast" class="toast-region">
    <div
      v-for="toast in ui.toasts"
      :key="toast.id"
      class="toast-card"
      @mouseenter="ui.holdToast(toast.id, 'hover', true)"
      @mouseleave="ui.holdToast(toast.id, 'hover', false)"
      @focusin="ui.holdToast(toast.id, 'focus', true)"
      @focusout="ui.holdToast(toast.id, 'focus', false)"
      :data-variant="toast.variant"
      :role="toast.variant === 'error' ? 'alert' : 'status'"
      :aria-live="toast.variant === 'error' ? 'assertive' : 'polite'"
    >
      <div class="toast-main">
        <MdiIcon class="toast-icon" :path="variantIcon(toast.variant)" :size="20" />
        <p class="toast-title">{{ toast.title }}</p>
        <button
          v-if="toast.items?.length"
          type="button"
          class="toast-action-btn"
          :aria-expanded="Boolean(expanded[toast.id])"
          @click="toggleDetails(toast.id)"
        >
          <span>详情</span>
          <MdiIcon
            class="toast-chevron"
            :data-expanded="Boolean(expanded[toast.id]) || undefined"
            :path="mdiChevronDown"
            :size="18"
          />
        </button>
        <button
          type="button"
          class="toast-close-btn"
          aria-label="关闭通知"
          @click="dismissToast(toast.id)"
        >
          <MdiIcon :path="mdiClose" :size="18" />
        </button>
      </div>
      <ul v-if="toast.items?.length && expanded[toast.id]" class="toast-details">
        <li v-for="(item, idx) in toast.items" :key="`${toast.id}-${idx}`">
          <span class="toast-detail-alias">{{ resolveDeviceName(item.alias) }}</span>
          <span class="toast-detail-msg">{{ item.superseded ? '已被后续操作替代' : item.message || item.error || '执行失败' }}</span>
        </li>
      </ul>
    </div>
  </TransitionGroup>
</template>

<style scoped>
.toast-region {
  position: fixed;
  top: max(12px, env(safe-area-inset-top, 12px));
  right: 12px;
  left: 12px;
  z-index: 60;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-2);
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 6px 0 32px;
  pointer-events: none;
}

.toast-card {
  width: min(100%, 460px);
  min-height: calc(var(--touch-min) + 2 * var(--space-2) + 2px);
  flex-shrink: 0;
  pointer-events: auto;
  background: var(--color-surface-elevated);
  border: 1px solid color-mix(in srgb, var(--color-accent) 42%, var(--color-border));
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-tile-active);
  padding: var(--space-2) var(--space-3);
}

.toast-card[data-variant='success'] {
  border-color: color-mix(in srgb, var(--color-ok) 45%, var(--color-border));
  background: color-mix(in srgb, var(--color-ok) 7%, var(--color-surface-elevated));
}

.toast-card[data-variant='warning'] {
  border-color: color-mix(in srgb, var(--color-warn) 48%, var(--color-border));
  background: color-mix(in srgb, var(--color-warn) 7%, var(--color-surface-elevated));
}

.toast-card[data-variant='error'] {
  border-color: color-mix(in srgb, var(--color-danger) 50%, var(--color-border));
  background: color-mix(in srgb, var(--color-danger) 7%, var(--color-surface-elevated));
}

.toast-main {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--touch-min);
}

.toast-icon {
  flex-shrink: 0;
  color: var(--color-accent-text);
}

.toast-card[data-variant='success'] .toast-icon {
  color: var(--color-ok);
}

.toast-card[data-variant='warning'] .toast-icon {
  color: var(--color-warn);
}

.toast-card[data-variant='error'] .toast-icon {
  color: var(--color-danger);
}

.toast-title {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: var(--text-sm);
  font-weight: 500;
}

.toast-chevron {
  transition: transform var(--duration-fast) var(--ease-out);
}

.toast-chevron[data-expanded] {
  transform: rotate(180deg);
}

.toast-action-btn,
.toast-close-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  padding: 0 var(--space-2);
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-ink-muted);
  font-size: var(--text-sm);
  line-height: 1.2;
}

.toast-action-btn > span {
  text-box: trim-both cap alphabetic;
}

.toast-action-btn:hover,
.toast-close-btn:hover {
  background: var(--color-surface-active);
  color: var(--color-ink);
}

.toast-details {
  margin-top: var(--space-2);
  max-height: min(24dvh, 240px);
  overflow: auto;
  overscroll-behavior: contain;
  padding-top: var(--space-2);
  border-top: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.toast-details li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.toast-detail-alias {
  font-weight: 600;
  color: var(--color-ink);
  min-width: 0;
  overflow-wrap: anywhere;
}

.toast-detail-msg {
  min-width: 0;
  overflow-wrap: anywhere;
  text-align: right;
}

.toast-leave-active { pointer-events: none; }
.toast-move { transition: transform var(--duration-base) var(--ease-out); }

.toast-enter-active {
  transition:
    opacity 180ms var(--ease-out),
    transform 180ms var(--ease-out);
}

.toast-leave-active {
  transition:
    opacity var(--duration-fast) var(--ease-out),
    transform var(--duration-fast) var(--ease-out);
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}

@media (prefers-reduced-motion: reduce) {
  .toast-chevron {
    transition: none;
  }

  .toast-enter-active {
    transition: opacity 160ms var(--ease-out);
  }

  .toast-leave-active {
    transition: opacity 120ms var(--ease-out);
  }

  .toast-enter-from,
  .toast-leave-to {
    transform: none;
  }
}
</style>
