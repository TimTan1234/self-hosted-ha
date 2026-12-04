<script setup lang="ts">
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

const maxChargerCurrent = computed(() => {
  const limit =
    selectedDevice.value?.type === 'ev_charger'
      ? (selectedDevice.value as EVChargerDevice).current_limit_a
      : null;
  return typeof limit === 'number' && limit >= 1 ? Math.min(80, Math.round(limit)) : 80;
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
      <div class="picker-col">
        <label :for="`${idPrefix}-device`" class="picker-label">设备</label>
        <select
          :id="`${idPrefix}-device`"
          class="picker-control"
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
        </select>
      </div>

      <div class="picker-col">
        <label :for="`${idPrefix}-action`" class="picker-label">动作</label>
        <select
          :id="`${idPrefix}-action`"
          class="picker-control"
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
        </select>
      </div>
    </div>

    <!-- Light turn_on optional brightness / color_temp_k -->
    <div
      v-if="selectedDevice?.type === 'light' && modelValue.action === 'turn_on' && (supportsLightBriOn || supportsLightCtOn)"
      class="param-row"
    >
      <div v-if="supportsLightBriOn" class="opt-param-item">
        <label class="check-inline">
          <input
            type="checkbox"
            :checked="currentParams.brightness !== undefined"
            :disabled="disabled"
            @change="
              setParam(
                'brightness',
                ($event.target as HTMLInputElement).checked ? 80 : undefined,
              )
            "
          />
          <span>指定亮度 (%)</span>
        </label>
        <input
          v-if="currentParams.brightness !== undefined"
          :id="`${idPrefix}-turnon-bri`"
          aria-label="开启亮度百分比"
          type="number"
          min="0"
          max="100"
          step="1"
          class="picker-control param-num"
          :value="Number(currentParams.brightness)"
          :disabled="disabled"
          @input="
            setParam(
              'brightness',
              Math.round(parseNum(($event.target as HTMLInputElement).value, 80)),
            )
          "
        />
      </div>

      <div v-if="supportsLightCtOn" class="opt-param-item">
        <label class="check-inline">
          <input
            type="checkbox"
            :checked="currentParams.color_temp_k !== undefined"
            :disabled="disabled"
            @change="
              setParam(
                'color_temp_k',
                ($event.target as HTMLInputElement).checked
                  ? Math.max(lightCtRange[0], Math.min(lightCtRange[1], 4000))
                  : undefined,
              )
            "
          />
          <span>指定色温 (K)</span>
        </label>
        <input
          v-if="currentParams.color_temp_k !== undefined"
          :id="`${idPrefix}-turnon-ct`"
          aria-label="开启色温"
          type="number"
          :min="lightCtRange[0]"
          :max="lightCtRange[1]"
          step="100"
          class="picker-control param-num"
          :value="Number(currentParams.color_temp_k)"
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

    <!-- Light set_brightness -->
    <div v-else-if="modelValue.action === 'set_brightness'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-bri`" class="picker-label">目标亮度 (0–100%)</label>
        <input
          :id="`${idPrefix}-bri`"
          type="number"
          min="0"
          max="100"
          step="1"
          class="picker-control"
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

    <!-- Light set_color_temp -->
    <div v-else-if="modelValue.action === 'set_color_temp'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-ct`" class="picker-label">
          色温 ({{ lightCtRange[0] }}–{{ lightCtRange[1] }}K)
        </label>
        <input
          :id="`${idPrefix}-ct`"
          type="number"
          :min="lightCtRange[0]"
          :max="lightCtRange[1]"
          step="100"
          class="picker-control"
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

    <!-- Climate set_mode -->
    <div v-else-if="modelValue.action === 'set_mode'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-hvac-mode`" class="picker-label">运行模式</label>
        <select
          :id="`${idPrefix}-hvac-mode`"
          class="picker-control"
          :value="String(currentParams.mode ?? '')"
          :disabled="disabled"
          @change="setParam('mode', ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="m in climateModes" :key="m" :value="m">
            {{ formatHvacMode(m) }}
          </option>
        </select>
      </div>
    </div>

    <!-- Climate set_target_temp -->
    <div v-else-if="modelValue.action === 'set_target_temp'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-target-temp`" class="picker-label">
          目标温度 ({{ climateTempRange[0] }}–{{ climateTempRange[1] }}°C)
        </label>
        <input
          :id="`${idPrefix}-target-temp`"
          type="number"
          :min="climateTempRange[0]"
          :max="climateTempRange[1]"
          step="0.5"
          class="picker-control"
          :value="Number(currentParams.temperature ?? 24)"
          :disabled="disabled"
          @input="
            setParam('temperature', parseNum(($event.target as HTMLInputElement).value, 24))
          "
        />
      </div>
    </div>

    <!-- Climate set_target_temp_range -->
    <div v-else-if="modelValue.action === 'set_target_temp_range'" class="param-row two-col">
      <div class="picker-col">
        <label :for="`${idPrefix}-temp-low`" class="picker-label">最低温度 (°C)</label>
        <input
          :id="`${idPrefix}-temp-low`"
          type="number"
          :min="climateTempRange[0]"
          :max="climateTempRange[1]"
          step="0.5"
          class="picker-control"
          :value="Number(currentParams.target_temp_low ?? 20)"
          :disabled="disabled"
          @input="
            setParam('target_temp_low', parseNum(($event.target as HTMLInputElement).value, 20))
          "
        />
      </div>
      <div class="picker-col">
        <label :for="`${idPrefix}-temp-high`" class="picker-label">最高温度 (°C)</label>
        <input
          :id="`${idPrefix}-temp-high`"
          type="number"
          :min="climateTempRange[0]"
          :max="climateTempRange[1]"
          step="0.5"
          class="picker-control"
          :value="Number(currentParams.target_temp_high ?? 24)"
          :disabled="disabled"
          @input="
            setParam('target_temp_high', parseNum(($event.target as HTMLInputElement).value, 24))
          "
        />
      </div>
    </div>

    <!-- Climate set_fan_mode -->
    <div v-else-if="modelValue.action === 'set_fan_mode'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-fan-mode`" class="picker-label">空调风速</label>
        <select
          :id="`${idPrefix}-fan-mode`"
          class="picker-control"
          :value="String(currentParams.fan_mode ?? '')"
          :disabled="disabled"
          @change="setParam('fan_mode', ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="fm in climateFanModes" :key="fm" :value="fm">
            {{ formatFanMode(fm) }}
          </option>
        </select>
      </div>
    </div>

    <!-- Cover set_position -->
    <div v-else-if="modelValue.action === 'set_position'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-pos`" class="picker-label">开合度 (0 全关 – 100 全开)</label>
        <input
          :id="`${idPrefix}-pos`"
          type="number"
          min="0"
          max="100"
          step="1"
          class="picker-control"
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

    <!-- Fan turn_on optional params -->
    <div
      v-else-if="
        selectedDevice?.type === 'fan' &&
        modelValue.action === 'turn_on' &&
        (selectedDevice.actions.includes('set_percentage') ||
          (selectedDevice.actions.includes('set_preset_mode') && fanPresets.length > 0))
      "
      class="param-row"
    >
      <div v-if="selectedDevice.actions.includes('set_percentage')" class="opt-param-item">
        <label class="check-inline">
          <input
            type="checkbox"
            :checked="currentParams.percentage !== undefined"
            :disabled="disabled"
            @change="
              setParam(
                'percentage',
                ($event.target as HTMLInputElement).checked ? 50 : undefined,
              )
            "
          />
          <span>指定风速 (%)</span>
        </label>
        <input
          v-if="currentParams.percentage !== undefined"
          :id="`${idPrefix}-fan-on-pct`"
          aria-label="开启风速百分比"
          type="number"
          min="0"
          max="100"
          :step="fanStep"
          class="picker-control param-num"
          :value="Number(currentParams.percentage)"
          :disabled="disabled"
          @input="
            setParam(
              'percentage',
              Math.round(parseNum(($event.target as HTMLInputElement).value, 50)),
            )
          "
        />
      </div>

      <div
        v-if="selectedDevice.actions.includes('set_preset_mode') && fanPresets.length > 0"
        class="opt-param-item"
      >
        <label class="check-inline">
          <input
            type="checkbox"
            :checked="currentParams.preset_mode !== undefined"
            :disabled="disabled"
            @change="
              setParam(
                'preset_mode',
                ($event.target as HTMLInputElement).checked ? fanPresets[0] : undefined,
              )
            "
          />
          <span>指定预设模式</span>
        </label>
        <select
          v-if="currentParams.preset_mode !== undefined"
          :id="`${idPrefix}-fan-on-preset`"
          aria-label="开启风扇预设模式"
          class="picker-control"
          :value="String(currentParams.preset_mode)"
          :disabled="disabled"
          @change="setParam('preset_mode', ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="pm in fanPresets" :key="pm" :value="pm">{{ pm }}</option>
        </select>
      </div>
    </div>

    <!-- Fan set_percentage -->
    <div v-else-if="modelValue.action === 'set_percentage'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-fan-pct`" class="picker-label">风速百分比 (0–100%)</label>
        <input
          :id="`${idPrefix}-fan-pct`"
          type="number"
          min="0"
          max="100"
          :step="fanStep"
          class="picker-control"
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

    <!-- Fan set_preset_mode -->
    <div v-else-if="modelValue.action === 'set_preset_mode'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-fan-preset`" class="picker-label">预设模式</label>
        <select
          :id="`${idPrefix}-fan-preset`"
          class="picker-control"
          :value="String(currentParams.preset_mode ?? '')"
          :disabled="disabled"
          @change="setParam('preset_mode', ($event.target as HTMLSelectElement).value)"
        >
          <option v-for="pm in fanPresets" :key="pm" :value="pm">{{ pm }}</option>
        </select>
      </div>
    </div>

    <!-- Fan oscillate -->
    <div v-else-if="modelValue.action === 'oscillate'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-oscillate`" class="picker-label">左右摇头</label>
        <select
          :id="`${idPrefix}-oscillate`"
          class="picker-control"
          :value="currentParams.oscillating ? 'true' : 'false'"
          :disabled="disabled"
          @change="
            setParam('oscillating', ($event.target as HTMLSelectElement).value === 'true')
          "
        >
          <option value="true">开启摇头</option>
          <option value="false">关闭摇头</option>
        </select>
      </div>
    </div>

    <!-- Fan set_direction -->
    <div v-else-if="modelValue.action === 'set_direction'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-dir`" class="picker-label">送风方向</label>
        <select
          :id="`${idPrefix}-dir`"
          class="picker-control"
          :value="String(currentParams.direction ?? 'forward')"
          :disabled="disabled"
          @change="setParam('direction', ($event.target as HTMLSelectElement).value)"
        >
          <option value="forward">正转送风</option>
          <option value="reverse">反转循环</option>
        </select>
      </div>
    </div>

    <!-- EV charger set_current -->
    <div v-else-if="modelValue.action === 'set_current'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-current-a`" class="picker-label">
          充电电流 (1–{{ maxChargerCurrent }} A)
        </label>
        <select
          :id="`${idPrefix}-current-a`"
          class="picker-control"
          :value="Number(currentParams.current_a ?? chargerCurrentChoices[0] ?? 16)"
          :disabled="disabled"
          @change="
            setParam('current_a', Number(($event.target as HTMLSelectElement).value))
          "
        >
          <option v-for="amps in chargerCurrentChoices" :key="amps" :value="amps">
            {{ amps }} A
          </option>
        </select>
      </div>
    </div>

    <!-- EV charger set_duration_limit -->
    <div v-else-if="modelValue.action === 'set_duration_limit'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-dur-hours`" class="picker-label">
          充电限时（小时，0 表示不限时）
        </label>
        <input
          :id="`${idPrefix}-dur-hours`"
          type="number"
          min="0"
          max="24"
          step="1"
          class="picker-control"
          :value="Number(currentParams.hours ?? 0)"
          :disabled="disabled"
          @input="
            setParam('hours', Math.round(parseNum(($event.target as HTMLInputElement).value, 0)))
          "
        />
      </div>
    </div>

    <!-- Vehicle set_target_soc -->
    <div v-else-if="modelValue.action === 'set_target_soc'" class="param-row">
      <div class="opt-param-item">
        <label class="check-inline">
          <input
            type="checkbox"
            :checked="currentParams.target_soc === null"
            :disabled="disabled"
            @change="
              setParam(
                'target_soc',
                ($event.target as HTMLInputElement).checked ? null : 80,
              )
            "
          />
          <span>不限制（关闭自动停充）</span>
        </label>
        <input
          v-if="currentParams.target_soc !== null"
          :id="`${idPrefix}-target-soc`"
          aria-label="目标电量百分比"
          type="number"
          min="50"
          max="100"
          step="1"
          class="picker-control param-num"
          :value="Number(currentParams.target_soc ?? 80)"
          :disabled="disabled"
          @input="
            setParam(
              'target_soc',
              Math.round(parseNum(($event.target as HTMLInputElement).value, 80)),
            )
          "
        />
      </div>
    </div>

    <!-- Media player set_volume -->
    <div v-else-if="modelValue.action === 'set_volume'" class="param-row">
      <div class="picker-col">
        <label :for="`${idPrefix}-vol`" class="picker-label">音量 (0–100%)</label>
        <input
          :id="`${idPrefix}-vol`"
          type="number"
          min="0"
          max="100"
          step="1"
          class="picker-control"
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
.action-picker {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.picker-row,
.param-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.param-row:has(> :only-child) {
  grid-template-columns: minmax(0, 1fr);
}

@media (max-width: 520px) {
  .picker-row {
    grid-template-columns: minmax(0, 1fr);
  }
}

.picker-col {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.picker-label {
  font-size: var(--text-xs);
  color: var(--color-ink-muted);
  font-weight: 500;
}

.picker-control {
  width: 100%;
  min-height: var(--touch-min);
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-control);
  background-color: var(--color-surface);
  color: var(--color-ink);
  font-size: var(--text-base);
  line-height: 1.25;
}

select.picker-control {
  padding: 10px 36px 10px 12px;
  line-height: 1.2;
}

.opt-param-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-surface);
}

.check-inline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: var(--touch-min);
  font-size: var(--text-sm);
  cursor: pointer;
}

.check-inline input[type='checkbox'] {
  width: 18px;
  height: 18px;
  accent-color: var(--color-accent);
}

.param-num {
  width: 108px;
}
</style>
