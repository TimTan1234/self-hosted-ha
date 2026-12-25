<script setup lang="ts">
import { useVersionedDraft } from '@/composables/useVersionedDraft';
import { computed, ref } from 'vue';
import { mdiDragVertical, mdiDeleteOutline, mdiPlus, mdiClockOutline, mdiCalendarWeekOutline, mdiTimerOutline, mdiLightningBoltOutline } from '@mdi/js';
import Sheet from '../Sheet.vue';
import SceneActionSummary from './SceneActionSummary.vue';
import SceneDeleteDialog from './SceneDeleteDialog.vue';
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
const emit = defineEmits<{ closed: [] }>();
const form = ref<HTMLFormElement>();
const deleting = ref(false);
const expanded = ref(-1);
const dragging = ref(-1);
const dropIndex = ref(-1);
function dragOver(event: PointerEvent) {
  if (dragging.value < 0) return;
  const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-action-index]');
  dropIndex.value = row ? Number(row.dataset.actionIndex) : -1;
}

function startDrag(index: number, event: PointerEvent) {
  if (event.button !== 0) return;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  dragging.value = index;
}
function drop(event: PointerEvent) {
  dragOver(event);
  if (dropIndex.value >= 0 && dragging.value >= 0) moveAction(dragging.value, dropIndex.value - dragging.value);
  dragging.value = dropIndex.value = -1;
}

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
    expanded.value = -1;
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
  expanded.value = -1;
  draftActions.value = draftActions.value.filter((_, idx) => idx !== index);
  clearErrors();
}

function moveAction(index: number, delta: number): void {
  const target = index + delta;
  if (target < 0 || target >= draftActions.value.length) return;
  if (!delta) return;
  if (expanded.value === index) expanded.value = target;
  else if (expanded.value >= Math.min(index, target) && expanded.value <= Math.max(index, target)) expanded.value -= Math.sign(delta);
  clearErrors();
  const copy = [...draftActions.value];
  const [item] = copy.splice(index, 1);
  copy.splice(target, 0, item!);
  draftActions.value = copy;
  form.value?.querySelectorAll<HTMLButtonElement>('.handle')[target]?.focus();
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
      errorMessage.value = autoErrors.general.join('；');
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
    if (base.value && handleConflict(err)) {
      form.value?.closest('.sheet-body')?.scrollTo?.(0, 0);
      return;
    }
    if (err instanceof ApiHttpError && err.status === 422 && err.detail !== undefined) {
      const parsed = parseSceneValidationErrors(err.detail);
      fieldErrors.value = parsed;
      errorMessage.value = hasParsedSceneErrors(parsed) ? parsed.general.join('；') : err.message;
    } else {
      errorMessage.value = err instanceof Error ? err.message : '保存场景失败';
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <Sheet v-model:open="open" :title="isEdit ? '编辑场景' : '新建场景'" @closed="emit('closed')">
    <div v-if="conflict" class="list-error" role="alert">
      {{ conflict }}
      <button type="button" class="list-row" :disabled="reloading" @click="reload">
        {{ reloading ? '载入中…' : '放弃草稿并重新载入' }}
      </button>
    </div>
    <form id="scene-form" ref="form" class="editor-form" novalidate @submit.prevent="submitScene">
      <input id="scene-name-input" v-model="sceneName" class="field" aria-label="场景名称" maxlength="40" placeholder="场景名称"
        required autocomplete="off" :disabled="saving" @input="errorMessage = ''" />
      <div class="icons" role="group" aria-label="场景图标">
        <button v-for="opt in SCENE_ICON_OPTIONS" :key="opt.label" type="button" class="detail-round"
          :aria-label="opt.label" :aria-pressed="resolveSceneIcon(opt.value) === resolveSceneIcon(selectedIcon)" :disabled="saving" @click="selectedIcon = opt.value">
          <MdiIcon :path="resolveSceneIcon(opt.value)" :size="24" />
        </button>
      </div>
      <section aria-label="设备动作">
        <p v-if="!availableDevices.length">暂无可用于场景的可控设备</p>
        <p v-else-if="!draftActions.length">请至少添加 1 项设备动作</p>
        <div v-for="(act, idx) in draftActions" :key="idx" class="list-group" :data-action-index="idx"
          :class="{ destination: dropIndex === idx && dragging !== idx }">
          <div class="list-row">
            <button type="button" class="handle" data-drawer-no-drag :disabled="saving"
              :aria-label="'移动第 ' + (idx + 1) + ' 项动作，使用上下方向键调整顺序'"
              @pointerdown="startDrag(idx, $event)" @pointermove="dragOver" @pointerup="drop" @pointercancel="dragging = dropIndex = -1"
              @keydown.up.prevent="moveAction(idx, -1)" @keydown.down.prevent="moveAction(idx, 1)">
              <MdiIcon :path="mdiDragVertical" />
            </button>
            <button type="button" class="list-row summary" :aria-expanded="expanded === idx" @click="expanded = expanded === idx ? -1 : idx">
              <SceneActionSummary :action="act" />
            </button>
          </div>
          <template v-if="expanded === idx">
            <DeviceActionPicker :model-value="act" :devices="availableDevices" :id-prefix="'scene-act-' + idx"
              :disabled="saving" @update:model-value="updateActionAt(idx, $event)" />
            <button type="button" class="list-row list-error" :disabled="saving" @click="removeActionAt(idx)">
              <MdiIcon :path="mdiDeleteOutline" />删除动作
            </button>
          </template>
          <p v-if="fieldErrors.actions[idx]" class="list-error" role="alert">{{ fieldErrors.actions[idx] }}</p>
        </div>
        <button type="button" class="list-row" :disabled="saving || draftActions.length >= 50 || !availableDevices.length" @click="addAction">
          <MdiIcon :path="mdiPlus" />添加动作
        </button>
      </section>
      <section class="auto-section" aria-label="自动执行">
        <div class="list-row">
          <MdiIcon :path="mdiLightningBoltOutline" />自动执行
          <Switch
            :checked="autoEnabled"
            :disabled="saving || (!autoConfigured && !allTriggerDevices.length)"
            aria-label="启用自动执行"
            class="sdk-switch list-end"
            @checked-change="toggleAutoMaster($event)"
          >
            <SwitchThumb />
          </Switch>
        </div>

        <div v-if="autoConfigured">
          <p v-if="base?.auto?.vacancy_room" class="sr-only">
            无人关灯只允许一个人体存在传感器，以及同一房间的关灯动作。传感器离线会取消本轮计时。
          </p>
          <p class="sub-label">任一条件满足时</p>

          <p v-if="fieldErrors.triggersGeneral" class="inline-field-error list-error" role="alert">
            {{ fieldErrors.triggersGeneral }}
          </p>

          <ul v-if="draftTriggers.length">
            <li
              v-for="(trig, idx) in draftTriggers"
              :key="`scene-trig-${idx}`"
            >
              <div v-if="draftTriggers.length > 1" class="action-card-head">
                <span class="sr-only">触发 #{{ idx + 1 }}</span>
                <button
                  type="button"
                  class="icon-btn list-error"
                  :disabled="saving"
                  :aria-label="`删除第 ${idx + 1} 条触发条件`"
                  @click="removeTriggerAt(idx)"
                >
                  <MdiIcon :path="mdiDeleteOutline" :size="22" />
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
          <div>
            <button
              v-if="eventTriggerDevices.length"
              type="button"
              class="list-row"
              :disabled="saving || draftTriggers.length >= MAX_AUTO_TRIGGERS"
              @click="addEventTrigger"
            >
              <MdiIcon :path="mdiPlus" :size="16" />
              <span>按钮被按下</span>
            </button>
            <button
              type="button"
              class="list-row"
              :disabled="saving || draftTriggers.length >= MAX_AUTO_TRIGGERS || !allTriggerDevices.length"
              @click="addTrigger"
            >
              <MdiIcon :path="mdiPlus" :size="16" />
              <span>添加触发条件</span>
            </button>
          </div>

          <div>
            <p class="sub-label">并且</p>

            <div>
              <label class="list-row">
                <MdiIcon :path="mdiClockOutline" />时间段
                <Switch
                  :checked="hasBetween"
                  :disabled="saving"
                  aria-label="限定时间段"
                  class="sdk-switch list-end"
                  @checked-change="toggleBetween($event)"
                >
                  <SwitchThumb />
                </Switch>
              </label>

              <div v-if="hasBetween" class="between-row">
                <label>
                  <span>从</span>
                  <input
                    id="scene-auto-between-from"
                    v-model="betweenFrom"
                    type="time"
                    class="field"
                    :disabled="saving"
                    @input="autoDirty = true; clearErrors()"
                  />
                </label>
                <label>
                  <span>至</span>
                  <input
                    id="scene-auto-between-to"
                    v-model="betweenTo"
                    type="time"
                    class="field"
                    :disabled="saving"
                    @input="autoDirty = true; clearErrors()"
                  />
                </label>
              </div>
              <p v-if="sameBetweenError" class="inline-field-error list-error" role="alert">
                开始时间与结束时间不能相同
              </p>
              <p v-else-if="crossMidnightAuto" class="sr-only">
                跨午夜时段：从当天 {{ betweenFrom }} 持续到次日 {{ betweenTo }}
              </p>
              <p v-if="!sameBetweenError && fieldErrors.between" class="inline-field-error list-error" role="alert">
                {{ fieldErrors.between }}
              </p>
            </div>

            <div>
              <label class="list-row">
                <MdiIcon :path="mdiCalendarWeekOutline" />星期
                <Switch
                  :checked="hasDays"
                  :disabled="saving"
                  aria-label="限定星期"
                  class="sdk-switch list-end"
                  @checked-change="toggleDaysEnabled($event)"
                >
                  <SwitchThumb />
                </Switch>
              </label>

              <template v-if="hasDays">
                <div class="segments">
                  <button type="button" :disabled="saving" @click="setAutoDayPreset('all')">
                    每天
                  </button>
                  <button type="button" :disabled="saving" @click="setAutoDayPreset('weekdays')">
                    工作日
                  </button>
                  <button type="button" :disabled="saving" @click="setAutoDayPreset('weekend')">
                    周末
                  </button>
                </div>
                <div class="segments" role="group" aria-label="选择自动执行星期">
                  <button
                    v-for="w in WEEKDAYS"
                    :key="`auto-day-${w.day}`"
                    type="button"

                    :aria-pressed="autoDays.includes(w.day)"
                    :aria-label="`自动执行${w.label}`"
                    :disabled="saving"
                    @click="toggleAutoDay(w.day)"
                  >
                    {{ w.short }}
                  </button>
                </div>
                <p v-if="crossMidnightAuto" class="sr-only">
                  跨午夜时段按开始当天计算星期
                </p>
              </template>
              <p v-if="fieldErrors.days" class="inline-field-error list-error" role="alert">
                {{ fieldErrors.days }}
              </p>
            </div>

            <div>
              <div>
                <button
                  type="button"
                  class="list-row"
                  :disabled="
                    saving ||
                    draftDeviceConditions.length >= MAX_AUTO_DEVICE_CONDITIONS ||
                    !conditionDevices.length
                  "
                  @click="addDeviceCondition"
                >
                  <MdiIcon :path="mdiPlus" :size="16" />
                  <span>添加设备状态</span>
                </button>
              </div>

              <ul v-if="draftDeviceConditions.length">
                <li
                  v-for="(cond, idx) in draftDeviceConditions"
                  :key="`scene-cond-dev-${idx}`"
                >
                  <div class="action-card-head">
                    <span class="sr-only">设备条件 #{{ idx + 1 }}</span>
                    <button
                      type="button"
                      class="icon-btn list-error"
                      :disabled="saving"
                      :aria-label="`删除第 ${idx + 1} 条设备条件`"
                      @click="removeDeviceConditionAt(idx)"
                    >
                      <MdiIcon :path="mdiDeleteOutline" :size="22" />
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

          <div class="list-row cooldown-row">
            <label for="scene-auto-cooldown" class="sub-label"><MdiIcon :path="mdiTimerOutline" />两次之间至少</label>
            <input
              id="scene-auto-cooldown"
              v-model.number="cooldownMinutes"
              type="number"
              min="0"
              max="1440"
              step="1"
              class="field cooldown"
              :disabled="saving"
              @input="autoDirty = true; clearErrors()"
            />分钟
          </div>
          <p v-if="fieldErrors.cooldown" class="inline-field-error list-error" role="alert">
            {{ fieldErrors.cooldown }}
          </p>

          <div v-if="base?.auto">
            <button
              type="button"
              class="list-row list-error clear-auto-btn"
              :disabled="saving"
              @click="clearAutoConfig"
            >
              <MdiIcon :path="mdiDeleteOutline" />清除自动执行配置
            </button>
          </div>
        </div>

        <p v-else-if="autoCleared" class="sr-only">
          已标记清除自动执行，保存场景后生效
        </p>
      </section>

      <button v-if="base" class="list-row list-error" type="button" :disabled="saving || !!conflict || reloading" @click="deleting = true">
        <MdiIcon :path="mdiDeleteOutline" />删除场景
      </button>
    </form>
    <SceneDeleteDialog v-if="base && deleting" :scene="base" @close="deleting = false" @deleted="deleting = open = false" />
    <template #footer>
      <p v-if="errorMessage" class="list-error" role="alert">{{ errorMessage }}</p>
      <button type="submit" form="scene-form" :disabled="saving || !!conflict || reloading">
        {{ saving ? '保存中…' : isEdit ? '保存' : '创建' }}
      </button>
    </template>
  </Sheet>
</template>

<style scoped>
.editor-form { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }
.icons { display: grid; grid-template-columns: repeat(6, 1fr); gap: 8px 0; justify-items: center; }
.icons button[aria-pressed=true] { background: var(--color-ink); color: var(--color-accent-ink); }
.handle, .icon-btn { display: grid; place-items: center; border: 0; background: none; width: 44px; height: 48px; flex: none; }
.handle { touch-action: none; cursor: grab; color: var(--ink-muted-float); margin-inline: -10px -16px; }
.handle:active { color: var(--color-ink); background: var(--glass-chip); border-radius: 24px; }
.destination { background: var(--glass-chip); border-radius: 16px; }
.summary { min-width: 0; gap: 10px; }
.summary::before { display: none; }
.sub-label { display: flex; align-items: center; gap: 16px; margin-block: 12px; color: var(--ink-muted-float); }
.action-card-head { display: flex; justify-content: flex-end; }
.between-row, .between-row label { display: flex; align-items: center; gap: 6px; min-width: 0; }
.between-row label, .between-row input { flex: 1; }
.between-row input { padding: 4px; }
.segments + .segments { margin-top: 8px; }
.segments button { padding: 0; }
.cooldown-row { gap: 8px; white-space: nowrap; }
input.cooldown { width: 86px; margin-left: auto; padding-inline: 8px; }
button:disabled { opacity: .45; }
</style>
