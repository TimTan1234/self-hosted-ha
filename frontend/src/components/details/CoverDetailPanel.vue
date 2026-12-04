<script setup lang="ts">
import { computed } from 'vue';
import type { CoverDevice } from '@/api/types';
import TickSlider from '@/components/controls/TickSlider.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import CoverStage from '@/components/stages/CoverStage.vue';
import DeviceVisualStage from '@/components/stages/DeviceVisualStage.vue';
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
const isFullyOpen = computed(() =>
  props.device.position !== null ? props.device.position === 100 : props.device.state === 'open',
);
const isFullyClosed = computed(() =>
  props.device.position !== null ? props.device.position === 0 : props.device.state === 'closed',
);

const readout = computed(() => {
  if (props.device.moving) {
    return props.device.position !== null
      ? `正在移动 · ${props.device.position}%`
      : '正在移动…';
  }
  if (props.device.position !== null) return `${props.device.position}%`;
  return props.device.state === 'open' ? '已打开' : props.device.state === 'closed' ? '已关闭' : '就绪';
});

const presets = [
  { label: '全关 0%', value: 0 },
  { label: '半开 50%', value: 50 },
  { label: '全开 100%', value: 100 },
];

function handlePosPreview(val: number | [number, number]): void {
  const pos = Array.isArray(val) ? val[0] : val;
  devicesStore.previewDragState(props.device.alias, { position: pos });
}

function handlePosSend(val: number | [number, number]): void {
  const pos = Math.round(Array.isArray(val) ? val[0] : val);
  void devicesStore.dispatchAction(props.device.alias, 'set_position', { position: pos });
}
</script>

<template>
  <div class="detail-layout">
    <section class="hero-card" aria-label="窗帘状态与控制">
      <DeviceVisualStage v-if="device.display_as" :device="device" :offline="offline" />
      <CoverStage v-else :position="device.position" :moving="device.moving" :is-night="ui.isNight" />

      <div class="hero-info">
        <p class="hero-readout tabular-nums">{{ readout }}</p>
        <div v-if="canOpen || canStop || canClose" class="cover-controls">
          <button
            v-if="canOpen"
            type="button"
            class="cover-btn"
            :aria-pressed="isFullyOpen"
            :disabled="offline"
            @click="devicesStore.dispatchAction(device.alias, 'open')"
          >
            打开
          </button>
          <button
            v-if="canStop"
            type="button"
            class="cover-btn"
            :disabled="offline"
            @click="devicesStore.dispatchAction(device.alias, 'stop')"
          >
            停止
          </button>
          <button
            v-if="canClose"
            type="button"
            class="cover-btn"
            :aria-pressed="isFullyClosed"
            :disabled="offline"
            @click="devicesStore.dispatchAction(device.alias, 'close')"
          >
            关闭
          </button>
        </div>
      </div>
    </section>

    <div class="detail-controls-col">
      <TickSlider
        v-if="canPosition"
        :model-value="device.position ?? 0"
        label="开合度调节"
        :display-value="`${device.position ?? 0}%`"
        :min="0"
        :max="100"
        :step="1"
        min-label="全关 0%"
        max-label="全开 100%"
        :disabled="offline"
        @drag-start="devicesStore.beginDrag(device.alias)"
        @preview="handlePosPreview"
        @send="handlePosSend"
        @drag-end="devicesStore.endDrag(device.alias)"
      />

      <div v-if="canPosition" class="preset-grid" role="group" aria-label="窗帘预设">
        <button
          v-for="preset in presets"
          :key="preset.value"
          type="button"
          class="preset-btn"
          :aria-pressed="device.position === preset.value"
          :disabled="offline"
          @click="
            devicesStore.dispatchAction(device.alias, 'set_position', { position: preset.value })
          "
        >
          {{ preset.label }}
        </button>
      </div>

      <WeeklyScheduleCard :device-alias="device.alias" />
    </div>
  </div>
</template>

<style scoped>
.detail-layout,
.detail-controls-col {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.hero-card {
  display: grid;
  grid-template-columns: 1fr;
  gap: var(--space-4);
  padding: 14px;
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  box-shadow: var(--shadow-tile-active);
}

@media (min-width: 640px) {
  .hero-card {
    grid-template-columns: 272px minmax(0, 1fr);
    align-items: center;
  }
}

.hero-info {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: 0 var(--space-1);
}

.hero-readout {
  text-align: center;
  font-size: clamp(1.5rem, 1rem + 2.5vw, 2.25rem);
  font-weight: 600;
  line-height: 1.1;
}

@media (min-width: 640px) {
  .hero-readout {
    text-align: left;
  }
}

.preset-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.preset-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.preset-btn[aria-pressed='true'] {
  background: var(--color-accent-soft);
  border-color: var(--color-accent);
  color: var(--color-accent-text);
  font-weight: 600;
}

.cover-controls {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 8px;
}

.cover-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: max(48px, var(--touch-min));
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border-control);
  font-size: var(--text-base);
  font-weight: 600;
  line-height: 1.2;
  text-box: trim-both cap alphabetic;
}

.cover-btn[aria-pressed='true'] {
  background: var(--color-accent);
  color: var(--color-accent-ink);
  border-color: var(--color-accent);
}

.preset-btn:disabled,
.cover-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
