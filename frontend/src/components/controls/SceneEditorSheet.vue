<script setup lang="ts">
import { computed, ref } from 'vue';
import { mdiClose } from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import { Field, FieldLabel } from '@ui-sdk/vue/field';
import { Input } from '@ui-sdk/vue/input';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';

const open = defineModel<boolean>('open', { default: false });

const devicesStore = useDevicesStore();
const ui = useUiStore();

const sceneName = ref('');
const selectedAliases = ref<string[]>([]);

const controllableDevices = computed(() =>
  Object.values(devicesStore.byAlias).filter(
    (d) => d.type !== 'sensor' && d.type !== 'binary_sensor',
  ),
);

function toggleAlias(alias: string): void {
  if (selectedAliases.value.includes(alias)) {
    selectedAliases.value = selectedAliases.value.filter((a) => a !== alias);
  } else {
    selectedAliases.value = [...selectedAliases.value, alias];
  }
}

function submitMock(): void {
  const title = sceneName.value.trim() || '自定义场景';
  ui.pushToast(`已草拟场景「${title}」（后端暂未开放保存接口）`, 'info');
  sceneName.value = '';
  selectedAliases.value = [];
  open.value = false;
}
</script>

<template>
  <Dialog v-model:open="open" presentation="auto">
    <DialogBackdrop class="sheet-backdrop" />
    <DialogContent class="sheet-content">
      <header class="sheet-header">
        <div>
          <div class="title-row">
            <DialogTitle class="sheet-title">新建场景</DialogTitle>
            <span class="mock-tag">模拟数据 · 后端待扩</span>
          </div>
          <DialogDescription class="sheet-sub">
            预留场景编排入口；正式持久化待后端场景写接口上线后启用
          </DialogDescription>
        </div>
        <DialogClose class="sheet-close" aria-label="关闭窗口">
          <MdiIcon :path="mdiClose" :size="20" />
        </DialogClose>
      </header>

      <form class="editor-form" @submit.prevent="submitMock">
        <Field name="scene-name">
          <FieldLabel class="field-label">场景名称</FieldLabel>
          <Input
            v-model="sceneName"
            class="field-input"
            placeholder="例如：夜晚阅读、影院时刻"
          />
        </Field>

        <div class="picker-block">
          <p id="scene-devices-label" class="field-label">包含设备</p>
          <div
            v-if="controllableDevices.length"
            class="device-pills"
            role="group"
            aria-labelledby="scene-devices-label"
          >
            <button
              v-for="dev in controllableDevices"
              :key="dev.alias"
              type="button"
              class="dev-pill"
              :aria-pressed="selectedAliases.includes(dev.alias)"
              @click="toggleAlias(dev.alias)"
            >
              {{ dev.name }}
            </button>
          </div>
          <p v-else class="empty-hint">暂无已连接可控设备快照</p>
        </div>

        <button type="submit" class="save-btn">保存草稿</button>
      </form>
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

.editor-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.field-label {
  display: block;
  margin-bottom: 6px;
  font-size: var(--text-sm);
  font-weight: 500;
}

.field-input {
  width: 100%;
  min-height: var(--touch-min);
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
}

.device-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.dev-pill {
  min-height: var(--touch-min);
  padding: 0 14px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  font-size: var(--text-sm);
}

.dev-pill[aria-pressed='true'] {
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
  color: var(--color-accent-text);
  font-weight: 600;
}

.empty-hint {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.save-btn {
  min-height: max(48px, var(--touch-min));
  border: none;
  border-radius: var(--radius-sm);
  background: var(--color-accent);
  color: var(--color-accent-ink);
  font-weight: 600;
}
</style>
