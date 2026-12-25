<script setup lang="ts">
import SelectRow from './SelectRow.vue';
import { Switch, SwitchThumb } from '@ui-sdk/vue/switch';
import { computed } from 'vue';
import type {
  ClimateDevice,
  Device,
  EVChargerDevice,
  FanDevice,
  LightDevice,
  SceneAction,
} from '@/api/types';
import {
  actionLabel,
  allowedActionsForDevice,
  defaultActionForDevice,
  defaultParamsForAction,
  lightSupportsColorTemp,
  lightSupportsDimming,
} from '@/utils/actionSchema';
import {
  formatFanMode,
  formatPresetMode,
  formatHvacMode,
  resolveColorTempRange,
  resolveTempRange,
} from '@/utils/deviceMeta';

const props = withDefaults(
  defineProps<{
    modelValue: SceneAction;
    devices: Device[];
    idPrefix: string;
    disabled?: boolean;
  }>(),
  {
    disabled: false,
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: SceneAction];
}>();

const devicesByAlias = computed(() => {
  const map: Record<string, Device> = {};
  for (const d of props.devices) {
    map[d.alias] = d;
  }
  return map;
});

const selectedDevice = computed(() => devicesByAlias.value[props.modelValue.device]);

const availableActions = computed(() =>
  selectedDevice.value ? allowedActionsForDevice(selectedDevice.value) : [],
);

const missingDeviceSelected = computed(
  () => Boolean(props.modelValue.device) && !selectedDevice.value,
);

const unsupportedActionSelected = computed(
  () =>
    Boolean(props.modelValue.action) &&
    Boolean(selectedDevice.value) &&
    !availableActions.value.includes(props.modelValue.action),
);

const currentParams = computed(() => props.modelValue.params ?? {});

const supportsLightBriOn = computed(
  () => selectedDevice.value !== undefined && lightSupportsDimming(selectedDevice.value),
);
const supportsLightCtOn = computed(
  () => selectedDevice.value !== undefined && lightSupportsColorTemp(selectedDevice.value),
);
const lightCtRange = computed<[number, number]>(() =>
  selectedDevice.value?.type === 'light'
    ? resolveColorTempRange(selectedDevice.value as LightDevice)
    : [2000, 6500],
);

const climateTempRange = computed<[number, number]>(() =>
  selectedDevice.value?.type === 'climate'
    ? resolveTempRange(selectedDevice.value as ClimateDevice)
    : [16, 30],
);

const climateModes = computed(() =>
  selectedDevice.value?.type === 'climate'
    ? (selectedDevice.value as ClimateDevice).modes
    : [],
);

const climateFanModes = computed(() =>
  selectedDevice.value?.type === 'climate'
    ? (selectedDevice.value as ClimateDevice).fan_modes
    : [],
);

const fanPresets = computed(() =>
  selectedDevice.value?.type === 'fan'
    ? (selectedDevice.value as FanDevice).preset_modes
    : [],
);

const fanStep = computed(() => {
  if (selectedDevice.value?.type !== 'fan') return 1;
  const s = (selectedDevice.value as FanDevice).percentage_step;
  return typeof s === 'number' && Number.isInteger(s) && s > 0 && 100 % s === 0 ? s : 1;
});

const chargerCurrentChoices = computed(() => {
  const presets = [6, 8, 10, 13, 16, 20, 24, 32];
  const limit =
    selectedDevice.value?.type === 'ev_charger'
      ? (selectedDevice.value as EVChargerDevice).current_limit_a
      : null;
  return typeof limit === 'number' && limit >= 1
    ? presets.filter((a) => a <= limit)
    : presets;
});

function updateDevice(alias: string): void {
  const dev = devicesByAlias.value[alias];
  if (!dev) {
    emit('update:modelValue', { device: alias, action: '', params: {} });
    return;
  }
  const picked = defaultActionForDevice(dev);
  emit('update:modelValue', {
    device: alias,
    action: picked?.action ?? '',
    params: picked?.params ?? {},
  });
}

function updateAction(action: string): void {
  const dev = selectedDevice.value;
  emit('update:modelValue', {
    device: props.modelValue.device,
    action,
    params: dev ? defaultParamsForAction(dev, action) : {},
  });
}

function setParam(key: string, value: unknown): void {
  const next = { ...currentParams.value };
  if (value === undefined) {
    delete next[key];
  } else {
    next[key] = value;
  }
  emit('update:modelValue', {
    device: props.modelValue.device,
    action: props.modelValue.action,
    params: next,
  });
}

function parseNum(raw: string, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}
</script>

<template>
  <div class="action-picker">
    <div class="picker-row">
      <SelectRow label="设备"
        :id="`${idPrefix}-device`"
        :value="modelValue.device"
        :disabled="disabled"
        @change="updateDevice(($event.target as HTMLSelectElement).value)"
      >
        <option v-if="!modelValue.device" value="" disabled>选择设备</option>
        <option v-if="missingDeviceSelected" :value="modelValue.device">
          未知设备 ({{ modelValue.device }})
        </option>
        <option v-for="dev in devices" :key="dev.alias" :value="dev.alias">
          {{ dev.name }}
        </option>
      </SelectRow>

      <SelectRow label="动作"
        :id="`${idPrefix}-action`"
        :value="modelValue.action"
        :disabled="disabled || !selectedDevice"
        @change="updateAction(($event.target as HTMLSelectElement).value)"
      >
        <option v-if="!modelValue.action" value="" disabled>选择动作</option>
        <option v-if="unsupportedActionSelected" :value="modelValue.action">
          {{ actionLabel(modelValue.action, selectedDevice?.type) }}（不可用）
        </option>
        <option v-for="act in availableActions" :key="act" :value="act">
          {{ actionLabel(act, selectedDevice?.type) }}
        </option>
      </SelectRow>
    </div>

    <div
      v-if="selectedDevice?.type === 'light' && modelValue.action === 'turn_on' && (supportsLightBriOn || supportsLightCtOn)"
      class="param-row"
    >
      <div v-if="supportsLightBriOn" class="list-row">
        <span>亮度 %</span>
        <input
          v-if="currentParams.brightness !== undefined"
          :id="`${idPrefix}-turnon-bri`"
          aria-label="开启亮度百分比"
          type="number" inputmode="numeric"
          min="0"
          max="100"
          step="1"
          :value="Number(currentParams.brightness)"
          :disabled="disabled"
          @input="
            setParam(
              'brightness',
              Math.round(parseNum(($event.target as HTMLInputElement).value, 80)),
            )
          "
        />
        <Switch class="sdk-switch" aria-label="指定亮度 (%)"
          :checked="currentParams.brightness !== undefined"
          :disabled="disabled"
          @checked-change="setParam('brightness', $event ? 80 : undefined)"><SwitchThumb /></Switch>
      </div>

      <div v-if="supportsLightCtOn" class="list-row">
        <span>色温 K</span>
        <input
          v-if="currentParams.color_temp_k !== undefined"
          :id="`${idPrefix}-turnon-ct`"
          aria-label="开启色温"
          type="number" inputmode="numeric"
          :min="lightCtRange[0]"
          :max="lightCtRange[1]"
          step="100"
          :value="Number(currentParams.color_temp_k)"
          :disabled="disabled"
          @input="
            setParam(
              'color_temp_k',
              Math.round(parseNum(($event.target as HTMLInputElement).value, 4000)),
            )
          "
        />
        <Switch class="sdk-switch" aria-label="指定色温 (K)"
          :checked="currentParams.color_temp_k !== undefined"
          :disabled="disabled"
          @checked-change="
            setParam(
              'color_temp_k',
              $event
                ? Math.max(lightCtRange[0], Math.min(lightCtRange[1], 4000))
                : undefined,
            )
          "><SwitchThumb /></Switch>
      </div>
    </div>

    <div v-else-if="modelValue.action === 'set_brightness'" class="param-row">
      <div class="list-row">
        <label :for="`${idPrefix}-bri`">亮度 %</label>
        <input
          :id="`${idPrefix}-bri`"
          type="number" inputmode="numeric"
          min="0"
          max="100"
          step="1"
          :value="Number(currentParams.brightness ?? 80)"
          :disabled="disabled"
          @input="
            setParam(
              'brightness',
              Math.round(parseNum(($event.target as HTMLInputElement).value, 80)),
            )
          "
        />
      </div>
    </div>

    <div v-else-if="modelValue.action === 'set_color_temp'" class="param-row">
      <div class="list-row">
        <label :for="`${idPrefix}-ct`">色温 K</label>
        <input
          :id="`${idPrefix}-ct`"
          type="number" inputmode="numeric"
          :min="lightCtRange[0]"
          :max="lightCtRange[1]"
          step="100"
          :value="Number(currentParams.color_temp_k ?? 4000)"
          :disabled="disabled"
          @input="
            setParam(
              'color_temp_k',
              Math.round(parseNum(($event.target as HTMLInputElement).value, 4000)),
            )
          "
        />
      </div>
    </div>

    <div v-else-if="modelValue.action === 'set_mode'" class="param-row">
      <SelectRow label="模式"
        :id="`${idPrefix}-hvac-mode`"
        :value="String(currentParams.mode ?? '')"
        :disabled="disabled"
        @change="setParam('mode', ($event.target as HTMLSelectElement).value)"
      >
        <option v-for="m in climateModes" :key="m" :value="m">
          {{ formatHvacMode(m) }}
        </option>
      </SelectRow>
    </div>

    <div v-else-if="modelValue.action === 'set_target_temp'" class="param-row">
      <div class="list-row">
        <label :for="`${idPrefix}-target-temp`">温度 °C</label>
        <input
          :id="`${idPrefix}-target-temp`"
          type="number" inputmode="decimal"
          :min="climateTempRange[0]"
          :max="climateTempRange[1]"
          step="0.5"
          :value="Number(currentParams.temperature ?? 24)"
          :disabled="disabled"
          @input="
            setParam('temperature', parseNum(($event.target as HTMLInputElement).value, 24))
          "
        />
      </div>
    </div>

    <div v-else-if="modelValue.action === 'set_target_temp_range'" class="param-row">
      <div class="list-row">
        <label :for="`${idPrefix}-temp-low`">最低 °C</label>
        <input
          :id="`${idPrefix}-temp-low`"
          type="number" inputmode="decimal"
          :min="climateTempRange[0]"
          :max="climateTempRange[1]"
          step="0.5"
          :value="Number(currentParams.target_temp_low ?? 20)"
          :disabled="disabled"
          @input="
            setParam('target_temp_low', parseNum(($event.target as HTMLInputElement).value, 20))
          "
        />
      </div>
      <div class="list-row">
        <label :for="`${idPrefix}-temp-high`">最高 °C</label>
        <input
          :id="`${idPrefix}-temp-high`"
          type="number" inputmode="decimal"
          :min="climateTempRange[0]"
          :max="climateTempRange[1]"
          step="0.5"
          :value="Number(currentParams.target_temp_high ?? 24)"
          :disabled="disabled"
          @input="
            setParam('target_temp_high', parseNum(($event.target as HTMLInputElement).value, 24))
          "
        />
      </div>
    </div>

    <div v-else-if="modelValue.action === 'set_fan_mode'" class="param-row">
      <SelectRow label="风速"
        :id="`${idPrefix}-fan-mode`"
        :value="String(currentParams.fan_mode ?? '')"
        :disabled="disabled"
        @change="setParam('fan_mode', ($event.target as HTMLSelectElement).value)"
      >
        <option v-for="fm in climateFanModes" :key="fm" :value="fm">
          {{ formatFanMode(fm) }}
        </option>
      </SelectRow>
    </div>

    <div v-else-if="modelValue.action === 'set_position'" class="param-row">
      <div class="list-row">
        <label :for="`${idPrefix}-pos`">开合 %</label>
        <input
          :id="`${idPrefix}-pos`"
          type="number" inputmode="numeric"
          min="0"
          max="100"
          step="1"
          :value="Number(currentParams.position ?? 50)"
          :disabled="disabled"
          @input="
            setParam(
              'position',
              Math.round(parseNum(($event.target as HTMLInputElement).value, 50)),
            )
          "
        />
      </div>
    </div>

    <div
      v-else-if="
        selectedDevice?.type === 'fan' &&
        modelValue.action === 'turn_on' &&
        (selectedDevice.actions.includes('set_percentage') ||
          (selectedDevice.actions.includes('set_preset_mode') && fanPresets.length > 0))
      "
      class="param-row"
    >
      <div v-if="selectedDevice.actions.includes('set_percentage')" class="list-row">
        <span>风速 %</span>
        <input
          v-if="currentParams.percentage !== undefined"
          :id="`${idPrefix}-fan-on-pct`"
          aria-label="开启风速百分比"
          type="number" inputmode="numeric"
          min="0"
          max="100"
          :step="fanStep"
          :value="Number(currentParams.percentage)"
          :disabled="disabled"
          @input="
            setParam(
              'percentage',
              Math.round(parseNum(($event.target as HTMLInputElement).value, 50)),
            )
          "
        />
        <Switch class="sdk-switch" aria-label="指定风速 (%)"
          :checked="currentParams.percentage !== undefined"
          :disabled="disabled"
          @checked-change="setParam('percentage', $event ? 50 : undefined)"><SwitchThumb /></Switch>
      </div>

      <SelectRow label="预设"
        v-if="selectedDevice.actions.includes('set_preset_mode') && fanPresets.length"
        :id="`${idPrefix}-fan-on-preset`"
        aria-label="开启风扇预设模式"
        :value="String(currentParams.preset_mode ?? '')"
        :disabled="disabled"
        @change="setParam('preset_mode', ($event.target as HTMLSelectElement).value || undefined)"
      >
        <option value="">不指定</option>
        <option v-for="pm in fanPresets" :key="pm" :value="pm">{{ formatPresetMode(pm) }}</option>
      </SelectRow>
    </div>

    <div v-else-if="modelValue.action === 'set_percentage'" class="param-row">
      <div class="list-row">
        <label :for="`${idPrefix}-fan-pct`">风速 %</label>
        <input
          :id="`${idPrefix}-fan-pct`"
          type="number" inputmode="numeric"
          min="0"
          max="100"
          :step="fanStep"
          :value="Number(currentParams.percentage ?? 50)"
          :disabled="disabled"
          @input="
            setParam(
              'percentage',
              Math.round(parseNum(($event.target as HTMLInputElement).value, 50)),
            )
          "
        />
      </div>
    </div>

    <div v-else-if="modelValue.action === 'set_preset_mode'" class="param-row">
      <SelectRow label="预设"
        :id="`${idPrefix}-fan-preset`"
        :value="String(currentParams.preset_mode ?? '')"
        :disabled="disabled"
        @change="setParam('preset_mode', ($event.target as HTMLSelectElement).value)"
      >
        <option v-for="pm in fanPresets" :key="pm" :value="pm">{{ formatPresetMode(pm) }}</option>
      </SelectRow>
    </div>

    <div v-else-if="modelValue.action === 'oscillate'" class="param-row">
      <SelectRow label="摇头"
        :id="`${idPrefix}-oscillate`"
        :value="currentParams.oscillating ? 'true' : 'false'"
        :disabled="disabled"
        @change="
          setParam('oscillating', ($event.target as HTMLSelectElement).value === 'true')
        "
      >
        <option value="true">开启摇头</option>
        <option value="false">关闭摇头</option>
      </SelectRow>
    </div>

    <div v-else-if="modelValue.action === 'set_direction'" class="param-row">
      <SelectRow label="方向"
        :id="`${idPrefix}-dir`"
        :value="String(currentParams.direction ?? 'forward')"
        :disabled="disabled"
        @change="setParam('direction', ($event.target as HTMLSelectElement).value)"
      >
        <option value="forward">正转送风</option>
        <option value="reverse">反转循环</option>
      </SelectRow>
    </div>

    <div v-else-if="modelValue.action === 'set_current'" class="param-row">
      <SelectRow label="电流"
        :id="`${idPrefix}-current-a`"
        :value="Number(currentParams.current_a ?? chargerCurrentChoices[0] ?? 16)"
        :disabled="disabled"
        @change="
          setParam('current_a', Number(($event.target as HTMLSelectElement).value))
        "
      >
        <option v-for="amps in chargerCurrentChoices" :key="amps" :value="amps">
          {{ amps }} A
        </option>
      </SelectRow>
    </div>

    <div v-else-if="modelValue.action === 'set_duration_limit'" class="param-row">
      <div class="list-row">
        <label :for="`${idPrefix}-dur-hours`">限时 小时</label>
        <input
          :id="`${idPrefix}-dur-hours`"
          type="number" inputmode="numeric"
          min="0"
          max="24"
          step="1"
          :value="Number(currentParams.hours ?? 0)"
          :disabled="disabled"
          @input="
            setParam('hours', Math.round(parseNum(($event.target as HTMLInputElement).value, 0)))
          "
        />
      </div>
    </div>

    <div v-else-if="modelValue.action === 'set_target_soc'" class="param-row">
      <div class="list-row">
        <span>目标电量 %</span>
        <input
          v-if="typeof currentParams.target_soc === 'number'"
          :id="`${idPrefix}-target-soc`"
          aria-label="目标电量百分比"
          type="number" inputmode="numeric"
          min="50"
          max="100"
          step="1"
          :value="Number(currentParams.target_soc ?? 80)"
          :disabled="disabled"
          @input="
            setParam(
              'target_soc',
              Math.round(parseNum(($event.target as HTMLInputElement).value, 80)),
            )
          "
        />
        <Switch class="sdk-switch" aria-label="充到目标电量后停止"
          :checked="typeof currentParams.target_soc === 'number'"
          :disabled="disabled"
          @checked-change="setParam('target_soc', $event ? 80 : null)"><SwitchThumb /></Switch>
      </div>
    </div>

    <div v-else-if="modelValue.action === 'set_volume'" class="param-row">
      <div class="list-row">
        <label :for="`${idPrefix}-vol`">音量 %</label>
        <input
          :id="`${idPrefix}-vol`"
          type="number" inputmode="numeric"
          min="0"
          max="100"
          step="1"
          :value="Number(currentParams.volume ?? 50)"
          :disabled="disabled"
          @input="
            setParam('volume', Math.round(parseNum(($event.target as HTMLInputElement).value, 50)))
          "
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.picker-row, .param-row { display: contents; }
.action-picker :deep(.list-row) { min-height: 52px; }
[data-kiosk=true] .action-picker :deep(.list-row) { min-height: 64px; }
.action-picker :deep(.list-row)::before { left: 0; }
.param-row > :first-child { border-top: 1px solid var(--color-border); }
.list-row > :is(span:not(.list-end), label):first-child { margin-right: auto; }
input { width: 76px; height: 44px; border: solid transparent; border-width: 2px 0; border-radius: 12px; background: var(--glass-chip) padding-box; color: var(--color-ink); text-align: center; font: 500 17px/1 var(--font-digits); font-variant-numeric: tabular-nums; appearance: textfield; }
[data-kiosk=true] input { height: 52px; border-block-width: 6px; }
input::-webkit-inner-spin-button, input::-webkit-outer-spin-button { appearance: none; }
</style>
