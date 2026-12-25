<script setup lang="ts">
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogContent, AlertDialogTitle,
  AlertDialogDescription, AlertDialogClose,
} from '@ui-sdk/vue/alert-dialog';
defineProps<{ title: string; description: string; confirmLabel: string; positive?: boolean; agentConfirm?: string; disabled?: boolean }>();
const emit = defineEmits<{ answer: [approved: boolean] }>();

function onChange(open: boolean, details: { returnValue?: string }) {
  if (!open) emit('answer', details.returnValue === 'confirm');
}
</script>

<template>
  <AlertDialog :open="true" @open-change="onChange">
    <AlertDialogBackdrop class="veil" />
    <AlertDialogContent class="review-dialog glass-float" :class="{ expanded: !!$slots.default }">
      <AlertDialogTitle>{{ title }}</AlertDialogTitle>
      <AlertDialogDescription>{{ description }}</AlertDialogDescription>
      <slot />
      <footer>
        <AlertDialogClose autofocus>取消</AlertDialogClose>
        <AlertDialogClose value="confirm" :class="{ positive }" :disabled="disabled" :data-agent-confirm="agentConfirm ?? title + ' ' + description">{{ confirmLabel }}</AlertDialogClose>
      </footer>
    </AlertDialogContent>
  </AlertDialog>
</template>

<style scoped>
.veil { position: fixed; inset: 0; margin: 0; width: 100%; height: 100%; border: 0; background: var(--color-overlay); z-index: 1500; }
.review-dialog {
  position: fixed; z-index: 1501; margin: 0; inset: 50% auto auto 50%; transform: translate(-50%, -50%);
  width: min(360px, 92vw); padding: 24px; border-radius: var(--radius-xl);
  color: var(--color-ink);
  box-shadow: var(--liquid-shadow), var(--shadow-sheet);
  display: grid; gap: 16px; max-height: 90dvh; overflow: auto; overflow-wrap: anywhere;
}
@media (prefers-reduced-motion: no-preference) {
  .veil { animation: veil-in 200ms var(--ease-out) both; }
  .review-dialog { animation: dialog-in 260ms var(--ease-spring-snappy) both; }
}
@media (prefers-reduced-motion: reduce) {
  .veil, .review-dialog { animation: veil-in 120ms ease-out both; }
}
@keyframes veil-in { from { opacity: 0; } }
@keyframes dialog-in {
  from { opacity: 0; transform: translate(-50%, -50%) scale(.92); }
  to { opacity: 1; transform: translate(-50%, -50%) scale(1); }
}
.expanded { width: min(420px, 100vw - 32px); gap: 14px; grid-template-rows: auto auto minmax(0, 1fr) auto; overflow: hidden; }
.expanded p { color: var(--color-ink-muted); }
.expanded footer { margin-top: 6px; }
.expanded button.positive { background: var(--color-ink); }
h2 { font-size: 20px; }
p { font-size: var(--text-base); line-height: 1.5; }
footer { display: flex; gap: 12px; }
button {
  flex: 1; height: 52px; border: 0; border-radius: var(--radius-pill); color: var(--color-ink);
  background: var(--glass-chip);
  box-shadow: inset 0 1px 0 var(--glass-hi), inset 0 0 0 1px var(--glass-ring);
  font-weight: 500;
  transition: scale var(--duration-spring) var(--ease-spring-snappy), background-color var(--duration-base) var(--ease-out), color var(--duration-base) var(--ease-out);
}
@media (prefers-reduced-motion: no-preference) {
  footer button:enabled:active {
    scale: .96;
    transition-duration: var(--duration-press), var(--duration-base), var(--duration-base);
    transition-timing-function: var(--ease-out);
  }
}
button:last-child { background: var(--color-danger); color: var(--color-accent-ink); font-weight: 600; box-shadow: 0 4px 14px rgb(0 0 0 / 22%); }
button.positive { background: var(--color-accent); color: var(--color-accent-ink); }
</style>
