<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { mdiPower } from '@mdi/js';
import type { FanDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useThrottle } from '@/composables/useThrottle';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { resolveDeviceIcon } from '@/utils/deviceMeta';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: FanDevice;
    context?: 'home' | 'room';
    forcePending?: boolean;
    forceOffline?: boolean;
    forceError?: boolean;
  }>(),
  {
    context: 'room',
    forcePending: undefined,
    forceOffline: undefined,
    forceError: undefined,
  },
);

const emit = defineEmits<{ open: [alias: string] }>();
const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();

const pending = computed(() => props.forcePending ?? devicesStore.isDevicePending(props.device.alias));
const offline = computed(() => props.forceOffline ?? devicesStore.isDeviceOffline(props.device.alias));
const errorFlash = computed(() => props.forceError ?? devicesStore.hasDeviceErrorFlash(props.device.alias));

const canSetSpeed = computed(() => props.device.actions.includes('set_percentage'));
const speedStep = computed(() =>
  typeof props.device.percentage_step === 'number' && props.device.percentage_step > 0
    ? props.device.percentage_step
    : 1,
);

const dragging = ref(false);
const draftPct = ref(0);
let endListenersAttached = false;

const displayPct = computed(() => {
  if (dragging.value) return draftPct.value;
  return props.device.on ? (props.device.percentage ?? 0) : 0;
});

const meterScale = computed(() =>
  Number((Math.max(0, Math.min(100, displayPct.value)) / 100).toFixed(3)),
);

const throttledSend = useThrottle((pct: number) => {
  void devicesStore.dispatchAction(props.device.alias, 'set_percentage', { percentage: pct });
}, 200);

function clampSpeed(raw: number): number {
  const num = Number.isFinite(raw) ? Math.round(raw) : 0;
  return Math.max(0, Math.min(100, num));
}

function handleWindowPointerRelease(): void {
  queueMicrotask(() => {
    if (dragging.value) {
      finishInlineDrag(false);
    }
  });
}

function handleWindowBlur(): void {
  if (dragging.value) {
    finishInlineDrag(false);
  }
}

function attachDragEndListeners(): void {
  if (endListenersAttached || typeof window === 'undefined') return;
  endListenersAttached = true;
  window.addEventListener('pointerup', handleWindowPointerRelease, true);
  window.addEventListener('pointercancel', handleWindowPointerRelease, true);
  window.addEventListener('blur', handleWindowBlur);
}

function detachDragEndListeners(): void {
  if (!endListenersAttached || typeof window === 'undefined') return;
  endListenersAttached = false;
  window.removeEventListener('pointerup', handleWindowPointerRelease, true);
  window.removeEventListener('pointercancel', handleWindowPointerRelease, true);
  window.removeEventListener('blur', handleWindowBlur);
}

function beginInlineDrag(): void {
  if (offline.value || dragging.value) return;
  dragging.value = true;
  draftPct.value = props.device.on ? (props.device.percentage ?? 0) : 0;
  attachDragEndListeners();
  devicesStore.beginDrag(props.device.alias);
}

function finishInlineDrag(flushVal?: number | false): void {
  detachDragEndListeners();
  if (typeof flushVal === 'number') {
    throttledSend.flush(flushVal);
  } else if (flushVal === false) {
    throttledSend.cancel();
  }
  if (!dragging.value) return;
  dragging.value = false;
  devicesStore.endDrag(props.device.alias);
}

function onSpeedInput(event: Event): void {
  if (offline.value) return;
  const pct = clampSpeed(Number((event.target as HTMLInputElement).value));
  if (!dragging.value) {
    beginInlineDrag();
  }
  draftPct.value = pct;
  devicesStore.previewDragState(props.device.alias, {
    on: pct > 0,
    percentage: pct,
  });
  throttledSend.call(pct);
}

function onSpeedChange(event: Event): void {
  if (offline.value) return;
  const pct = clampSpeed(Number((event.target as HTMLInputElement).value));
  draftPct.value = pct;
  finishInlineDrag(pct);
}

onUnmounted(() => {
  finishInlineDrag(false);
});

const statusText = computed(() => {
  const roomName = roomsStore.roomById(props.device.room)?.name;
  const prefix = props.context === 'home' && roomName ? `${roomName} · ` : '';
  if (pending.value) return `${prefix}同步中…`;
  if (errorFlash.value) return `${prefix}执行失败`;
  if (offline.value) return `${prefix}设备离线`;
  const pct = displayPct.value;
  if (!props.device.on && !dragging.value) return `${prefix}已关闭`;
  if (props.device.percentage !== null || dragging.value) return `${prefix}风速 ${pct}%`;
  if (props.device.preset_mode) return `${prefix}${props.device.preset_mode}`;
  return `${prefix}运行中`;
});
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="resolveDeviceIcon(device)"
    device-type="fan"
    :active="device.on || (dragging && draftPct > 0)"
    :pending="pending"
    :offline="offline"
    :error-flash="errorFlash"
    @open="emit('open', device.alias)"
  >
    <template #icon>
      <MdiIcon
        :path="resolveDeviceIcon(device)"
        :size="20"
        class="fan-glyph"
      />
    </template>

    <template #corner>
      <button
        type="button"
        class="tile-power-btn"
        :data-active="device.on ? 'true' : 'false'"
        :data-pending="pending ? 'true' : 'false'"
        :data-error="errorFlash ? 'true' : 'false'"
        :aria-pressed="device.on"
        :aria-label="`${device.on ? '关闭' : '开启'}${device.name}`"
        :disabled="offline"
        @click="devicesStore.toggleDevicePower(device.alias)"
      >
        <MdiIcon :path="mdiPower" :size="18" />
      </button>
    </template>

    <template v-if="!canSetSpeed && device.on && device.percentage !== null" #below-status>
      <div class="fan-meter" aria-hidden="true">
        <div
          class="fan-meter-fill"
          :style="{ transform: `scaleX(${meterScale})` }"
        />
      </div>
    </template>

    <template v-if="canSetSpeed" #extra>
      <div
        class="fan-speed-control"
        :data-dragging="dragging || undefined"
        :data-disabled="offline || undefined"
        @click.stop
      >
        <div class="fan-speed-track" aria-hidden="true">
          <div
            class="fan-speed-fill"
            :style="{ transform: `scaleX(${meterScale})` }"
          />
        </div>
        <input
          type="range"
          class="fan-speed-input"
          :value="displayPct"
          :min="0"
          :max="100"
          :step="speedStep"
          :disabled="offline"
          :aria-label="`${device.name}风速调节`"
          :aria-valuetext="displayPct > 0 ? `风速 ${displayPct}%` : '已关闭'"
          @pointerdown="beginInlineDrag"
          @input="onSpeedInput"
          @change="onSpeedChange"
        />
      </div>
    </template>
  </DeviceTileShell>
</template>

<style scoped>
.fan-meter {
  margin-top: 10px;
  height: 4px;
  border-radius: 2px;
  background: var(--color-bg-subtle);
  overflow: hidden;
}

.fan-meter-fill {
  width: 100%;
  height: 100%;
  border-radius: 2px;
  background: var(--color-accent);
  transform-origin: left center;
}

.fan-speed-control {
  position: relative;
  display: flex;
  align-items: center;
  height: var(--touch-min);
  margin-top: 2px;
}

.fan-speed-track {
  position: relative;
  width: 100%;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  overflow: hidden;
  pointer-events: none;
}

.fan-speed-fill {
  width: 100%;
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  transform-origin: left center;
}

.fan-speed-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  appearance: none;
  -webkit-appearance: none;
  background: transparent;
  cursor: pointer;
  touch-action: pan-y;
}

.fan-speed-input::-webkit-slider-runnable-track {
  height: 6px;
  background: transparent;
}

.fan-speed-input::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 18px;
  height: 18px;
  margin-top: -6px;
  border-radius: 50%;
  background: var(--color-accent);
  border: 2px solid var(--color-surface-active);
  box-shadow: var(--shadow-tile-active);
}

.fan-speed-input::-moz-range-track {
  height: 6px;
  background: transparent;
}

.fan-speed-input::-moz-range-thumb {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--color-accent);
  border: 2px solid var(--color-surface-active);
  box-shadow: var(--shadow-tile-active);
}

.fan-speed-control:has(.fan-speed-input:focus-visible) .fan-speed-track {
  box-shadow: var(--ring-focus);
}

.fan-speed-control[data-disabled] {
  opacity: 0.48;
}

.fan-speed-input:disabled {
  cursor: not-allowed;
}

@media (prefers-reduced-motion: no-preference) {
  .fan-meter-fill,
  .fan-speed-control:not([data-dragging]) .fan-speed-fill {
    transition: transform var(--duration-fast) var(--ease-out);
  }
}
</style>
