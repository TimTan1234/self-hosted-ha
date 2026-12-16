<script setup lang="ts">
import { Dialog, DialogBackdrop, DialogContent, DialogTitle, DialogDescription } from '@ui-sdk/vue/dialog';
import { useScenesStore } from '@/stores/scenes';
import { useConnectionStore } from '@/stores/connection';
const scenes = useScenesStore();
const connection = useConnectionStore();
</script>

<template>
  <Dialog :open="!!scenes.review" @update:open="open => { if (!open) scenes.review = null }">
    <DialogBackdrop class="review-backdrop" />
    <DialogContent class="review-panel">
      <DialogTitle>确认执行「{{ scenes.review?.name }}」？</DialogTitle>
      <DialogDescription>请核对影响范围，确认其他家人没有在使用这些设备。</DialogDescription>
      <ol>
        <li v-for="(line, i) in scenes.review?.lines" :key="i">{{ line }}</li>
      </ol>
      <footer>
        <button @click="scenes.review = null">取消</button>
        <button :disabled="connection.controlsBlocked" @click="scenes.confirmReview()">确认执行</button>
      </footer>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.review-backdrop { position: fixed; inset: 0; background: #080f17aa; z-index: 1500; }
.review-panel {
  position: fixed; z-index: 1501; top: 50%; left: 50%; transform: translate(-50%, -50%);
  width: min(520px, 94vw); padding: 28px; border-radius: 22px;
  background: var(--color-surface-elevated); color: var(--color-ink);
  display: grid; gap: 16px; max-height: 90dvh; grid-template-rows: auto auto minmax(0, 1fr) auto;
}
ol { overflow: auto; padding: 0; list-style: none; }
li { padding: 10px 0; border-bottom: 1px solid var(--color-border); overflow-wrap: anywhere; }
footer { display: flex; gap: 12px; }
button { flex: 1; min-height: 48px; border-radius: 12px; background: var(--color-bg); }
button:last-child { background: var(--color-accent); color: var(--color-accent-ink); }
</style>
