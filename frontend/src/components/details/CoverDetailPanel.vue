<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import DetailValue from './DetailValue.vue';
import type { CoverDevice } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';

const props = defineProps<{
  device: CoverDevice;
  offline: boolean;
}>();

const devicesStore = useDevicesStore();
const ui = useUiStore();

const canPosition = computed(() => props.device.actions.includes('set_position'));
const canOpen = computed(() => props.device.actions.includes('open'));
const canStop = computed(() => props.device.actions.includes('stop'));
const canClose = computed(() => props.device.actions.includes('close'));

const enabled = computed(() => canPosition.value && !props.offline);
const preview = ref<number>();
const position = computed(() => preview.value ?? props.device.position ?? (props.device.state === 'open' ? 100 : 0));
const known = computed(() => preview.value != null || props.device.position != null);
const word = computed(() => props.device.moving ? '移动中' : props.device.state === 'open' ? '开' : props.device.state === 'closed' ? '关' : '—');
let drag: { id: number; start: number; value: number; scale: number } | undefined;
function cancel() {
  drag = undefined;
  preview.value = undefined;
}
watch([enabled, () => props.device.alias], cancel);
function start(event: PointerEvent) {
  if (!enabled.value || drag || event.button !== 0) return;
  const el = event.currentTarget as HTMLElement;
  const { left, width } = el.getBoundingClientRect();
  if (!width) return;
  el.setPointerCapture(event.pointerId);
  // Each edge travels from the centre to an 8% folded margin.
  const side = event.clientX < left + width / 2 ? -1 : 1;
  drag = { id: event.pointerId, start: event.clientX, value: position.value, scale: side * 100 / (width * .42) };
}
function clamp(value: number) { return Math.round(Math.max(0, Math.min(100, value))); }
function move(event: PointerEvent) {
  if (!drag || event.pointerId !== drag.id) return;
  const delta = event.clientX - drag.start;
  if (delta || preview.value != null) preview.value = clamp(drag.value + delta * drag.scale);
}
function finish() {
  const value = preview.value;
  cancel();
  if (enabled.value && value != null && value !== props.device.position) {
    void devicesStore.dispatchAction(props.device.alias, 'set_position', { position: value });
  }
}
function release(event: PointerEvent) {
  if (drag && event.pointerId === drag.id) {
    move(event);
    finish();
  }
}
function key(event: KeyboardEvent) {
  if (!enabled.value || drag || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  if (event.type === 'keyup') finish();
  else preview.value = clamp(position.value + (event.key === 'ArrowLeft' ? -5 : 5));
}
</script>

<template>
  <div class="detail-controls" :data-offline="offline || undefined" :data-pending="!offline && devicesStore.isDevicePending(device.alias) || undefined">
    <DetailValue :offline="offline" :value="known ? position : word" :unit="known ? '%' : ''" :word="!known" />
    <div class="detail-main">
      <div data-drawer-no-drag class="window" :class="{ night: ui.isNight, adjusting: preview != null }" :style="{ '--v': position + '%', '--v-num': position }"
        :role="canPosition ? 'slider' : 'img'" :tabindex="enabled ? 0 : undefined"
        :aria-label="canPosition ? '开合度调节' : '窗帘' + word" :aria-disabled="canPosition ? offline : undefined"
        :aria-valuenow="canPosition ? position : undefined" :aria-valuetext="canPosition ? position + '%' : undefined"
        @pointerdown="start" @pointermove="move" @pointerup="release" @pointercancel="cancel" @lostpointercapture="cancel"
        @keydown="key" @keyup="key" @blur="cancel">
        <i class="curtain" /><i class="curtain" />
        <span class="curtain-grip" aria-hidden="true" /><span class="curtain-grip" aria-hidden="true" />
      </div>
    </div>
    <div class="detail-pills">
      <button v-if="canOpen" :disabled="offline" @click="devicesStore.dispatchAction(device.alias, 'open')">打开</button>
      <button v-if="canStop" :disabled="offline" :data-solid="device.moving || undefined" @click="devicesStore.dispatchAction(device.alias, 'stop')">停止</button>
      <button v-if="canClose" :disabled="offline" @click="devicesStore.dispatchAction(device.alias, 'close')">关闭</button>
    </div>
  </div>
</template>

<style scoped>
.window { position: relative; width: 300px; height: 100%; border-radius: 44px; overflow: hidden; background: var(--sky); box-shadow: inset 0 0 0 1px var(--glass-ring); }
.curtain { position: absolute; top: 0; bottom: 0; width: 50%; background: linear-gradient(90deg, var(--fold-lo), var(--fold-hi) 45%, var(--fold-lo)) 0 0 / calc(100% / 5) 100%; transform: scaleX(calc(.16 + (100 - var(--v-num)) * .0084)); transition: transform var(--duration-base) var(--ease-out); }
.curtain:first-of-type { left: 0; transform-origin: left center; } .curtain:nth-of-type(2) { right: 0; transform-origin: right center; }
.curtain-grip { position: absolute; top: 0; bottom: 0; width: 50%; pointer-events: none; transition: translate var(--duration-base) var(--ease-out); }
.curtain-grip:first-of-type { left: 0; translate: calc(var(--v) * -.84) 0; }
.curtain-grip:nth-of-type(2) { right: 0; translate: calc(var(--v) * .84) 0; }
.curtain-grip::after { content: ''; position: absolute; top: 50%; width: 5px; height: 44px; margin-top: -22px; border-radius: 3px; background: var(--color-ink); opacity: .55; }
.curtain-grip:first-of-type::after { right: 9px; } .curtain-grip:nth-of-type(2)::after { left: 9px; }
/* 褶皱明暗表现布料质感。 */
.window { --fold-lo: var(--dark, #25272b) var(--light, #e3e6ea); --fold-hi: var(--dark, #3d4046) var(--light, #fdfdfe); }
/* 白天天空使用地平线渐变。 */
.window { --sky: var(--dark, linear-gradient(#8ea6bd, #c9d3da 78%)) var(--light, linear-gradient(#b9d3ec, #e9f1f7 78%)); }

.window[role="slider"] { touch-action: none; cursor: ew-resize; }
.adjusting :is(.curtain, .curtain-grip) { transition: none; }
/* 夜空按室外时间着色。 */
.window.night { --sky: linear-gradient(#151b30, #526075); }
[data-offline] .window { --sky: var(--glass-chip); }
</style>
