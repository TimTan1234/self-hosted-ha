<script setup lang="ts">
import {
  AlertDialog, AlertDialogBackdrop, AlertDialogContent, AlertDialogTitle,
  AlertDialogDescription, AlertDialogClose,
} from '@ui-sdk/vue/alert-dialog';
defineProps<{ title: string; description: string; confirmLabel: string; positive?: boolean }>();
const emit = defineEmits<{ answer: [approved: boolean] }>();

function onChange(open: boolean, details: { returnValue?: string }) {
  if (!open) emit('answer', details.returnValue === 'confirm');
}
</script>

<template>
  <AlertDialog :open="true" @open-change="onChange">
    <AlertDialogBackdrop class="veil" />
    <AlertDialogContent class="review-dialog">
      <AlertDialogTitle>{{ title }}</AlertDialogTitle>
      <AlertDialogDescription>{{ description }}</AlertDialogDescription>
      <footer>
        <AlertDialogClose autofocus>取消</AlertDialogClose>
        <AlertDialogClose value="confirm" :class="{ positive }" :data-agent-confirm="title + ' ' + description">{{ confirmLabel }}</AlertDialogClose>
      </footer>
    </AlertDialogContent>
  </AlertDialog>
</template>

<style scoped>
.veil { position: fixed; inset: 0; margin: 0; width: 100%; height: 100%; border: 0; background: #080f17aa; z-index: 1500; }
.review-dialog {
  position: fixed; z-index: 1501; margin: 0; border: 0; inset: 50% auto auto 50%; transform: translate(-50%, -50%);
  width: min(420px, 92vw); padding: 24px; border-radius: 22px;
  background: var(--color-surface-elevated); color: var(--color-ink);
  display: grid; gap: 16px; max-height: 90dvh; overflow: auto; overflow-wrap: anywhere;
}
h2 { font-size: 1.25rem; }
p { line-height: 1.6; }
footer { display: flex; gap: 12px; }
button { flex: 1; min-height: 48px; border-radius: 12px; background: var(--color-bg); }
button:last-child { background: var(--color-danger-soft); color: var(--color-danger); }
button.positive { background: var(--color-accent); color: var(--color-accent-ink); }
</style>
