<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { mdiPower } from '@mdi/js';
import type { LightDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import PowerSwitch from './PowerSwitch.vue';
import ValueSlider from '@/components/controls/ValueSlider.vue';
import { lampColor, lampContrast, supportsColor, tileIcon } from '@/components/tiles/tileState';
import { useDevicesStore } from '@/stores/devices';
import LightSwatches from './LightSwatches.vue';
import { effectiveDisplayType, resolveColorTempRange } from '@/utils/deviceMeta';
import { kelvinToRgb, rgbStr } from '@/utils/colorTemp';
import DetailValue from './DetailValue.vue';

const props = defineProps<{
  device: LightDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();

// Drag previews are local. The store keeps the last real reading for rollback.
const preview = ref<Partial<LightDevice> | null>(null);
const draft = ref('');
const draftRgb = computed<[number, number, number] | null>(() => {
  if (!draft.value) return null;
  const n = parseInt(draft.value.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
});
function hex(rgb: [number, number, number]) {
  return '#' + rgb.map(c => c.toString(16).padStart(2, '0')).join('');
}
// 原生取色器需要十六进制的默认暖光值。
const currentHex = computed(() => props.device.rgb ? hex(props.device.rgb) : '#ffca83');

function selectSwatch(rgb: [number, number, number]) {
  if (draft.value) draft.value = hex(rgb);
  else void devicesStore.dispatchAction(props.device.alias, 'turn_on', { rgb });
}

function applyColor() {
  if (!draftRgb.value || props.offline || !canColorRgb.value) return;
  void devicesStore.dispatchAction(props.device.alias, 'turn_on', { rgb: draftRgb.value });
  finishColor();
}
const picker = ref<HTMLInputElement>();
function finishColor() {
  draft.value = '';
  picker.value?.focus();
}
const display = computed(() => draftRgb.value
  ? { ...props.device, on: true, rgb: draftRgb.value, color_temp_k: null }
  : preview.value ? { ...props.device, ...preview.value } : props.device);
const canBrightness = computed(() => props.device.actions.includes('set_brightness'));
const canColorTemp = computed(
  () =>
    props.device.actions.includes('set_color_temp') &&
    props.device.color_modes.includes('color_temp'),
);
const canColorRgb = computed(() => supportsColor(props.device));
watch([() => props.device.alias, () => props.offline, canColorRgb], () => {
  draft.value = '';
  preview.value = null;
});
const canPowerToggle = computed(() =>
  props.device.actions.some((a) => a === 'toggle' || a === 'turn_on' || a === 'turn_off'),
);
const ctRange = computed(() => resolveColorTempRange(props.device));
const activeCt = computed(() => {
  const [minCt, maxCt] = ctRange.value;
  const val = display.value.color_temp_k ?? 3400;
  return Math.max(minCt, Math.min(maxCt, val));
});

const displayBrightness = computed(() => (display.value.on ? (display.value.brightness ?? 100) : 0));

const briPresets = [
  { label: '夜灯', value: 10 },
  { label: '阅读', value: 60 },
  { label: '全亮', value: 100 },
];

function handleBrightnessPreview(val: number | [number, number]): void {
  const pct = Array.isArray(val) ? val[0] : val;
  preview.value = {
    on: pct > 0,
    brightness: pct > 0 ? pct : null,
  };
}

function handleBrightnessSend(val: number | [number, number]): void {
  const pct = Math.round(Array.isArray(val) ? val[0] : val);
  void devicesStore.dispatchAction(props.device.alias, 'set_brightness', { brightness: pct });
}

function handleCtPreview(val: number | [number, number]): void {
  const ct = Array.isArray(val) ? val[0] : val;
  preview.value = {
    on: true,
    color_temp_k: ct,
    rgb: null,
  };
}

function handleCtSend(val: number | [number, number]): void {
  const ct = Math.round(Array.isArray(val) ? val[0] : val);
  void devicesStore.dispatchAction(props.device.alias, 'set_color_temp', { color_temp_k: ct });
}

const pending = computed(() => !props.offline && devicesStore.isDevicePending(props.device.alias));
const adjustingCt = computed(() => preview.value?.color_temp_k != null);
const isLit = computed(() => !props.offline && display.value.on && effectiveDisplayType(props.device) === 'light');
const lightStyle = computed(() => {
  if (props.offline || effectiveDisplayType(props.device) !== 'light') return;
  const color = lampColor(display.value);
  if (!display.value.on) return { '--c': rgbStr(color) };
  const { ink } = lampContrast(color);
  return { '--c': rgbStr(color), '--big-ink': ink,
    '--icon-ink': displayBrightness.value < 20 ? 'var(--color-ink)' : ink };
});
</script>

<template>
  <div class="detail-controls" :data-type="effectiveDisplayType(device)" :data-offline="offline || undefined" :data-pending="pending || undefined"
    :class="{ lit: isLit }" :style="lightStyle">
    <DetailValue v-if="offline || !display.on" :offline="offline" value="关" word muted />
    <DetailValue v-else-if="adjustingCt" :value="activeCt" unit="K" />
    <DetailValue v-else-if="canBrightness" :value="displayBrightness" unit="%" />
    <DetailValue v-else value="开" word />
    <span v-if="draft" class="sr-only" role="status">颜色预览 {{ draft.toUpperCase() }}</span>
    <div class="detail-main">
      <PowerSwitch v-if="!canBrightness" :device="display" :disabled="offline || !!draft || !canPowerToggle" />
      <ValueSlider v-else label="亮度调节" unit="%" :min="1" :max="100" :empty="!display.on || offline"
        :model-value="Math.max(1, displayBrightness)" :disabled="offline || !!draft"
        @preview="handleBrightnessPreview" @send="handleBrightnessSend" @drag-end="preview = null">
        <MdiIcon :path="tileIcon(device)" :size="34" />
      </ValueSlider>
      <ValueSlider v-if="canColorTemp" label="色温" :empty="display.color_temp_k == null" unit="K" temperature
        :style="!offline && display.on ? { '--c': rgbStr(kelvinToRgb(activeCt)) } : undefined"
        :model-value="activeCt" :min="ctRange[0]" :max="ctRange[1]" :step="50" :disabled="offline || !!draft"
        @preview="handleCtPreview" @send="handleCtSend" @drag-end="preview = null" />
    </div>
    <LightSwatches v-if="canColorRgb" :display="display" :offline="offline" @select="selectSwatch">
        <input ref="picker" type="color" aria-label="自定义灯光颜色" :disabled="offline"
          :value="draft || currentHex" @input="draft = ($event.target as HTMLInputElement).value" />
    </LightSwatches>
    <div v-if="draft" class="detail-pills">
      <button @click="finishColor">取消</button>
      <button data-solid @click="applyColor">{{ device.on ? '应用' : '开灯并应用' }}</button>
    </div>
    <div v-else-if="canBrightness" class="detail-pills">
      <button v-if="canPowerToggle" class="power" :aria-label="device.on ? '关灯' : '开灯'"
        :aria-pressed="device.on" :disabled="offline" @click="devicesStore.toggleDevicePower(device.alias)">
        <MdiIcon :path="mdiPower" :size="26" />
      </button>
      <button v-for="preset in briPresets" :key="preset.value" :disabled="offline"
        :aria-label="preset.label + ' ' + preset.value + '%'" :aria-pressed="display.on && display.brightness === preset.value"
        @click="handleBrightnessSend(preset.value)">{{ preset.label }}</button>
    </div>
  </div>
</template>

<style scoped>
.detail-controls[data-type="light"] {
  transition: --c var(--duration-base) var(--ease-out);
}
.lit {
  --switch-on: var(--big-fill); --switch-ink: var(--big-ink);
  --big-track: color-mix(in oklab, var(--c) var(--lamp-mix), var(--lamp-ground));
  --big-fill: linear-gradient(color-mix(in oklab, var(--c) 72%, var(--lamp-highlight)), var(--c));
}
.detail-controls[data-type="light"]::before {
  content: ''; position: fixed; inset: 0; z-index: -1; pointer-events: none; opacity: 0;
  background: radial-gradient(90% 62% at 26% 0, color-mix(in oklab, var(--c) 17%, transparent), transparent 74%);
  transition: opacity 420ms var(--ease-out), --c var(--duration-base) var(--ease-out);
}
.lit::before { opacity: var(--ambient-opacity); }
[data-offline] { --ct-track: var(--glass-chip); }
@media (width < 960px) and (height < 824px) {
  .detail-controls:has(.swatches) { flex: 1; }
  .detail-controls:has(.swatches) :deep(.detail-note:empty) { display: none; }
  .detail-controls:has(.swatches) :is(.detail-main, .swatches, .detail-pills) {
    margin-top: clamp(18px, 6dvh - 15px, 32px);
  }
  .detail-controls:has(.swatches) .detail-main { flex: 1; height: auto; min-height: 180px; max-height: 352px; }
}
</style>
