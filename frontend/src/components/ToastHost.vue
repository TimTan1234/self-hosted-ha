<script setup lang="ts">
import { bindPersistentLayer } from '@ui-sdk/core';
import { failureDetail } from '@/utils/actionResult';
import { ref, watch, onMounted, onUnmounted } from 'vue';
import { mdiAlertCircleOutline, mdiCheckCircleOutline, mdiChevronDown, mdiClose, mdiInformationOutline } from '@mdi/js';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';
import MdiIcon from './MdiIcon.vue';

const region = ref<HTMLElement>();
let unbind: () => void;
onMounted(() => {
  const el = region.value!;
  el.showPopover?.();
  unbind = bindPersistentLayer(el);
  window.addEventListener('pointerdown', placement, true);
});
onUnmounted(() => {
  unbind();
  window.removeEventListener('pointerdown', placement, true);
});
const bottom = ref(false);
function placement(e: PointerEvent) {
  if (!(e.target instanceof Element && e.target.closest('.toast-region'))) bottom.value = e.clientY < 160;
}
const ui = useUiStore();
const connection = useConnectionStore();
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
  return devicesStore.byAlias[alias]?.name ?? '未知设备';
}

function variantIcon(variant: string): string {
  if (variant === 'info') return mdiInformationOutline;
  if (variant === 'success') return mdiCheckCircleOutline;
  return mdiAlertCircleOutline;
}
</script>

<template>
  <div ref="region" popover="manual" class="toast-region" v-show="!ui.screensaverActive" :class="{ bottom: bottom || (!ui.kioskMode && connection.status !== 'connected') }">
    <TransitionGroup name="toast">
      <div
        v-for="toast in ui.toasts"
        :key="toast.id"
        class="toast-card glass-float"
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
        <Transition name="toast-detail">
          <ul v-if="toast.items?.length && expanded[toast.id]" class="toast-details">
            <li v-for="(item, idx) in toast.items" :key="`${toast.id}-${idx}`">
              <span class="toast-detail-alias">{{ resolveDeviceName(item.alias) }}</span>
              <span class="toast-detail-msg">{{ item.superseded ? '已被后续操作替代' : failureDetail(item.error, devicesStore.byAlias, item.message) }}</span>
            </li>
          </ul>
        </Transition>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toast-region {
  overflow: visible; position: fixed; inset: max(12px, env(safe-area-inset-top)) 12px auto; z-index: 1700;
  width: auto; height: fit-content; margin: 0; border: 0; background: none; color: inherit;
  display: grid; justify-items: center; gap: 8px; pointer-events: none;
  padding: 0;
}
body:has(.sheet[data-side="right"][data-open]) .toast-region { right: min(508px, 50vw); }
.bottom { top: auto; bottom: calc(78px + max(20px, env(safe-area-inset-bottom))); }
[data-kiosk="true"] .bottom { bottom: 140px; }
.toast-card {
  width: fit-content; max-width: 100%; pointer-events: auto; padding: 4px 4px 4px 16px;
  border-radius: var(--radius-xl); font-size: var(--text-sm);
}
.toast-main, button { display: flex; align-items: center; gap: 8px; }
button {
  background: none; border: 0; border-radius: var(--radius-pill); flex: none; min-width: var(--touch-min); justify-content: center;
  transition: scale var(--duration-spring) var(--ease-spring-snappy), background-color var(--duration-fast) var(--ease-out);
}
@media (hover: hover) and (pointer: fine) {
  button:enabled:hover { background: var(--color-bg-subtle); }
}
@media (prefers-reduced-motion: no-preference) {
  button:enabled:active {
    scale: .92;
    transition-duration: var(--duration-press), var(--duration-fast);
    transition-timing-function: var(--ease-out);
  }
}
.toast-title { overflow-wrap: anywhere; }
[data-variant="error"] .toast-icon { color: var(--color-danger); }
[data-variant="warning"] .toast-icon { color: var(--color-warn); }
[data-variant="success"] .toast-icon { color: var(--color-ok); }
.toast-details { max-height: 40dvh; overflow: auto; padding: 8px 16px 12px 0; overflow-wrap: anywhere; }
.toast-details li { display: flex; gap: 10px; padding-block: 4px; }
.toast-detail-msg { color: var(--ink-muted-float); }
.toast-chevron { transition: rotate var(--duration-base) var(--ease-out); }
.toast-chevron[data-expanded] { rotate: 180deg; }
.toast-enter-active {
  transition:
    opacity 200ms var(--ease-out),
    translate 260ms var(--ease-spring-snappy),
    scale 260ms var(--ease-spring-snappy);
}
.toast-leave-active {
  pointer-events: none;
  transition:
    opacity var(--duration-exit) var(--ease-in),
    translate var(--duration-exit) var(--ease-in),
    scale var(--duration-exit) var(--ease-in);
}
.toast-move {
  transition: transform var(--duration-base) var(--ease-out);
}
.toast-enter-from, .toast-leave-to {
  opacity: 0;
  translate: 0 -10px;
  scale: .96;
}
.bottom .toast-enter-from, .bottom .toast-leave-to {
  translate: 0 10px;
}
.toast-detail-enter-active {
  transition: opacity 200ms var(--ease-out), translate 220ms var(--ease-out);
}
.toast-detail-leave-active {
  transition: opacity 140ms var(--ease-in), translate 140ms var(--ease-in);
}
.toast-detail-enter-from, .toast-detail-leave-to {
  opacity: 0;
  translate: 0 -4px;
}
@media (prefers-reduced-motion: reduce) {
  .toast-chevron { transition: none; }
  .toast-enter-active, .toast-leave-active,
  .toast-detail-enter-active, .toast-detail-leave-active {
    transition: opacity 120ms ease-out;
  }
  .toast-move { transition: none; }
  .toast-enter-from, .toast-leave-to,
  .bottom .toast-enter-from, .bottom .toast-leave-to,
  .toast-detail-enter-from, .toast-detail-leave-to {
    translate: none;
    scale: none;
  }
}
@media (width < 960px) {
  html:not([data-kiosk="true"]) .toast-region { inset-inline: 14px; padding: 0; }
  html:not([data-kiosk="true"]) .toast-region:not(.bottom) { top: calc(env(safe-area-inset-top) + 48px); }
  html:not([data-kiosk="true"]) .toast-card { width: 100%; }
  html:not([data-kiosk="true"]) .toast-main { min-height: 52px; }
  html:not([data-kiosk="true"]) .toast-title { flex: 1; }
}
</style>
