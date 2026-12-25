<script setup lang="ts">
import { useVersionedDraft } from '@/composables/useVersionedDraft';
import { computed, ref, watch } from 'vue';
import Sheet from '../Sheet.vue';
import SelectRow from './SelectRow.vue';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import type {
  Scene,
  SceneAction,
  ScheduleDeviceTarget,
  ScheduleTarget,
  WeeklySchedule,
} from '@/api/types';
import DeviceActionPicker from '@/components/controls/DeviceActionPicker.vue';
import { useDevicesStore } from '@/stores/devices';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import {
  controllableDevicesForActions,
  defaultActionForDevice,
  isCrossMidnight, automaticScheduleName,
  validateScheduleDraft,
  WEEKDAYS,
} from '@/utils/actionSchema';

const props = withDefaults(
  defineProps<{
    trigger?: HTMLElement;
    schedule?: WeeklySchedule | null;
    defaultDeviceAlias?: string;
  }>(),
  {
    schedule: null,
    defaultDeviceAlias: undefined,
  },
);

defineEmits<{ closed: [] }>();
const form = ref<HTMLFormElement>();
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

function automaticName(target: ScheduleTarget) {
  return automaticScheduleName(target, devicesStore.byAlias, scenesById.value);
}
const placeholder = computed(() => automaticName(buildTarget(thenKind.value, thenSceneId.value, thenDeviceAction.value)));
watch(() => scenesStore.scenes[0]?.id, first => {
  if (first) {
    thenSceneId.value ||= first;
    untilSceneId.value ||= first;
  }
});
const presets = [
  { name: '每天', days: [1, 2, 3, 4, 5, 6, 7] },
  { name: '工作日', days: [1, 2, 3, 4, 5] },
  { name: '周末', days: [6, 7] },
];
const initial = ref('');
const draft = computed(() => JSON.stringify([name.value, enabled.value, days.value, atTime.value,
  buildTarget(thenKind.value, thenSceneId.value, thenDeviceAction.value), hasUntil.value,
  hasUntil.value && [untilAt.value, buildTarget(untilKind.value, untilSceneId.value, untilDeviceAction.value)]]));

const { base, conflict, reloading, reload, handleConflict } = useVersionedDraft(
  open, () => props.schedule, schedulesStore.fetchSchedules, (sched) => {
    errorMessage.value = '';
    if (!scenesStore.loaded && !scenesStore.loading) {
      void scenesStore.fetchScenes().catch(() => {});
    }

    if (sched) {
      name.value = sched.name === automaticName(sched.then) ? '' : sched.name;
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
      initial.value = draft.value;
      return;
    }

    name.value = '';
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
  if (sameAtError.value || !days.value.length) {
    errorMessage.value = '';
    form.value?.querySelector<HTMLElement>(sameAtError.value ? '#schedule-until-input' : '.days button')?.focus();
    return;
  }
  const savedName = name.value.trim() || placeholder.value;
  const thenTarget = buildTarget(thenKind.value, thenSceneId.value, thenDeviceAction.value);
  const untilBlock = hasUntil.value
    ? {
        at: untilAt.value,
        then: buildTarget(untilKind.value, untilSceneId.value, untilDeviceAction.value),
      }
    : null;

  const validationErr = validateScheduleDraft(
    {
      name: savedName,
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
    name: savedName,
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
    if (base.value && handleConflict(err)) {
      form.value?.closest('.sheet-body')?.scrollTo?.(0, 0);
      return;
    }
    errorMessage.value = err instanceof Error ? err.message : '保存定时失败';
  } finally {
    saving.value = false;
  }
}
function chooseScene(phase: string, event: Event) {
  const target = phase === 'then' ? thenSceneId : untilSceneId;
  target.value = (event.target as HTMLSelectElement).value;
}
</script>

<template>
  <Sheet v-model:open="open" :trigger="trigger" :title="isEdit ? '编辑定时' : '新建定时'" @closed="$emit('closed')">
    <div v-if="conflict" class="list-error" role="alert">
      {{ conflict }}
      <button type="button" class="list-row" :disabled="reloading" @click="reload">放弃草稿并重新载入</button>
    </div>
    <form ref="form" id="schedule-form" aria-label="定时设置" novalidate @submit.prevent="submitSchedule">
      <div>
        <div class="times">
          <label><small v-if="hasUntil">开始</small>
            <input id="schedule-at-input" v-model="atTime" aria-label="开始时间" type="time" :disabled="saving" />
          </label>
          <label v-if="hasUntil"><small>{{ crossMidnight ? '次日结束' : '结束' }}</small>
            <input id="schedule-until-input" v-model="untilAt" aria-label="结束时间" type="time" :aria-invalid="sameAtError" :disabled="saving" />
          </label>
        </div>
        <p v-if="sameAtError" class="list-error" role="alert">结束时间不能和开始时间相同</p>
      </div>
      <div class="segments">
        <button v-for="preset in presets" :key="preset.name" type="button" :disabled="saving"
          :aria-pressed="days.join() === preset.days.join()" @click="days = preset.days; errorMessage = ''">{{ preset.name }}</button>
      </div>
      <div>
        <div class="days" role="group" aria-label="选择星期">
          <button v-for="w in WEEKDAYS" :key="w.day" type="button" :aria-pressed="days.includes(w.day)"
            :aria-label="w.label" :disabled="saving" @click="toggleDay(w.day)">{{ w.short }}</button>
        </div>
        <p v-if="!days.length" class="list-error" role="alert">至少选一天</p>
      </div>
      <div v-for="phase in ['then','until']" :key="phase">
        <label v-if="phase === 'until'" class="list-row">结束时间
          <Switch class="sdk-switch" aria-label="设置结束时间与动作" :checked="hasUntil" :disabled="saving" @checked-change="toggleUntil"><SwitchThumb /></Switch>
        </label>
        <template v-if="phase === 'then' || hasUntil">
          <div class="segments" role="group" :aria-label="phase === 'then' ? '开始动作类型' : '结束动作类型'">
            <button v-for="kind in (['device','scene'] as const)" :key="kind" type="button"
              :aria-pressed="(phase === 'then' ? thenKind : untilKind) === kind"
              :disabled="saving || (kind === 'scene' && !scenesStore.scenes.length)"
              @click="phase === 'then' ? thenKind = kind : untilKind = kind">{{ kind === 'scene' ? '场景' : '设备' }}</button>
          </div>
          <DeviceActionPicker v-if="(phase === 'then' ? thenKind : untilKind) === 'device'" :id-prefix="'sched-' + phase"
            :model-value="phase === 'then' ? thenDeviceAction : untilDeviceAction" :devices="availableDevices" :disabled="saving"
            @update:model-value="phase === 'then' ? thenDeviceAction = $event : untilDeviceAction = $event" />
          <SelectRow v-else label="场景" :id="'sched-' + phase + '-scene'" :disabled="saving"
            :value="phase === 'then' ? thenSceneId : untilSceneId"
            @change="chooseScene(phase, $event)">
            <option v-for="scene in scenesStore.scenes" :key="scene.id" :value="scene.id">{{ scene.name }}</option>
          </SelectRow>
        </template>
      </div>
      <label class="list-row">名称<input id="schedule-name-input" v-model="name" class="field" aria-label="名称" maxlength="40" :placeholder="placeholder" :disabled="saving" /></label>
    </form>
    <slot v-if="base" name="actions" :item="base" :disabled="saving || !!conflict || reloading || initial !== draft" />
    <template #footer>
      <p v-if="errorMessage" class="list-error" role="alert">{{ errorMessage }}</p>
      <button type="submit" form="schedule-form" :disabled="saving || !!conflict || reloading">{{ saving ? '保存中…' : isEdit ? '保存' : '创建' }}</button>
    </template>
  </Sheet>
</template>

<style scoped>
.times { display: flex; gap: 8px; }
.times > label { flex: 1; min-width: 0; height: 76px; border-radius: 22px; background: var(--glass-chip); display: flex; align-items: center; justify-content: center; gap: 8px; font: 400 40px/1 var(--font-digits); letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
.times:has(> :nth-child(2)) > label { font-size: 30px; flex-direction: column; gap: 7px; }
.times small { font: 500 15px/1 var(--font-sans); letter-spacing: 0; color: var(--ink-muted-float); }
.days { display: flex; justify-content: space-between; }
.days button { width: 44px; height: 44px; border: 0; border-radius: 50%; background: var(--glass-chip); color: var(--color-ink); font-size: 17px; font-weight: 500; }
.days button[aria-pressed='true'] { background: var(--color-ink); color: var(--color-accent-ink); }
form { grid-template-columns: minmax(0, 1fr); display: grid; gap: 16px; }
.times label { position: relative; }
.times small { position: absolute; top: 8px; pointer-events: none; }
.times small + input { padding-top: 22px; }
.times input { height: 100%; appearance: none; min-width: 0; width: 100%; margin: 0; padding: 0; border: 0; background: none; font: inherit; text-align: center; color: inherit; outline: none; }
.times input::-webkit-calendar-picker-indicator { display: none; }
.times input::-webkit-date-and-time-value { text-align: center; }
.times input::-webkit-datetime-edit { display: flex; justify-content: center; }
@media (max-width: 375px) {
  .times:has(> :nth-child(2)) > label { font-size: clamp(22px, 7.6vw, 28px); }
}
@media (max-width: 363px) {
  .days { flex-wrap: wrap; gap: 4px 12px; justify-content: center; max-width: 220px; margin: auto; }
}
.times label:focus-within { outline: 2px solid currentColor; outline-offset: -2px; }
.times input[aria-invalid=true] { color: var(--color-danger); }
[data-kiosk=true] .times small { font-size: 20px; }
[data-kiosk=true] .times small + input { padding-top: 28px; }
@media (max-width: 959px) and (max-height: 860px) {
  form { row-gap: 12px; }
}
.days button { padding: 0; }
[data-kiosk=true] .days button { width: 52px; height: 52px; font-size: 20px; }
#schedule-name-input { flex: 1; min-width: 0; text-align: right; }
form :deep(.list-row) { min-height: 52px; }
[data-kiosk=true] form :deep(.list-row) { min-height: 64px; }
form > div > label.list-row { justify-content: space-between; }
.list-row + .segments { margin-top: 6px; }
.list-error { margin-block: 8px; }
</style>
