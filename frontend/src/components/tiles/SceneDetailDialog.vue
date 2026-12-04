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
import type { Scene } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { formatActionChinese } from '@/utils/deviceMeta';
import { formatSceneAutoSummary } from '@/utils/sceneAuto';

defineProps<{
  scene: Scene;
  running: boolean;
  disabled: boolean;
}>();

const open = defineModel<boolean>('open', { default: false });
const emit = defineEmits<{
  run: [];
}>();

const devicesStore = useDevicesStore();

function describeAction(item: Scene['actions'][number]): string {
  const dev = devicesStore.byAlias[item.device];
  const devName = dev?.name ?? item.device;
  return `${devName} → ${formatActionChinese(item.action, item.params ?? {}, dev?.type)}`;
}
</script>

<template>
  <Dialog v-model:open="open" presentation="auto">
    <DialogBackdrop class="sheet-backdrop" />
    <DialogContent class="sheet-content">
      <header class="sheet-header">
        <div>
          <DialogTitle class="sheet-title">{{ scene.name }}</DialogTitle>
          <DialogDescription class="sheet-sub">
            共 {{ scene.actions.length }} 项联动动作
          </DialogDescription>
        </div>
        <DialogClose class="sheet-close" aria-label="关闭窗口">
          <MdiIcon :path="mdiClose" :size="20" />
        </DialogClose>
      </header>

      <div v-if="scene.auto" class="auto-info-box">
        <span class="auto-pill">{{ scene.auto.enabled ? '自动触发已启用' : '自动触发已暂停' }}</span>
        <p>{{ formatSceneAutoSummary(scene.auto, devicesStore.byAlias) }}</p>
      </div>

      <ul class="action-list">
        <li v-for="(act, idx) in scene.actions" :key="`${scene.id}-${idx}`">
          {{ describeAction(act) }}
        </li>
        <li v-if="!scene.actions.length" class="empty-line">该场景未配置设备动作</li>
      </ul>

      <button type="button" class="run-now-btn" :disabled="disabled" @click="emit('run')">
        {{ running ? '执行中…' : '立即执行场景' }}
      </button>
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
  width: min(440px, calc(100vw - 24px));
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

.sheet-header > div {
  flex: 1;
  min-width: 0;
}

.sheet-title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.sheet-sub {
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.sheet-close {
  flex-shrink: 0;
  display: grid;
  place-items: center;
  width: var(--touch-min);
  height: var(--touch-min);
  border: none;
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
}

.action-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}

.action-list li {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  font-size: var(--text-sm);
}

.empty-line {
  color: var(--color-ink-muted);
}

.run-now-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: max(48px, var(--touch-min));
  border: none;
  border-radius: var(--radius-sm);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.run-now-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.auto-info-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: var(--space-3);
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.auto-pill {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 8px;
  border-radius: var(--radius-pill);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}
</style>
