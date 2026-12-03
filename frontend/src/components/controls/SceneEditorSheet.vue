<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { mdiArrowDown, mdiArrowUp, mdiClose, mdiDeleteOutline, mdiPlus } from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import type { Scene, SceneAction } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import DeviceActionPicker from '@/components/controls/DeviceActionPicker.vue';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import {
  controllableDevicesForActions,
  defaultActionForDevice,
  SCENE_ICON_OPTIONS,
  validateSceneDraft,
} from '@/utils/actionSchema';
import { resolveSceneIcon } from '@/utils/deviceMeta';

const props = withDefaults(
  defineProps<{
    scene?: Scene | null;
  }>(),
  {
    scene: null,
  },
);

const open = defineModel<boolean>('open', { default: false });

const devicesStore = useDevicesStore();
const scenesStore = useScenesStore();

const sceneName = ref('');
const selectedIcon = ref<string | null>(null);
const draftActions = ref<SceneAction[]>([]);
const errorMessage = ref('');
const saving = ref(false);

const isEdit = computed(() => Boolean(props.scene));
const trimmedNameLen = computed(() => sceneName.value.trim().length);

const availableDevices = computed(() =>
  controllableDevicesForActions(Object.values(devicesStore.byAlias)),
);

function cloneActions(actions: SceneAction[]): SceneAction[] {
  return actions.map((a) => ({
    device: a.device,
    action: a.action,
    params: JSON.parse(JSON.stringify(a.params ?? {})) as Record<string, unknown>,
  }));
}

function makeDefaultAction(): SceneAction {
  const firstDev = availableDevices.value[0];
  if (!firstDev) return { device: '', action: '', params: {} };
  const picked = defaultActionForDevice(firstDev);
  return {
    device: firstDev.alias,
    action: picked?.action ?? '',
    params: picked?.params ?? {},
  };
}

watch(
  [open, () => props.scene],
  ([isOpen, sc]) => {
    if (!isOpen) return;
    errorMessage.value = '';
    if (sc) {
      sceneName.value = sc.name;
      selectedIcon.value = sc.icon ?? null;
      draftActions.value = cloneActions(sc.actions);
    } else {
      sceneName.value = '';
      selectedIcon.value = null;
      draftActions.value = availableDevices.value.length ? [makeDefaultAction()] : [];
    }
  },
  { immediate: true },
);

function addAction(): void {
  if (draftActions.value.length >= 50) return;
  draftActions.value = [...draftActions.value, makeDefaultAction()];
  errorMessage.value = '';
}

function updateActionAt(index: number, next: SceneAction): void {
  const copy = [...draftActions.value];
  copy[index] = next;
  draftActions.value = copy;
  if (errorMessage.value) errorMessage.value = '';
}

function removeActionAt(index: number): void {
  draftActions.value = draftActions.value.filter((_, idx) => idx !== index);
  if (errorMessage.value) errorMessage.value = '';
}

function moveAction(index: number, delta: -1 | 1): void {
  const target = index + delta;
  if (target < 0 || target >= draftActions.value.length) return;
  const copy = [...draftActions.value];
  const [item] = copy.splice(index, 1);
  copy.splice(target, 0, item!);
  draftActions.value = copy;
}

async function submitScene(): Promise<void> {
  if (saving.value) return;
  const validationErr = validateSceneDraft(
    { name: sceneName.value, actions: draftActions.value },
    devicesStore.byAlias,
  );
  if (validationErr) {
    errorMessage.value = validationErr;
    return;
  }

  saving.value = true;
  errorMessage.value = '';
  const payload = {
    name: sceneName.value.trim(),
    icon: selectedIcon.value,
    actions: cloneActions(draftActions.value),
  };

  try {
    if (props.scene) {
      await scenesStore.updateScene(props.scene.id, payload);
    } else {
      await scenesStore.createScene(payload);
    }
    open.value = false;
  } catch (err) {
    errorMessage.value = err instanceof Error ? err.message : '保存场景失败';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog v-model:open="open" presentation="auto">
    <DialogBackdrop class="sheet-backdrop" />
    <DialogContent class="sheet-content" aria-labelledby="scene-editor-title">
      <header class="sheet-header">
        <div>
          <DialogTitle id="scene-editor-title" class="sheet-title">
            {{ isEdit ? '编辑场景' : '新建场景' }}
          </DialogTitle>
          <DialogDescription class="sheet-sub">
            设置场景名称、图标与联动设备动作（1–50 项）
          </DialogDescription>
        </div>
        <DialogClose class="sheet-close" aria-label="关闭窗口">
          <MdiIcon :path="mdiClose" :size="20" />
        </DialogClose>
      </header>

      <form class="editor-form" novalidate @submit.prevent="submitScene">
        <div class="field-group">
          <div class="label-row">
            <label for="scene-name-input" class="field-label">场景名称</label>
            <span class="char-count tabular-nums" :data-over="trimmedNameLen > 40 || undefined">
              {{ trimmedNameLen }} / 40
            </span>
          </div>
          <input
            id="scene-name-input"
            v-model="sceneName"
            type="text"
            class="field-input"
            autofocus
            required
            autocomplete="off"
            placeholder="例如：夜晚阅读、影院时刻"
            :disabled="saving"
            @input="errorMessage = ''"
          />
        </div>

        <fieldset class="icon-fieldset">
          <legend class="field-label">场景图标</legend>
          <div class="icon-grid">
            <button
              v-for="opt in SCENE_ICON_OPTIONS"
              :key="opt.label"
              type="button"
              class="icon-pill"
              :aria-pressed="selectedIcon === opt.value"
              :disabled="saving"
              @click="selectedIcon = opt.value"
            >
              <MdiIcon :path="resolveSceneIcon(opt.value)" :size="18" />
              <span>{{ opt.label }}</span>
            </button>
          </div>
        </fieldset>

        <section class="actions-section" aria-labelledby="scene-actions-heading">
          <div class="actions-head">
            <h2 id="scene-actions-heading" class="field-label" style="margin: 0">
              设备动作（{{ draftActions.length }}）
            </h2>
            <button
              type="button"
              class="add-action-btn"
              :disabled="saving || draftActions.length >= 50 || !availableDevices.length"
              @click="addAction"
            >
              <MdiIcon :path="mdiPlus" :size="16" />
              <span>添加动作</span>
            </button>
          </div>

          <p v-if="!availableDevices.length" class="empty-hint">暂无可用于场景的可控设备</p>
          <p v-else-if="!draftActions.length" class="empty-hint">
            请至少添加 1 项设备动作
          </p>

          <ul v-else class="action-rows">
            <li
              v-for="(act, idx) in draftActions"
              :key="`scene-act-${idx}`"
              class="action-card"
            >
              <div class="action-card-head">
                <span class="action-index tabular-nums">#{{ idx + 1 }}</span>
                <div class="action-card-tools">
                  <button
                    type="button"
                    class="icon-btn"
                    :disabled="saving || idx === 0"
                    :aria-label="`上移第 ${idx + 1} 项动作`"
                    @click="moveAction(idx, -1)"
                  >
                    <MdiIcon :path="mdiArrowUp" :size="16" />
                  </button>
                  <button
                    type="button"
                    class="icon-btn"
                    :disabled="saving || idx === draftActions.length - 1"
                    :aria-label="`下移第 ${idx + 1} 项动作`"
                    @click="moveAction(idx, 1)"
                  >
                    <MdiIcon :path="mdiArrowDown" :size="16" />
                  </button>
                  <button
                    type="button"
                    class="icon-btn danger"
                    :disabled="saving"
                    :aria-label="`删除第 ${idx + 1} 项动作`"
                    @click="removeActionAt(idx)"
                  >
                    <MdiIcon :path="mdiDeleteOutline" :size="16" />
                  </button>
                </div>
              </div>

              <DeviceActionPicker
                :model-value="act"
                :devices="availableDevices"
                :id-prefix="`scene-act-${idx}`"
                :disabled="saving"
                @update:model-value="updateActionAt(idx, $event)"
              />
            </li>
          </ul>
        </section>

        <div v-if="errorMessage" class="form-error" role="alert">
          {{ errorMessage }}
        </div>

        <div class="footer-actions">
          <button type="button" class="ghost-btn" :disabled="saving" @click="open = false">
            取消
          </button>
          <button type="submit" class="save-btn" :disabled="saving">
            {{ saving ? '保存中…' : isEdit ? '保存场景' : '创建场景' }}
          </button>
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
  width: min(560px, calc(100vw - 24px));
  max-height: 88dvh;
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

.editor-form {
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

.field-input {
  width: 100%;
  min-height: max(48px, var(--touch-min));
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: max(1rem, 1em);
}

.icon-fieldset {
  border: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.icon-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.icon-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  font-size: var(--text-xs);
  font-weight: 500;
}

.icon-pill[aria-pressed='true'] {
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
  color: var(--color-accent-text);
  font-weight: 600;
}

.actions-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.actions-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.add-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  font-size: var(--text-xs);
  font-weight: 600;
}

.action-rows {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.action-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
}

.action-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.action-index {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--color-ink-muted);
}

.action-card-tools {
  display: flex;
  align-items: center;
  gap: 4px;
}

.icon-btn {
  display: inline-grid;
  place-items: center;
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--color-surface);
  color: var(--color-ink-muted);
}

.icon-btn.danger:hover:not(:disabled) {
  border-color: var(--color-danger);
  color: var(--color-danger);
}

.icon-btn:disabled,
.add-action-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.empty-hint {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.form-error {
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-danger);
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: var(--text-xs);
  font-weight: 600;
  overflow-wrap: anywhere;
}

.footer-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}

.ghost-btn,
.save-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: max(48px, var(--touch-min));
  padding: 0 var(--space-5);
  border-radius: var(--radius-pill);
  font-size: var(--text-sm);
  font-weight: 600;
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
.save-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
