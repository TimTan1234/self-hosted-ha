<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import type { EventDevice } from '@/api/types';
import { useRelativeTime } from '@/composables/useRelativeTime';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { formatEventType, resolveDeviceIcon } from '@/utils/deviceMeta';
import DeviceTileShell from './DeviceTileShell.vue';

const props = withDefaults(
  defineProps<{
    device: EventDevice;
    context?: 'home' | 'room';
    forceOffline?: boolean;
  }>(),
  {
    context: 'room',
    forceOffline: undefined,
  },
);

const emit = defineEmits<{ open: [alias: string] }>();
const devicesStore = useDevicesStore();
const roomsStore = useRoomsStore();

const offline = computed(() => props.forceOffline ?? !props.device.available);

const latestEvent = computed<{ event: string | null; at: string | null }>(() => {
  let bestEvent = props.device.last_event;
  let bestAt = props.device.last_event_at;
  let bestMs = bestAt ? Date.parse(bestAt) : Number.NEGATIVE_INFINITY;

  for (const d of Object.values(devicesStore.byAlias)) {
    if (d.type !== 'event' || d.parent !== props.device.alias) continue;
    const child = d as EventDevice;
    if (!child.last_event || !child.last_event_at) continue;
    const ms = Date.parse(child.last_event_at);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      bestEvent = child.last_event;
      bestAt = child.last_event_at;
    }
  }
  return { event: bestEvent, at: bestAt };
});

const relTime = useRelativeTime(() => latestEvent.value.at);

const flashing = ref(false);
let flashTimer: ReturnType<typeof setTimeout> | null = null;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

watch(
  () => latestEvent.value.at,
  (next, prev) => {
    if (!next || next === prev || offline.value) return;
    if (prefersReducedMotion()) return;
    flashing.value = true;
    if (flashTimer !== null) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => {
      flashing.value = false;
      flashTimer = null;
    }, 1000);
  },
);

onUnmounted(() => {
  if (flashTimer !== null) clearTimeout(flashTimer);
});

const statusText = computed(() => {
  const roomName = roomsStore.roomById(props.device.room)?.name;
  const prefix = props.context === 'home' && roomName ? `${roomName} · ` : '';
  if (offline.value) return `${prefix}离线`;
  if (!latestEvent.value.event) return `${prefix}尚未按过`;
  const label = formatEventType(latestEvent.value.event);
  return relTime.value
    ? `${prefix}上次：${label} · ${relTime.value}`
    : `${prefix}上次：${label}`;
});
</script>

<template>
  <DeviceTileShell
    :name="device.name"
    :status-text="statusText"
    :icon-path="resolveDeviceIcon(device)"
    device-type="event"
    :active="!offline && flashing"
    :offline="offline"
    read-only
    @open="emit('open', device.alias)"
  />
</template>
