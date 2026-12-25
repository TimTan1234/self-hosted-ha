<script setup lang="ts">
import SelectRow from './SelectRow.vue';
import { computed } from 'vue';
import type {
  Device,
  EventDevice,
  SceneAutoDeviceCondition,
  SceneAutoTrigger,
} from '@/api/types';
import { useRoomsStore } from '@/stores/rooms';
import { stripDeviceNamePrefix } from '@/utils/deviceGroups';
import { formatEventType } from '@/utils/deviceMeta';
import {
  getTriggerFieldsForDevice,
  makeDefaultAutoTrigger,
  makeDefaultDeviceCondition,
  resolveFieldForLeg,
} from '@/utils/sceneAuto';

type AutoLeg = SceneAutoTrigger | SceneAutoDeviceCondition;

const props = withDefaults(
  defineProps<{
    modelValue: AutoLeg;
    devices: Device[];
    idPrefix: string;
    withFor?: boolean;
    disabled?: boolean;
    error?: string;
  }>(),
  {
    withFor: true,
    disabled: false,
    error: '',
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: AutoLeg];
}>();

const roomsStore = useRoomsStore();

const devicesByAlias = computed<Record<string, Device>>(() => {
  const map: Record<string, Device> = {};
  for (const d of props.devices) {
    map[d.alias] = d;
  }
  return map;
});

const selectedDevice = computed(() => devicesByAlias.value[props.modelValue.device]);
const isEventLeg = computed(
  () => props.modelValue.kind === 'event' || selectedDevice.value?.type === 'event',
);
const eventTypeChoices = computed<string[]>(() => {
  if (selectedDevice.value?.type !== 'event') return [];
  return (selectedDevice.value as EventDevice).event_types ?? [];
});
const fieldOptions = computed(() => getTriggerFieldsForDevice(selectedDevice.value));
const activeField = computed(() =>
  resolveFieldForLeg(
    selectedDevice.value,
    'attr' in props.modelValue ? props.modelValue.attr : null,
  ),
);

function deviceOptionLabel(dev: Device): string {
  if (dev.type === 'event') {
    const ev = dev as EventDevice;
    const parentDev = ev.parent ? devicesByAlias.value[ev.parent] : undefined;
    const baseName = parentDev?.name ?? ev.name;
    let suffix = '';
    if (ev.event_types.length === 1) {
      suffix = formatEventType(ev.event_types[0]);
    } else if (parentDev) {
      const stripped = stripDeviceNamePrefix(ev.name, parentDev.name);
      suffix = stripped !== ev.name ? formatEventType(stripped) : '';
    }
    return suffix ? `${baseName} · ${suffix}` : baseName;
  }
  const room = roomsStore.roomById(dev.room)?.name ?? dev.room;
  return room ? `${room} · ${dev.name}` : dev.name;
}

function onEventTypeChange(event: Event): void {
  const raw = (event.target as HTMLSelectElement).value;
  emit('update:modelValue', {
    device: props.modelValue.device,
    kind: 'event',
    event_type: raw || null,
  });
}

function buildDefaultForField(dev: Device | undefined, attr: string | null): AutoLeg {
  return props.withFor
    ? makeDefaultAutoTrigger(dev, attr, true)
    : makeDefaultDeviceCondition(dev, attr);
}

function onDeviceChange(event: Event): void {
  const alias = (event.target as HTMLSelectElement).value;
  const nextDev = devicesByAlias.value[alias];
  emit('update:modelValue', buildDefaultForField(nextDev, null));
}

function onAttrChange(event: Event): void {
  const raw = (event.target as HTMLSelectElement).value;
  const attr = raw || null;
  emit('update:modelValue', buildDefaultForField(selectedDevice.value, attr));
}

function onNumericKindChange(event: Event): void {
  const kind = (event.target as HTMLSelectElement).value === 'below' ? 'below' : 'above';
  const cur = props.modelValue;
  const attr = 'attr' in cur ? cur.attr : undefined;
  const val = cur.kind === 'above' || cur.kind === 'below' ? cur.value : 0;
  emit('update:modelValue', {
    device: cur.device,
    kind,
    value: val,
    ...(attr ? { attr } : {}),
    ...(props.withFor && 'for_minutes' in cur ? { for_minutes: cur.for_minutes ?? 0 } : props.withFor ? { for_minutes: 0 } : {}),
  });
}

function onStateOptionChange(event: Event): void {
  const raw = (event.target as HTMLSelectElement).value;
  let parsed: boolean | string = raw;
  if (raw === '__bool_true__') parsed = true;
  else if (raw === '__bool_false__') parsed = false;
  const cur = props.modelValue;
  const attr = 'attr' in cur ? cur.attr : undefined;
  emit('update:modelValue', {
    device: cur.device,
    kind: 'state',
    to: parsed,
    ...(attr ? { attr } : {}),
    ...(props.withFor && 'for_minutes' in cur ? { for_minutes: cur.for_minutes ?? 0 } : props.withFor ? { for_minutes: 0 } : {}),
  });
}

function onStateTextInput(event: Event): void {
  const raw = (event.target as HTMLInputElement).value;
  const cur = props.modelValue;
  const attr = 'attr' in cur ? cur.attr : undefined;
  emit('update:modelValue', {
    device: cur.device,
    kind: 'state',
    to: raw,
    ...(attr ? { attr } : {}),
    ...(props.withFor && 'for_minutes' in cur ? { for_minutes: cur.for_minutes ?? 0 } : props.withFor ? { for_minutes: 0 } : {}),
  });
}

function onNumericValueInput(event: Event): void {
  const raw = Number((event.target as HTMLInputElement).value);
  const cur = props.modelValue;
  const attr = 'attr' in cur ? cur.attr : undefined;
  const kind = cur.kind === 'below' ? 'below' : 'above';
  emit('update:modelValue', {
    device: cur.device,
    kind,
    value: Number.isFinite(raw) ? raw : 0,
    ...(attr ? { attr } : {}),
    ...(props.withFor && 'for_minutes' in cur ? { for_minutes: cur.for_minutes ?? 0 } : props.withFor ? { for_minutes: 0 } : {}),
  });
}

function onForMinutesInput(event: Event): void {
  if (!props.withFor) return;
  const raw = Number((event.target as HTMLInputElement).value);
  const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(1440, raw)) : 0;
  emit('update:modelValue', {
    ...props.modelValue,
    for_minutes: clamped,
  } as SceneAutoTrigger);
}

function encodeOptionValue(v: boolean | string): string {
  if (v === true) return '__bool_true__';
  if (v === false) return '__bool_false__';
  return v;
}

const currentStateSelectValue = computed(() => {
  if (props.modelValue.kind !== 'state') return '';
  return encodeOptionValue(props.modelValue.to);
});

const currentForMinutes = computed(() =>
  'for_minutes' in props.modelValue && typeof props.modelValue.for_minutes === 'number'
    ? props.modelValue.for_minutes
    : 0,
);
</script>

<template>
  <div class="auto-leg" :data-invalid="Boolean(error) || undefined">
    <div class="list-group">
      <SelectRow label="设备"
        :id="`${idPrefix}-device`"
        :value="modelValue.device"
        :disabled="disabled || !devices.length"
        @change="onDeviceChange"
      >
        <option v-if="!devices.length" value="">暂无设备</option>
        <option v-for="dev in devices" :key="dev.alias" :value="dev.alias">
          {{ deviceOptionLabel(dev) }}
        </option>
      </SelectRow>

      <SelectRow v-if="!isEventLeg && fieldOptions.length > 1" label="属性"
        :id="`${idPrefix}-attr`"
        :value="activeField.attr ?? ''"
        :disabled="disabled"
        @change="onAttrChange"
      >
        <option v-for="f in fieldOptions" :key="f.fieldKey" :value="f.attr ?? ''">
          {{ f.label }}
        </option>
      </SelectRow>
    </div>

    <div class="list-group">
      <template v-if="isEventLeg">
        <SelectRow label="按法"
          :id="`${idPrefix}-event-type`"
          :value="modelValue.kind === 'event' ? (modelValue.event_type ?? '') : ''"
          :disabled="disabled"
          @change="onEventTypeChange"
        >
          <option value="">任意</option>
          <option v-for="et in eventTypeChoices" :key="et" :value="et">
            {{ formatEventType(et) }}
          </option>
        </SelectRow>
      </template>

      <template v-else-if="activeField.valueKind === 'num'">
        <SelectRow label="比较"
          :id="`${idPrefix}-op`"
          :value="modelValue.kind === 'below' ? 'below' : 'above'"
          :disabled="disabled"
          @change="onNumericKindChange"
        >
          <option value="above">高于 (&gt;)</option>
          <option value="below">低于 (&lt;)</option>
        </SelectRow>

        <div class="list-row">
          <label :for="`${idPrefix}-value`">
            阈值
          </label>
          <div class="num-unit-wrap">
            <input
              :id="`${idPrefix}-value`"
              type="number"
              step="any"
              class="field tabular-nums"
              :value="modelValue.kind === 'above' || modelValue.kind === 'below' ? modelValue.value : 0"
              :disabled="disabled"
              @input="onNumericValueInput"
            />
            <span v-if="activeField.unit" class="unit-tag">{{ activeField.unit }}</span>
          </div>
        </div>
      </template>

      <template v-else>
        <div>
          <SelectRow label="状态"
            v-if="activeField.stateOptions && activeField.stateOptions.length"
            :id="`${idPrefix}-to`"
            :value="currentStateSelectValue"
            :disabled="disabled"
            @change="onStateOptionChange"
          >
            <option
              v-for="opt in activeField.stateOptions"
              :key="encodeOptionValue(opt.value)"
              :value="encodeOptionValue(opt.value)"
            >
              {{ opt.label }}
            </option>
          </SelectRow>
          <input
            v-else aria-label="状态"
            :id="`${idPrefix}-to`"
            type="text"
            maxlength="100"
            class="field"
            :value="modelValue.kind === 'state' ? String(modelValue.to ?? '') : ''"
            :disabled="disabled"
            placeholder="输入目标状态"
            @input="onStateTextInput"
          />
        </div>
      </template>

      <div v-if="withFor && !isEventLeg" class="list-row">
        <label :for="`${idPrefix}-for`">持续</label>
        <input
          :id="`${idPrefix}-for`"
          type="number"
          min="0"
          max="1440"
          step="1"
          class="field tabular-nums"
          :value="currentForMinutes"
          :disabled="disabled"
          @input="onForMinutesInput"
        />分钟
      </div>
    </div>

    <p v-if="error" class="row-error list-error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.num-unit-wrap { display: flex; align-items: center; gap: 12px; margin-left: auto; }
input[type=number] { width: 98px; margin-left: auto; }
</style>
