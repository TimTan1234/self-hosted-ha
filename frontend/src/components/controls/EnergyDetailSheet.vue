<script setup lang="ts">
import { mdiClose } from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import MdiIcon from '@/components/MdiIcon.vue';

const open = defineModel<boolean>('open', { default: false });

const deviceRank = [
  { name: '空调系统', kwh: 7.8, share: 42 },
  { name: '全屋照明', kwh: 4.9, share: 26 },
  { name: '厨房与插座', kwh: 4.1, share: 22 },
  { name: '遮阳与其他', kwh: 1.9, share: 10 },
];
</script>

<template>
  <Dialog v-model:open="open" presentation="auto">
    <DialogBackdrop class="sheet-backdrop" />
    <DialogContent class="sheet-content" initial-focus="content">
      <header class="sheet-header">
        <div>
          <div class="title-row">
            <DialogTitle class="sheet-title">本周能耗明细</DialogTitle>
            <span class="mock-tag">模拟数据 · 后端待扩</span>
          </div>
          <DialogDescription class="sheet-sub">
            合计 18.7 kWh · 接入电表传感器后自动替换为真实日耗曲线
          </DialogDescription>
        </div>
        <DialogClose class="sheet-close" aria-label="关闭窗口">
          <MdiIcon :path="mdiClose" :size="20" />
        </DialogClose>
      </header>

      <div class="rank-list">
        <div v-for="item in deviceRank" :key="item.name" class="rank-item">
          <div class="rank-top">
            <span>{{ item.name }}</span>
            <span class="tabular-nums">{{ item.kwh }} kWh · {{ item.share }}%</span>
          </div>
          <div class="rank-track" aria-hidden="true">
            <div class="rank-fill" :style="{ width: `${item.share}%` }" />
          </div>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.sheet-backdrop {
  position: fixed;
  inset: 0;
  background: var(--color-overlay);
}

.sheet-content {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(460px, calc(100vw - 24px));
  max-height: 85dvh;
  overflow-y: auto;
  padding: 20px;
  border-radius: var(--radius-lg);
  background: var(--color-surface-elevated);
  color: var(--color-ink);
  box-shadow: var(--shadow-sheet);
}

.sheet-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
}

.title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.sheet-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.sheet-sub {
  margin-top: 4px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.mock-tag {
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  border: 1px dashed var(--color-border-control);
  color: var(--color-ink-subtle);
  font-size: 11px;
}

.sheet-close {
  display: grid;
  place-items: center;
  width: var(--touch-min);
  height: var(--touch-min);
  border: none;
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
  flex-shrink: 0;
}

.rank-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.rank-top {
  display: flex;
  justify-content: space-between;
  font-size: var(--text-sm);
  margin-bottom: 6px;
}

.rank-track {
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
  overflow: hidden;
}

.rank-fill {
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
}
</style>
