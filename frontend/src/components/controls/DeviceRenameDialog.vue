<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { mdiClose } from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import type { Device } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';
import { validateDeviceName } from '@/utils/actionSchema';

const props = defineProps<{
  device: Device;
}>();

const open = defineModel<boolean>('open', { default: false });

const devicesStore = useDevicesStore();
const ui = useUiStore();

const draftName = ref('');
const errorMsg = ref('');
const saving = ref(false);

watch(
  [open, () => props.device.alias],
  ([isOpen]) => {
    if (isOpen) {
      draftName.value = props.device.name;
      errorMsg.value = '';
    }
  },
  { immediate: true },
);

const trimmedLength = computed(() => draftName.value.trim().length);
const defaultLabel = computed(() => props.device.default_name || props.device.alias);

function handleInput(): void {
  if (errorMsg.value) {
    errorMsg.value = '';
  }
}

async function submitRename(): Promise<void> {
  if (saving.value) return;
  const validationError = validateDeviceName(draftName.value);
  if (validationError) {
    errorMsg.value = validationError;
    return;
  }

  saving.value = true;
  errorMsg.value = '';
  try {
    await devicesStore.renameDevice(props.device.alias, draftName.value.trim());
    ui.pushToast('设备名称已更新', 'success');
    open.value = false;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '修改设备名称失败';
  } finally {
    saving.value = false;
  }
}

async function restoreDefault(): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  errorMsg.value = '';
  try {
    await devicesStore.renameDevice(props.device.alias, null);
    ui.pushToast('已恢复默认名称', 'success');
    open.value = false;
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : '恢复默认名称失败';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog v-model:open="open" presentation="auto">
    <DialogBackdrop class="sheet-backdrop" />
    <DialogContent class="sheet-content" aria-labelledby="rename-dialog-title">
      <header class="sheet-header">
        <div>
          <DialogTitle id="rename-dialog-title" class="sheet-title">编辑设备名称</DialogTitle>
          <DialogDescription class="sheet-sub">
            将同步更新所有已连接终端的显示名称
          </DialogDescription>
        </div>
        <DialogClose class="sheet-close" aria-label="关闭窗口">
          <MdiIcon :path="mdiClose" :size="20" />
        </DialogClose>
      </header>

      <form class="rename-form" novalidate @submit.prevent="submitRename">
        <div class="field-group">
          <div class="label-row">
            <label for="device-rename-input" class="field-label">显示名称</label>
            <span class="char-count tabular-nums" :data-over="trimmedLength > 64 || undefined">
              {{ trimmedLength }} / 64
            </span>
          </div>
          <p id="device-rename-help" class="field-hint">
            支持 1–64 个字符，保存时自动去除首尾空格
          </p>
          <input
            id="device-rename-input"
            v-model="draftName"
            type="text"
            class="field-input"
            autofocus
            required
            autocomplete="off"
            placeholder="输入设备名称"
            :aria-invalid="errorMsg ? 'true' : 'false'"
            :aria-describedby="
              errorMsg ? 'device-rename-help device-rename-error' : 'device-rename-help'
            "
            :disabled="saving"
            @input="handleInput"
          />
          <p
            v-if="errorMsg"
            id="device-rename-error"
            class="field-error"
            role="alert"
          >
            {{ errorMsg }}
          </p>
        </div>

        <div class="action-row">
          <button
            v-if="device.name_overridden"
            type="button"
            class="restore-btn"
            :disabled="saving"
            @click="restoreDefault"
          >
            恢复默认（{{ defaultLabel }}）
          </button>

          <div class="primary-actions">
            <button
              type="button"
              class="ghost-btn"
              :disabled="saving"
              @click="open = false"
            >
              取消
            </button>
            <button type="submit" class="save-btn" :disabled="saving">
              {{ saving ? '保存中…' : '保存名称' }}
            </button>
          </div>
        </div>
      </form>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.sheet-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: var(--color-overlay);
}

.sheet-content {
  position: fixed;
  z-index: 51;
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
  display: grid;
  place-items: center;
  width: var(--touch-min);
  height: var(--touch-min);
  border: none;
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
  flex-shrink: 0;
}

.rename-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.field-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
}

.field-label {
  font-size: var(--text-sm);
  font-weight: 600;
}

.char-count {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.char-count[data-over] {
  color: var(--color-danger);
  font-weight: 600;
}

.field-hint {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.field-input {
  width: 100%;
  min-height: max(48px, var(--touch-min));
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-base);
  line-height: 1.25;
}

.field-input[aria-invalid='true'] {
  border-color: var(--color-danger);
  background: var(--color-danger-soft);
}

.field-error {
  font-size: var(--text-xs);
  color: var(--color-danger);
  font-weight: 600;
}

.action-row {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.restore-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
  text-align: center;
  text-box: trim-both cap alphabetic;
  overflow-wrap: anywhere;
}

.primary-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}

.ghost-btn,
.save-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: max(48px, var(--touch-min));
  padding: 0 var(--space-4);
  border-radius: var(--radius-pill);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.ghost-btn {
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-ink);
}

.save-btn {
  border: none;
  background: var(--color-accent);
  color: var(--color-accent-ink);
}

.ghost-btn:disabled,
.save-btn:disabled,
.restore-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
