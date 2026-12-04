<script setup lang="ts">
import { computed } from 'vue';
import { mdiSwapHorizontal } from '@mdi/js';
import type { CoverDevice } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { resolveDeviceIcon } from '@/utils/deviceMeta';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: CoverDevice;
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

const canOpen = computed(() => props.device.actions.includes('open'));
const canStop = computed(() => props.device.actions.includes('stop'));
const canClose = computed(() => props.device.actions.includes('close'));
const canQuickToggle = computed(() => canOpen.value || canClose.value);

const isOpen = computed(
  () => (props.device.position ?? 0) > 0 || props.device.state === 'open',
);

const wingScale = computed(() => {
  const pos = props.device.position ?? (props.device.state === 'open' ? 100 : 0);
  return Math.max(0.16, (100 - Math.max(0, Math.min(100, pos))) / 100).toFixed(3);
});

const isFullyOpen = computed(() =>
  props.device.position !== null ? props.device.position === 100 : props.device.state === 'open',
);
const isFullyClosed = computed(() =>
  props.device.position !== null ? props.device.position === 0 : props.device.state === 'closed',
);

const statusText = computed(() => {
  const roomName = roomsStore.roomById(props.device.room)?.name;
  const prefix = props.context === 'home' && roomName ? `${roomName} · ` : '';
  if (pending.value) return `${prefix}同步中…`;
  if (errorFlash.value) return `${prefix}执行失败`;
  if (offline.value) return `${prefix}设备离线`;
  if (props.device.moving) return `${prefix}正在移动…`;
  if (props.device.position !== null) return `${prefix}开合度 ${props.device.position}%`;
  return `${prefix}${props.device.state === 'open' ? '已打开' : props.device.state === 'closed' ? '已关闭' : '就绪'}`;
});
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="resolveDeviceIcon(device)"
    device-type="cover"
    :active="isOpen || device.moving"
    :moving="device.moving"
    :pending="pending"
    :offline="offline"
    :error-flash="errorFlash"
    wide
    @open="emit('open', device.alias)"
  >
    <template v-if="canQuickToggle" #corner>
      <button
        type="button"
        class="tile-power-btn"
        :data-active="isOpen ? 'true' : 'false'"
        :data-pending="pending ? 'true' : 'false'"
        :data-error="errorFlash ? 'true' : 'false'"
        :aria-pressed="isOpen"
        :aria-label="`${device.name}${isOpen ? '一键关闭' : '一键打开'}`"
        :disabled="offline"
        @click="devicesStore.toggleDevicePower(device.alias)"
      >
        <MdiIcon :path="mdiSwapHorizontal" :size="18" />
      </button>
    </template>

    <template #below-status>
      <div class="cover-mini" aria-hidden="true">
        <div
          class="cover-mini-wing"
          :style="{ transform: `scaleX(${wingScale})` }"
        />
        <div
          class="cover-mini-wing"
          :style="{ transform: `scaleX(${wingScale})` }"
        />
      </div>
    </template>

    <template v-if="canOpen || canStop || canClose" #extra>
      <div class="cover-controls" role="group" :aria-label="`${device.name}快捷控制`">
        <button
          v-if="canOpen"
          type="button"
          class="cover-btn"
          :aria-pressed="isFullyOpen"
          :disabled="offline"
          @click="devicesStore.dispatchAction(device.alias, 'open')"
        >
          开
        </button>
        <button
          v-if="canStop"
          type="button"
          class="cover-btn"
          :disabled="offline"
          @click="devicesStore.dispatchAction(device.alias, 'stop')"
        >
          停
        </button>
        <button
          v-if="canClose"
          type="button"
          class="cover-btn"
          :aria-pressed="isFullyClosed"
          :disabled="offline"
          @click="devicesStore.dispatchAction(device.alias, 'close')"
        >
          关
        </button>
      </div>
    </template>
  </DeviceTileShell>
</template>

<style scoped>
.cover-mini {
  position: relative;
  z-index: 1;
  display: flex;
  justify-content: space-between;
  align-items: stretch;
  height: 8px;
  margin-top: 10px;
  border-radius: var(--radius-pill);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  overflow: hidden;
}

.cover-mini-wing {
  width: 50%;
  background: var(--color-ink-subtle);
}

.cover-mini-wing:first-child {
  transform-origin: left center;
}

.cover-mini-wing:last-child {
  transform-origin: right center;
}

@media (prefers-reduced-motion: no-preference) {
  .cover-mini-wing {
    transition: transform var(--duration-base) var(--ease-out);
  }
}

.tile[data-moving='true'] .cover-mini-wing {
  background: var(--color-accent);
}

.cover-controls {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 6px;
  margin-top: 12px;
}

.cover-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: var(--touch-min);
  border-radius: var(--radius-sm);
  background: var(--color-bg-subtle);
  border: 1px solid var(--color-border);
  font-size: var(--text-sm);
  font-weight: 600;
  line-height: 1.2;
  color: var(--color-ink);
  text-box: trim-both cap alphabetic;
}

.cover-btn:hover:not(:disabled) {
  border-color: var(--color-border-control);
}

.cover-btn[aria-pressed='true'] {
  background: var(--color-accent);
  color: var(--color-accent-ink);
  border-color: var(--color-accent);
}

.cover-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
