<script setup lang="ts">
import { useVersionedDraft } from '@/composables/useVersionedDraft';
import { computed, ref } from 'vue';
import { mdiArrowDown, mdiArrowUp, mdiClose, mdiDeleteOutline, mdiPlus } from '@mdi/js';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@ui-sdk/vue/dialog';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import { ApiHttpError } from '@/api/http';
import type {
  Scene,
  SceneAction,
  SceneAutoConfig,
  SceneAutoDeviceCondition,
  SceneAutoTrigger,
  SceneUpsertPayload,
} from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import DeviceActionPicker from '@/components/controls/DeviceActionPicker.vue';
import SceneAutoLegRow from '@/components/controls/SceneAutoLegRow.vue';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import {
  controllableDevicesForActions,
  defaultActionForDevice,
  SCENE_ICON_OPTIONS,
  validateSceneDraft,
  WEEKDAYS,
} from '@/utils/actionSchema';
import { resolveSceneIcon } from '@/utils/deviceMeta';
import {
  emptyParsedSceneErrors,
  hasParsedSceneErrors,
  isCrossMidnightWindow,
  makeDefaultAutoTrigger,
  makeDefaultDeviceCondition,
  MAX_AUTO_DEVICE_CONDITIONS,
  MAX_AUTO_TRIGGERS,
  parseSceneValidationErrors,
  pickDefaultTriggerDevice,
  validateSceneAutoDraft,
  type ParsedSceneErrors,
} from '@/utils/sceneAuto';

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
const autoConfigured = ref(false);
const autoEnabled = ref(false);
const autoDirty = ref(false);
const autoCleared = ref(false);
const draftTriggers = ref<SceneAutoTrigger[]>([]);
const hasBetween = ref(false);
const betweenFrom = ref('10:00');
const betweenTo = ref('22:00');
const hasDays = ref(false);
const autoDays = ref<number[]>([1, 2, 3, 4, 5, 6, 7]);
const draftDeviceConditions = ref<SceneAutoDeviceCondition[]>([]);
const cooldownMinutes = ref<number>(5);
const fieldErrors = ref<ParsedSceneErrors>(emptyParsedSceneErrors());
const errorMessage = ref('');
const saving = ref(false);

const isEdit = computed(() => Boolean(props.scene));
const trimmedNameLen = computed(() => sceneName.value.trim().length);

const availableDevices = computed(() =>
  controllableDevicesForActions(Object.values(devicesStore.byAlias)),
);
const allTriggerDevices = computed(() => Object.values(devicesStore.byAlias));
const eventTriggerDevices = computed(() =>
  allTriggerDevices.value.filter((d) => d.type === 'event'),
);
const conditionDevices = computed(() =>
  allTriggerDevices.value.filter((d) => d.type !== 'event'),
);
const crossMidnightAuto = computed(
  () =>
    hasBetween.value &&
    isCrossMidnightWindow({ from: betweenFrom.value, to: betweenTo.value }),
);
const sameBetweenError = computed(
  () => hasBetween.value && Boolean(betweenFrom.value) && betweenFrom.value === betweenTo.value,
);

function cloneActions(actions: SceneAction[]): SceneAction[] {
  return actions.map((a) => ({
    device: a.device,
    action: a.action,
    params: JSON.parse(JSON.stringify(a.params ?? {})) as Record<string, unknown>,
  }));
}

function cloneTriggers(triggers: SceneAutoTrigger[]): SceneAutoTrigger[] {
  return triggers.map((t) => ({ ...t }));
}

function cloneDeviceConditions(
  conds: SceneAutoDeviceCondition[],
): SceneAutoDeviceCondition[] {
  return conds.map((c) => ({ ...c }));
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

function clearErrors(): void {
  if (errorMessage.value) errorMessage.value = '';
  fieldErrors.value = emptyParsedSceneErrors();
}

function hydrateAuto(auto: SceneAutoConfig | null | undefined): void {
  autoDirty.value = false;
  autoCleared.value = false;
  if (!auto) {
    autoConfigured.value = false;
    autoEnabled.value = false;
    draftTriggers.value = [];
    hasBetween.value = false;
    betweenFrom.value = '10:00';
    betweenTo.value = '22:00';
    hasDays.value = false;
    autoDays.value = [1, 2, 3, 4, 5, 6, 7];
    draftDeviceConditions.value = [];
    cooldownMinutes.value = 5;
    return;
  }

  autoConfigured.value = true;
  autoEnabled.value = Boolean(auto.enabled);
  draftTriggers.value = cloneTriggers(auto.triggers ?? []);
  const between = auto.conditions?.between;
  if (between) {
    hasBetween.value = true;
    betweenFrom.value = between.from;
    betweenTo.value = between.to;
  } else {
    hasBetween.value = false;
    betweenFrom.value = '10:00';
    betweenTo.value = '22:00';
  }
  const days = auto.conditions?.days;
  if (Array.isArray(days) && days.length > 0) {
    hasDays.value = true;
    autoDays.value = [...days].sort((a, b) => a - b);
  } else {
    hasDays.value = false;
    autoDays.value = [1, 2, 3, 4, 5, 6, 7];
  }
  draftDeviceConditions.value = cloneDeviceConditions(auto.conditions?.devices ?? []);
  cooldownMinutes.value =
    typeof auto.cooldown_minutes === 'number' && Number.isFinite(auto.cooldown_minutes)
      ? auto.cooldown_minutes
      : 5;
}

const { base, conflict, reloading, reload, handleConflict } = useVersionedDraft(
  open, () => props.scene, scenesStore.fetchScenes, (sc) => {
    clearErrors();
    if (sc) {
      sceneName.value = sc.name;
      selectedIcon.value = sc.icon ?? null;
      draftActions.value = cloneActions(sc.actions);
      hydrateAuto(sc.auto);
    } else {
      sceneName.value = '';
      selectedIcon.value = null;
      draftActions.value = availableDevices.value.length ? [makeDefaultAction()] : [];
      hydrateAuto(null);
    }
  },
);

function addAction(): void {
  if (draftActions.value.length >= 50) return;
  draftActions.value = [...draftActions.value, makeDefaultAction()];
  clearErrors();
}

function updateActionAt(index: number, next: SceneAction): void {
  const copy = [...draftActions.value];
  copy[index] = next;
  draftActions.value = copy;
  clearErrors();
}

function removeActionAt(index: number): void {
  draftActions.value = draftActions.value.filter((_, idx) => idx !== index);
  clearErrors();
}

function moveAction(index: number, delta: -1 | 1): void {
  const target = index + delta;
  if (target < 0 || target >= draftActions.value.length) return;
  const copy = [...draftActions.value];
  const [item] = copy.splice(index, 1);
  copy.splice(target, 0, item!);
  draftActions.value = copy;
}

function toggleAutoMaster(checked: boolean): void {
  clearErrors();
  if (checked) {
    autoDirty.value = true;
    autoCleared.value = false;
    autoConfigured.value = true;
    autoEnabled.value = true;
    if (draftTriggers.value.length === 0) {
      const dev = pickDefaultTriggerDevice(allTriggerDevices.value);
      if (dev) {
        draftTriggers.value = [makeDefaultAutoTrigger(dev, null, true)];
      }
    }
    return;
  }

  autoEnabled.value = false;
  if (base.value?.auto) {
    autoDirty.value = true;
  } else {
    autoConfigured.value = false;
    autoDirty.value = false;
    draftTriggers.value = [];
    draftDeviceConditions.value = [];
    hasBetween.value = false;
    hasDays.value = false;
  }
}

function clearAutoConfig(): void {
  clearErrors();
  autoDirty.value = true;
  autoCleared.value = true;
  autoConfigured.value = false;
  autoEnabled.value = false;
  draftTriggers.value = [];
  hasBetween.value = false;
  hasDays.value = false;
  draftDeviceConditions.value = [];
  cooldownMinutes.value = 5;
}

function addTrigger(): void {
  if (draftTriggers.value.length >= MAX_AUTO_TRIGGERS) return;
  const dev = pickDefaultTriggerDevice(allTriggerDevices.value);
  if (!dev) return;
  autoDirty.value = true;
  autoCleared.value = false;
  autoConfigured.value = true;
  draftTriggers.value = [...draftTriggers.value, makeDefaultAutoTrigger(dev, null, true)];
  clearErrors();
}

function addEventTrigger(): void {
  if (draftTriggers.value.length >= MAX_AUTO_TRIGGERS) return;
  const dev = eventTriggerDevices.value[0];
  if (!dev) return;
  autoDirty.value = true;
  autoCleared.value = false;
  autoConfigured.value = true;
  draftTriggers.value = [...draftTriggers.value, makeDefaultAutoTrigger(dev, null, false)];
  clearErrors();
}

function updateTriggerAt(index: number, next: SceneAutoTrigger): void {
  autoDirty.value = true;
  const copy = [...draftTriggers.value];
  copy[index] = next;
  draftTriggers.value = copy;
  clearErrors();
}

function removeTriggerAt(index: number): void {
  autoDirty.value = true;
  draftTriggers.value = draftTriggers.value.filter((_, idx) => idx !== index);
  clearErrors();
}

function toggleBetween(checked: boolean): void {
  autoDirty.value = true;
  hasBetween.value = checked;
  clearErrors();
}

function toggleDaysEnabled(checked: boolean): void {
  autoDirty.value = true;
  hasDays.value = checked;
  if (checked && autoDays.value.length === 0) {
    autoDays.value = [1, 2, 3, 4, 5, 6, 7];
  }
  clearErrors();
}

function toggleAutoDay(day: number): void {
  autoDirty.value = true;
  clearErrors();
  if (autoDays.value.includes(day)) {
    autoDays.value = autoDays.value.filter((d) => d !== day);
  } else {
    autoDays.value = [...autoDays.value, day].sort((a, b) => a - b);
  }
}

function setAutoDayPreset(preset: 'all' | 'weekdays' | 'weekend'): void {
  autoDirty.value = true;
  clearErrors();
  if (preset === 'all') autoDays.value = [1, 2, 3, 4, 5, 6, 7];
  else if (preset === 'weekdays') autoDays.value = [1, 2, 3, 4, 5];
  else autoDays.value = [6, 7];
}

function addDeviceCondition(): void {
  if (draftDeviceConditions.value.length >= MAX_AUTO_DEVICE_CONDITIONS) return;
  const dev = pickDefaultTriggerDevice(conditionDevices.value);
  if (!dev) return;
  autoDirty.value = true;
  draftDeviceConditions.value = [
    ...draftDeviceConditions.value,
    makeDefaultDeviceCondition(dev, null),
  ];
  clearErrors();
}

function updateDeviceConditionAt(index: number, next: SceneAutoDeviceCondition): void {
  autoDirty.value = true;
  const copy = [...draftDeviceConditions.value];
  copy[index] = next;
  draftDeviceConditions.value = copy;
  clearErrors();
}

function removeDeviceConditionAt(index: number): void {
  autoDirty.value = true;
  draftDeviceConditions.value = draftDeviceConditions.value.filter((_, idx) => idx !== index);
  clearErrors();
}

function buildAutoPayload(): SceneAutoConfig {
  const conditions: NonNullable<SceneAutoConfig['conditions']> = {};
  if (hasBetween.value) {
    conditions.between = { from: betweenFrom.value, to: betweenTo.value };
  }
  if (hasDays.value) {
    conditions.days = [...autoDays.value].sort((a, b) => a - b);
  }
  if (draftDeviceConditions.value.length > 0) {
    conditions.devices = cloneDeviceConditions(draftDeviceConditions.value);
  }
  return {
    enabled: autoEnabled.value,
    ...(base.value?.auto?.vacancy_room ? { vacancy_room: base.value.auto.vacancy_room } : {}),
    triggers: cloneTriggers(draftTriggers.value),
    conditions,
    cooldown_minutes:
      Number.isFinite(cooldownMinutes.value) ? Number(cooldownMinutes.value) : 5,
  };
}

async function submitScene(): Promise<void> {
  if (saving.value || conflict.value || reloading.value) return;
  clearErrors();

  const validationErr = validateSceneDraft(
    { name: sceneName.value, actions: draftActions.value },
    devicesStore.byAlias,
  );
  if (validationErr) {
    errorMessage.value = validationErr;
    return;
  }

  const payload: SceneUpsertPayload = {
    name: sceneName.value.trim(),
    icon: selectedIcon.value,
    actions: cloneActions(draftActions.value),
  };

  if (base.value && !autoDirty.value) {
    // Omit auto key so existing backend auto config, hold & cooldown stay intact
  } else if (autoCleared.value || (!autoConfigured.value && base.value?.auto)) {
    payload.auto = null;
  } else if (autoConfigured.value) {
    const builtAuto = buildAutoPayload();
    const autoErrors = validateSceneAutoDraft(builtAuto, devicesStore.byAlias);
    if (hasParsedSceneErrors(autoErrors)) {
      fieldErrors.value = autoErrors;
      errorMessage.value = autoErrors.rawSummary || '请检查自动触发配置';
      return;
    }
    payload.auto = builtAuto;
  }

  saving.value = true;
  try {
    if (base.value) {
      await scenesStore.updateScene(base.value.id, payload, base.value.version);
    } else {
      await scenesStore.createScene(payload);
    }
    open.value = false;
  } catch (err) {
    if (base.value && handleConflict(err)) return;
    if (err instanceof ApiHttpError && err.status === 422 && err.detail !== undefined) {
      const parsed = parseSceneValidationErrors(err.detail);
      fieldErrors.value = parsed;
      errorMessage.value = parsed.rawSummary || err.message;
    } else {
      errorMessage.value = err instanceof Error ? err.message : '保存场景失败';
    }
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
              <p v-if="fieldErrors.actions[idx]" class="inline-field-error" role="alert">
                {{ fieldErrors.actions[idx] }}
              </p>
            </li>
          </ul>
        </section>

        <section class="auto-section" aria-labelledby="scene-auto-heading">
          <div class="auto-head-row">
            <div class="auto-head-copy">
              <h2 id="scene-auto-heading" class="field-label" style="margin: 0">自动触发</h2>
              <p class="auto-sub-hint" v-if="!base?.auto?.vacancy_room">满足任意条件即可自动执行本场景，不会出现在自动化页</p>
            </div>
            <Switch
              :checked="autoEnabled"
              :disabled="saving || (!autoConfigured && !allTriggerDevices.length)"
              aria-label="启用自动触发"
              class="sdk-switch"
              @checked-change="toggleAutoMaster($event)"
            >
              <SwitchThumb class="sdk-switch-thumb" />
            </Switch>
          </div>

          <div v-if="autoConfigured" class="auto-body">
            <p v-if="base?.auto?.vacancy_room" class="auto-sub-hint">
              无人关灯只允许一个人体存在传感器，以及同一房间的关灯动作。传感器离线会取消本轮计时。
            </p>
            <div class="auto-subhead">
              <span class="sub-label">触发条件（满足任一，{{ draftTriggers.length }} / {{ MAX_AUTO_TRIGGERS }}）</span>
              <div class="trigger-add-btns">
                <button
                  v-if="eventTriggerDevices.length"
                  type="button"
                  class="add-action-btn"
                  :disabled="saving || draftTriggers.length >= MAX_AUTO_TRIGGERS"
                  @click="addEventTrigger"
                >
                  <MdiIcon :path="mdiPlus" :size="16" />
                  <span>按钮被按下</span>
                </button>
                <button
                  type="button"
                  class="add-action-btn"
                  :disabled="saving || draftTriggers.length >= MAX_AUTO_TRIGGERS || !allTriggerDevices.length"
                  @click="addTrigger"
                >
                  <MdiIcon :path="mdiPlus" :size="16" />
                  <span>添加触发条件</span>
                </button>
              </div>
            </div>

            <p v-if="fieldErrors.triggersGeneral" class="inline-field-error" role="alert">
              {{ fieldErrors.triggersGeneral }}
            </p>

            <ul v-if="draftTriggers.length" class="action-rows">
              <li
                v-for="(trig, idx) in draftTriggers"
                :key="`scene-trig-${idx}`"
                class="action-card auto-card"
              >
                <div class="action-card-head">
                  <span class="action-index tabular-nums">触发 #{{ idx + 1 }}</span>
                  <button
                    type="button"
                    class="icon-btn danger"
                    :disabled="saving || draftTriggers.length <= 1"
                    :aria-label="`删除第 ${idx + 1} 条触发条件`"
                    @click="removeTriggerAt(idx)"
                  >
                    <MdiIcon :path="mdiDeleteOutline" :size="16" />
                  </button>
                </div>

                <SceneAutoLegRow
                  :model-value="trig"
                  :devices="allTriggerDevices"
                  :id-prefix="`scene-auto-trig-${idx}`"
                  :with-for="true"
                  :disabled="saving"
                  :error="fieldErrors.triggers[idx]"
                  @update:model-value="updateTriggerAt(idx, $event as SceneAutoTrigger)"
                />
              </li>
            </ul>

            <div class="conditions-box">
              <p class="sub-label">限制条件（全部满足才执行，可选）</p>

              <div class="cond-block">
                <label class="switch-inline">
                  <span>限定时间段</span>
                  <Switch
                    :checked="hasBetween"
                    :disabled="saving"
                    aria-label="限定时间段"
                    class="sdk-switch"
                    @checked-change="toggleBetween($event)"
                  >
                    <SwitchThumb class="sdk-switch-thumb" />
                  </Switch>
                </label>

                <div v-if="hasBetween" class="between-row">
                  <label class="time-pair">
                    <span>从</span>
                    <input
                      id="scene-auto-between-from"
                      v-model="betweenFrom"
                      type="time"
                      class="time-input tabular-nums"
                      :disabled="saving"
                      @input="autoDirty = true; clearErrors()"
                    />
                  </label>
                  <label class="time-pair">
                    <span>至</span>
                    <input
                      id="scene-auto-between-to"
                      v-model="betweenTo"
                      type="time"
                      class="time-input tabular-nums"
                      :disabled="saving"
                      @input="autoDirty = true; clearErrors()"
                    />
                  </label>
                </div>
                <p v-if="sameBetweenError" class="inline-field-error" role="alert">
                  开始时间与结束时间不能相同
                </p>
                <p v-else-if="crossMidnightAuto" class="auto-sub-hint">
                  跨午夜时段：从当天 {{ betweenFrom }} 持续到次日 {{ betweenTo }}
                </p>
                <p v-if="fieldErrors.between" class="inline-field-error" role="alert">
                  {{ fieldErrors.between }}
                </p>
              </div>

              <div class="cond-block">
                <label class="switch-inline">
                  <span>限定星期</span>
                  <Switch
                    :checked="hasDays"
                    :disabled="saving"
                    aria-label="限定星期"
                    class="sdk-switch"
                    @checked-change="toggleDaysEnabled($event)"
                  >
                    <SwitchThumb class="sdk-switch-thumb" />
                  </Switch>
                </label>

                <template v-if="hasDays">
                  <div class="day-presets">
                    <button type="button" class="mini-pill" :disabled="saving" @click="setAutoDayPreset('all')">
                      每天
                    </button>
                    <button type="button" class="mini-pill" :disabled="saving" @click="setAutoDayPreset('weekdays')">
                      工作日
                    </button>
                    <button type="button" class="mini-pill" :disabled="saving" @click="setAutoDayPreset('weekend')">
                      周末
                    </button>
                  </div>
                  <div class="weekday-grid" role="group" aria-label="选择自动触发星期">
                    <button
                      v-for="w in WEEKDAYS"
                      :key="`auto-day-${w.day}`"
                      type="button"
                      class="day-btn"
                      :aria-pressed="autoDays.includes(w.day)"
                      :aria-label="`自动触发${w.label}`"
                      :disabled="saving"
                      @click="toggleAutoDay(w.day)"
                    >
                      {{ w.short }}
                    </button>
                  </div>
                  <p v-if="crossMidnightAuto" class="auto-sub-hint">
                    跨午夜时段按开始当天计算星期
                  </p>
                </template>
                <p v-if="fieldErrors.days" class="inline-field-error" role="alert">
                  {{ fieldErrors.days }}
                </p>
              </div>

              <div class="cond-block">
                <div class="auto-subhead">
                  <span class="sub-label">其他设备状态（{{ draftDeviceConditions.length }} / {{ MAX_AUTO_DEVICE_CONDITIONS }}）</span>
                  <button
                    type="button"
                    class="add-action-btn"
                    :disabled="
                      saving ||
                      draftDeviceConditions.length >= MAX_AUTO_DEVICE_CONDITIONS ||
                      !conditionDevices.length
                    "
                    @click="addDeviceCondition"
                  >
                    <MdiIcon :path="mdiPlus" :size="16" />
                    <span>添加条件</span>
                  </button>
                </div>

                <ul v-if="draftDeviceConditions.length" class="action-rows">
                  <li
                    v-for="(cond, idx) in draftDeviceConditions"
                    :key="`scene-cond-dev-${idx}`"
                    class="action-card auto-card"
                  >
                    <div class="action-card-head">
                      <span class="action-index tabular-nums">设备条件 #{{ idx + 1 }}</span>
                      <button
                        type="button"
                        class="icon-btn danger"
                        :disabled="saving"
                        :aria-label="`删除第 ${idx + 1} 条设备条件`"
                        @click="removeDeviceConditionAt(idx)"
                      >
                        <MdiIcon :path="mdiDeleteOutline" :size="16" />
                      </button>
                    </div>

                    <SceneAutoLegRow
                      :model-value="cond"
                      :devices="conditionDevices"
                      :id-prefix="`scene-auto-cond-${idx}`"
                      :with-for="false"
                      :disabled="saving"
                      :error="fieldErrors.deviceConditions[idx]"
                      @update:model-value="
                        updateDeviceConditionAt(idx, $event as SceneAutoDeviceCondition)
                      "
                    />
                  </li>
                </ul>
              </div>
            </div>

            <div class="cooldown-row">
              <label for="scene-auto-cooldown" class="sub-label">冷却时间（分钟）</label>
              <input
                id="scene-auto-cooldown"
                v-model.number="cooldownMinutes"
                type="number"
                min="0"
                max="1440"
                step="1"
                class="cooldown-input tabular-nums"
                :disabled="saving"
                @input="autoDirty = true; clearErrors()"
              />
            </div>
            <p v-if="fieldErrors.cooldown" class="inline-field-error" role="alert">
              {{ fieldErrors.cooldown }}
            </p>

            <div v-if="base?.auto" class="auto-clear-row">
              <button
                type="button"
                class="clear-auto-btn"
                :disabled="saving"
                @click="clearAutoConfig"
              >
                清除自动触发配置
              </button>
            </div>
          </div>

          <p v-else-if="autoCleared" class="auto-cleared-hint">
            已标记清除自动触发，保存场景后生效
          </p>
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
  font-size: var(--text-base);
  line-height: 1.25;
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
  justify-content: center;
  gap: 6px;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
  font-size: var(--text-xs);
  font-weight: 500;
  line-height: 1.2;
}

.icon-pill > span {
  text-box: trim-both cap alphabetic;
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
  justify-content: center;
  gap: 4px;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
}

.add-action-btn > span {
  text-box: trim-both cap alphabetic;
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

.auto-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-bg-subtle);
}

.auto-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.auto-head-copy {
  min-width: 0;
}

.auto-sub-hint {
  margin-top: 2px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.auto-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-2);
  border-top: 1px solid var(--color-border);
}

.auto-subhead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.sub-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--color-ink);
}

.auto-card {
  background: var(--color-surface);
}

.conditions-box {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}

.cond-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.switch-inline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: var(--touch-min);
  font-size: var(--text-xs);
  font-weight: 600;
  cursor: pointer;
}

:deep([data-slot='switch']) {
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

:deep([data-slot='switch'][data-checked]) {
  background: var(--color-accent);
  border-color: var(--color-accent);
}

:deep([data-slot='switch-thumb']) {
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

:deep([data-slot='switch'][data-checked] [data-slot='switch-thumb']) {
  transform: translateX(20px);
  background: var(--color-accent-ink);
}

.between-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.time-pair {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
}

.time-input,
.cooldown-input {
  min-height: max(44px, var(--touch-min));
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background: var(--color-bg-subtle);
  color: var(--color-ink);
  font-size: var(--text-base);
  line-height: 1.25;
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
  font-size: var(--text-xs);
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

.cooldown-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.cooldown-input {
  width: 110px;
}

.auto-clear-row {
  display: flex;
  justify-content: flex-end;
}

.clear-auto-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border-control);
  background: var(--color-surface);
  color: var(--color-danger);
  font-size: var(--text-xs);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.auto-cleared-hint {
  font-size: var(--text-xs);
  color: var(--color-warn);
}

.inline-field-error {
  font-size: var(--text-xs);
  color: var(--color-danger);
  font-weight: 600;
  overflow-wrap: anywhere;
}
</style>
