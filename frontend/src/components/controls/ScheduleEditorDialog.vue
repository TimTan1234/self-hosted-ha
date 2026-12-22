<script setup lang="ts">
import { useVersionedDraft } from '@/composables/useVersionedDraft';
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
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import type {
  Scene,
  SceneAction,
  ScheduleDeviceTarget,
  ScheduleTarget,
  WeeklySchedule,
} from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import DeviceActionPicker from '@/components/controls/DeviceActionPicker.vue';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import {
  controllableDevicesForActions,
  defaultActionForDevice,
  isCrossMidnight,
  validateScheduleDraft,
  WEEKDAYS,
} from '@/utils/actionSchema';

const props = withDefaults(
  defineProps<{
    schedule?: WeeklySchedule | null;
    defaultDeviceAlias?: string;
  }>(),
  {
    schedule: null,
    defaultDeviceAlias: undefined,
  },
);

const open = defineModel<boolean>('open', { default: false });

const devicesStore = useDevicesStore();
const scenesStore = useScenesStore();
const schedulesStore = useSchedulesStore();

const name = ref('');
const enabled = ref(true);
const days = ref<number[]>([1, 2, 3, 4, 5, 6, 7]);
const atTime = ref('08:00');

const thenKind = ref<'device' | 'scene'>('device');
const thenSceneId = ref('');
const thenDeviceAction = ref<SceneAction>({ device: '', action: '', params: {} });

const hasUntil = ref(false);
const untilAt = ref('22:00');
const untilKind = ref<'device' | 'scene'>('device');
const untilSceneId = ref('');
const untilDeviceAction = ref<SceneAction>({ device: '', action: '', params: {} });

const errorMessage = ref('');
const saving = ref(false);

const isEdit = computed(() => Boolean(props.schedule));
const trimmedNameLen = computed(() => name.value.trim().length);

const availableDevices = computed(() =>
  controllableDevicesForActions(Object.values(devicesStore.byAlias)),
);

const scenesById = computed<Record<string, Scene>>(() => {
  const out: Record<string, Scene> = {};
  for (const sc of scenesStore.scenes) {
    out[sc.id] = sc;
  }
  return out;
});

const crossMidnight = computed(
  () => hasUntil.value && isCrossMidnight(atTime.value, untilAt.value),
);

const sameAtError = computed(
  () => hasUntil.value && Boolean(atTime.value) && untilAt.value === atTime.value,
);

function cloneParams(p: Record<string, unknown> | undefined): Record<string, unknown> {
  return JSON.parse(JSON.stringify(p ?? {})) as Record<string, unknown>;
}

function makeDeviceDraft(preferOff: boolean): SceneAction {
  const preferred = props.defaultDeviceAlias
    ? devicesStore.byAlias[props.defaultDeviceAlias]
    : undefined;
  const dev =
    (preferred && availableDevices.value.some((d) => d.alias === preferred.alias)
      ? preferred
      : undefined) ?? availableDevices.value[0];
  if (!dev) return { device: '', action: '', params: {} };
  const picked = defaultActionForDevice(dev, preferOff);
  return {
    device: dev.alias,
    action: picked?.action ?? '',
    params: picked?.params ?? {},
  };
}

function hydrateTarget(
  target: ScheduleTarget,
  preferOff: boolean,
): { kind: 'device' | 'scene'; sceneId: string; deviceAction: SceneAction } {
  if ('scene' in target) {
    return {
      kind: 'scene',
      sceneId: target.scene,
      deviceAction: makeDeviceDraft(preferOff),
    };
  }
  const dt = target as ScheduleDeviceTarget;
  return {
    kind: 'device',
    sceneId: scenesStore.scenes[0]?.id ?? '',
    deviceAction: {
      device: dt.device,
      action: dt.action,
      params: cloneParams(dt.params),
    },
  };
}

const { base, conflict, reloading, reload, handleConflict } = useVersionedDraft(
  open, () => props.schedule, schedulesStore.fetchSchedules, (sched) => {
    errorMessage.value = '';
    if (!scenesStore.loaded && !scenesStore.loading) {
      void scenesStore.fetchScenes().catch(() => {});
    }

    if (sched) {
      name.value = sched.name;
      enabled.value = sched.enabled;
      days.value = [...sched.days].sort((a, b) => a - b);
      atTime.value = sched.at;

      const thenHydrated = hydrateTarget(sched.then, false);
      thenKind.value = thenHydrated.kind;
      thenSceneId.value = thenHydrated.sceneId;
      thenDeviceAction.value = thenHydrated.deviceAction;

      if (sched.until) {
        hasUntil.value = true;
        untilAt.value = sched.until.at;
        const untilHydrated = hydrateTarget(sched.until.then, true);
        untilKind.value = untilHydrated.kind;
        untilSceneId.value = untilHydrated.sceneId;
        untilDeviceAction.value = untilHydrated.deviceAction;
      } else {
        hasUntil.value = false;
        untilAt.value = '22:00';
        untilKind.value = 'device';
        untilSceneId.value = scenesStore.scenes[0]?.id ?? '';
        untilDeviceAction.value = makeDeviceDraft(true);
      }
      return;
    }

    const defaultDev = props.defaultDeviceAlias
      ? devicesStore.byAlias[props.defaultDeviceAlias]
      : undefined;
    name.value = defaultDev ? `${defaultDev.name}定时` : '';
    enabled.value = true;
    days.value = [1, 2, 3, 4, 5, 6, 7];
    atTime.value = '08:00';
    thenKind.value = 'device';
    thenSceneId.value = scenesStore.scenes[0]?.id ?? '';
    thenDeviceAction.value = makeDeviceDraft(false);

    hasUntil.value = false;
    untilAt.value = '22:00';
    untilKind.value = 'device';
    untilSceneId.value = scenesStore.scenes[0]?.id ?? '';
    untilDeviceAction.value = makeDeviceDraft(true);
  },
);

function toggleDay(day: number): void {
  errorMessage.value = '';
  if (days.value.includes(day)) {
    days.value = days.value.filter((d) => d !== day);
  } else {
    days.value = [...days.value, day].sort((a, b) => a - b);
  }
}

function setDayPreset(preset: 'all' | 'weekdays' | 'weekend'): void {
  errorMessage.value = '';
  if (preset === 'all') days.value = [1, 2, 3, 4, 5, 6, 7];
  else if (preset === 'weekdays') days.value = [1, 2, 3, 4, 5];
  else days.value = [6, 7];
}

function toggleUntil(checked: boolean): void {
  hasUntil.value = checked;
  errorMessage.value = '';
  if (checked && thenKind.value === 'device' && thenDeviceAction.value.device) {
    const dev = devicesStore.byAlias[thenDeviceAction.value.device];
    if (dev) {
      const offPick = defaultActionForDevice(dev, true);
      if (offPick) {
        untilKind.value = 'device';
        untilDeviceAction.value = {
          device: dev.alias,
          action: offPick.action,
          params: offPick.params,
        };
      }
    }
  }
}

function buildTarget(
  kind: 'device' | 'scene',
  sceneId: string,
  devAct: SceneAction,
): ScheduleTarget {
  if (kind === 'scene') {
    return { scene: sceneId };
  }
  return {
    device: devAct.device,
    action: devAct.action,
    params: cloneParams(devAct.params),
  };
}

async function submitSchedule(): Promise<void> {
  if (saving.value || conflict.value || reloading.value) return;
  const thenTarget = buildTarget(thenKind.value, thenSceneId.value, thenDeviceAction.value);
  const untilBlock = hasUntil.value
    ? {
        at: untilAt.value,
        then: buildTarget(untilKind.value, untilSceneId.value, untilDeviceAction.value),
      }
    : null;

  const validationErr = validateScheduleDraft(
    {
      name: name.value,
      days: days.value,
      at: atTime.value,
      then: thenTarget,
      until: untilBlock,
    },
    devicesStore.byAlias,
    scenesById.value,
  );
  if (validationErr) {
    errorMessage.value = validationErr;
    return;
  }

  saving.value = true;
  errorMessage.value = '';
  const payload = {
    name: name.value.trim(),
    enabled: enabled.value,
    days: [...days.value].sort((a, b) => a - b),
    at: atTime.value,
    then: thenTarget,
    until: untilBlock,
  };

  try {
    if (base.value) {
      await schedulesStore.updateSchedule(base.value.id, payload, base.value.version);
    } else {
      await schedulesStore.createSchedule(payload);
    }
    open.value = false;
  } catch (err) {
    if (base.value && handleConflict(err)) return;
    errorMessage.value = err instanceof Error ? err.message : '保存定时失败';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Dialog v-model:open="open" presentation="auto">
    <DialogBackdrop class="sheet-backdrop" />
    <DialogContent class="sheet-content" aria-labelledby="schedule-editor-title">
      <header class="sheet-header">
        <div>
          <DialogTitle id="schedule-editor-title" class="sheet-title">
            {{ isEdit ? '编辑每周定时' : '新建每周定时' }}
          </DialogTitle>
          <DialogDescription class="sheet-sub">
            按中枢时区（Asia/Kuala_Lumpur）准时执行，停机期间错过的定时不补跑
          </DialogDescription>
        </div>
        <DialogClose class="sheet-close" aria-label="关闭窗口">
          <MdiIcon :path="mdiClose" :size="20" />
        </DialogClose>
      </header>

      <form class="editor-form" novalidate @submit.prevent="submitSchedule">
        <div class="field-group">
          <div class="label-row">
            <label for="schedule-name-input" class="field-label">定时名称</label>
            <span class="char-count tabular-nums" :data-over="trimmedNameLen > 40 || undefined">
              {{ trimmedNameLen }} / 40
            </span>
          </div>
          <input
            id="schedule-name-input"
            v-model="name"
            type="text"
            class="field-input"
            autofocus
            required
            autocomplete="off"
            placeholder="例如：工作日早起开灯、夜间定时关机"
            :disabled="saving"
            @input="errorMessage = ''"
          />
        </div>

        <div class="switch-box">
          <label class="switch-label">
            <span>启用该定时</span>
            <Switch
              :checked="enabled"
              :disabled="saving"
              aria-label="启用该定时"
              class="sdk-switch"
              @checked-change="enabled = $event"
            >
              <SwitchThumb class="sdk-switch-thumb" />
            </Switch>
          </label>
        </div>

        <fieldset class="days-fieldset">
          <div class="days-head">
            <legend class="field-label">重复星期</legend>
            <div class="day-presets">
              <button type="button" class="mini-pill" :disabled="saving" @click="setDayPreset('all')">
                每天
              </button>
              <button
                type="button"
                class="mini-pill"
                :disabled="saving"
                @click="setDayPreset('weekdays')"
              >
                工作日
              </button>
              <button
                type="button"
                class="mini-pill"
                :disabled="saving"
                @click="setDayPreset('weekend')"
              >
                周末
              </button>
            </div>
          </div>
          <div class="weekday-grid" role="group" aria-label="选择星期">
            <button
              v-for="w in WEEKDAYS"
              :key="w.day"
              type="button"
              class="day-btn"
              :aria-pressed="days.includes(w.day)"
              :aria-label="w.label"
              :disabled="saving"
              @click="toggleDay(w.day)"
            >
              {{ w.short }}
            </button>
          </div>
        </fieldset>

        <section class="phase-box" aria-label="开始执行设置">
          <div class="time-row">
            <label for="schedule-at-input" class="field-label">开始时间</label>
            <input
              id="schedule-at-input"
              v-model="atTime"
              type="time"
              required
              class="time-input tabular-nums"
              :disabled="saving"
              @input="errorMessage = ''"
            />
          </div>

          <div class="target-type-row" role="group" aria-label="开始动作类型">
            <button
              type="button"
              class="mode-btn"
              :aria-pressed="thenKind === 'device'"
              :disabled="saving"
              @click="thenKind = 'device'"
            >
              设备动作
            </button>
            <button
              type="button"
              class="mode-btn"
              :aria-pressed="thenKind === 'scene'"
              :disabled="saving || !scenesStore.scenes.length"
              @click="
                thenKind = 'scene';
                if (!thenSceneId && scenesStore.scenes[0]) thenSceneId = scenesStore.scenes[0].id;
              "
            >
              执行场景
            </button>
          </div>

          <DeviceActionPicker
            v-if="thenKind === 'device'"
            v-model="thenDeviceAction"
            :devices="availableDevices"
            id-prefix="sched-then"
            :disabled="saving"
          />

          <div v-else class="field-group">
            <label for="sched-then-scene" class="picker-label">目标场景</label>
            <select
              id="sched-then-scene"
              v-model="thenSceneId"
              class="field-input"
              :disabled="saving"
            >
              <option v-for="sc in scenesStore.scenes" :key="sc.id" :value="sc.id">
                {{ sc.name }}
              </option>
            </select>
          </div>
        </section>

        <section class="phase-box" aria-label="结束时间与动作（可选）">
          <label class="switch-label">
            <span>设置结束时间与动作（区间定时）</span>
            <Switch
              :checked="hasUntil"
              :disabled="saving"
              aria-label="设置结束时间与动作"
              class="sdk-switch"
              @checked-change="toggleUntil($event)"
            >
              <SwitchThumb class="sdk-switch-thumb" />
            </Switch>
          </label>

          <template v-if="hasUntil">
            <div class="time-row">
              <label for="schedule-until-input" class="field-label">结束时间</label>
              <input
                id="schedule-until-input"
                v-model="untilAt"
                type="time"
                required
                class="time-input tabular-nums"
                :aria-invalid="sameAtError ? 'true' : 'false'"
                :disabled="saving"
                @input="errorMessage = ''"
              />
            </div>

            <p v-if="sameAtError" class="inline-warn" role="alert">
              结束时间不能与开始时间相同
            </p>
            <p v-else-if="crossMidnight" class="midnight-note">
              跨午夜：将在次日 {{ untilAt }} 执行结束动作
            </p>

            <div class="target-type-row" role="group" aria-label="结束动作类型">
              <button
                type="button"
                class="mode-btn"
                :aria-pressed="untilKind === 'device'"
                :disabled="saving"
                @click="untilKind = 'device'"
              >
                设备动作
              </button>
              <button
                type="button"
                class="mode-btn"
                :aria-pressed="untilKind === 'scene'"
                :disabled="saving || !scenesStore.scenes.length"
                @click="
                  untilKind = 'scene';
                  if (!untilSceneId && scenesStore.scenes[0]) untilSceneId = scenesStore.scenes[0].id;
                "
              >
                执行场景
              </button>
            </div>

            <DeviceActionPicker
              v-if="untilKind === 'device'"
              v-model="untilDeviceAction"
              :devices="availableDevices"
              id-prefix="sched-until"
              :disabled="saving"
            />

            <div v-else class="field-group">
              <label for="sched-until-scene" class="picker-label">结束场景</label>
              <select
                id="sched-until-scene"
                v-model="untilSceneId"
                class="field-input"
                :disabled="saving"
              >
                <option v-for="sc in scenesStore.scenes" :key="sc.id" :value="sc.id">
                  {{ sc.name }}
                </option>
              </select>
            </div>
          </template>
        </section>

        <div v-if="conflict" class="form-error" role="alert">
          {{ conflict }}
          <button type="button" class="ghost-btn" :disabled="reloading" @click="reload">
            {{ reloading ? '载入中…' : '放弃草稿并重新载入' }}
          </button>
        </div>
        <div v-if="errorMessage" class="form-error" role="alert">
          {{ errorMessage }}
        </div>

        <div class="footer-actions">
          <button type="button" class="ghost-btn" :disabled="saving" @click="open = false">
            取消
          </button>
          <button type="submit" class="save-btn" :disabled="saving || !!conflict || reloading">
            {{ saving ? '保存中…' : isEdit ? '保存定时' : '创建定时' }}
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

.picker-label {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  font-weight: 500;
}

.char-count {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.char-count[data-over] {
  color: var(--color-danger);
  font-weight: 600;
}

.field-input,
.time-input {
  min-height: max(48px, var(--touch-min));
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background-color: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-base);
  line-height: 1.25;
}

.field-input {
  width: 100%;
}

select.field-input {
  padding: 10px 36px 10px 12px;
  line-height: 1.2;
}

.switch-box,
.phase-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: 12px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
}

.switch-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: var(--touch-min);
  font-size: var(--text-sm);
  font-weight: 600;
  cursor: pointer;
}

.switch-label :deep([data-slot='switch']) {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 48px;
  height: 28px;
  padding: 3px;
  flex-shrink: 0;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out);
}

.switch-label :deep([data-slot='switch'][data-checked]) {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

.switch-label :deep([data-slot='switch-thumb']) {
  display: block;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--color-ink);
  transition:
    transform var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}

.switch-label :deep([data-slot='switch'][data-checked] [data-slot='switch-thumb']) {
  transform: translateX(20px);
  background: var(--color-accent-ink);
}

.days-fieldset {
  border: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.days-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.day-presets {
  display: flex;
  align-items: center;
  gap: 6px;
}

.mini-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  font-size: var(--text-xs);
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.weekday-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
}

.day-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.day-btn[aria-pressed='true'] {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent-ink);
  font-weight: 600;
}

.time-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.target-type-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.mode-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.mode-btn[aria-pressed='true'] {
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
  color: var(--color-accent-text);
}

.mode-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.midnight-note {
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  background: var(--color-accent-soft);
  color: var(--color-accent-text);
  font-size: var(--text-xs);
  font-weight: 600;
}

.inline-warn {
  font-size: var(--text-xs);
  color: var(--color-danger);
  font-weight: 600;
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
  padding: 0 var(--space-5);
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
.save-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

@media (prefers-reduced-motion: reduce) {
  .switch-label :deep([data-slot='switch-thumb']) {
    transition: background-color var(--duration-fast) var(--ease-out);
  }
}
</style>
