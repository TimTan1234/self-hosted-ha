<script lang="ts">
export const KIOSK_IDLE_MS = 60_000;
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { clockPosition } from "@/utils/preferences";
import type { ClimateDevice, Device, SensorDevice, WallpaperItem } from '@/api/types';
import WakeIndicator from './assistant/WakeIndicator.vue';
import { useWakeLock } from '@/composables/useWakeLock';
import { useAssistantStore } from '@/stores/assistant';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useKioskStore } from '@/stores/kiosk';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { formatSensorValue } from '@/utils/deviceMeta';

const props = defineProps<{
  idleMs?: number;
}>();

const ui = useUiStore();
const assistantStore = useAssistantStore();
const roomsStore = useRoomsStore();
const devicesStore = useDevicesStore();
const connection = useConnectionStore();
const kioskStore = useKioskStore();
const wakeLock = useWakeLock();

const now = ref(new Date());
const overlayEl = ref<HTMLElement | null>(null);
const slideIndex = ref(0);
const supportsPopover =
  typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;
let previousFocusedEl: HTMLElement | null = null;

function promotePopover(el: Element | null): void {
  if (!supportsPopover || !el) return;
  const pop = el as HTMLElement;
  try {
    if (!pop.matches?.(':popover-open')) pop.showPopover();
  } catch {
    // Fallback to fixed z-index overlay
  }
}

function demotePopover(el: Element | null): void {
  if (!supportsPopover || !el) return;
  const pop = el as HTMLElement;
  try {
    if (pop.matches?.(':popover-open')) pop.hidePopover();
  } catch {
    // Ignore already closed popover
  }
}

let idleTimer: ReturnType<typeof setTimeout> | null = null;
let clockTimer: ReturnType<typeof setInterval> | null = null;
let slideTimer: ReturnType<typeof setInterval> | null = null;
let absorbTimer: ReturnType<typeof setTimeout> | null = null;
let absorbArmed = false;
const lastUrlRefreshByWid = new Map<string, number>();

const activeLayout = computed(() => kioskStore.layoutForRoom(ui.kioskRoom));
const screensaverConfig = computed(() => activeLayout.value?.screensaver ?? null);

const effectiveIdleMs = computed(() => {
  if (typeof props.idleMs === 'number' && Number.isFinite(props.idleMs) && props.idleMs > 0) {
    return props.idleMs;
  }
  const cfgIdle = screensaverConfig.value?.idle_s;
  if (typeof cfgIdle === 'number' && Number.isFinite(cfgIdle) && cfgIdle >= 30) {
    return cfgIdle * 1000;
  }
  return KIOSK_IDLE_MS;
});

const nightDimActive = computed(() => {
  const allowNight = screensaverConfig.value ? screensaverConfig.value.night_dim : true;
  return allowNight && ui.isNight;
});

const selectedWallpapers = computed<WallpaperItem[]>(() => {
  const ids = screensaverConfig.value?.wallpapers ?? [];
  return ids
    .map((id) => kioskStore.wallpaperById(id))
    .filter((item): item is WallpaperItem => Boolean(item));
});

const showWallpaperMode = computed(
  () =>
    !nightDimActive.value &&
    screensaverConfig.value?.mode === 'wallpaper' &&
    selectedWallpapers.value.length > 0,
);

const currentWallpaper = computed<WallpaperItem | null>(() => {
  const list = selectedWallpapers.value;
  if (!list.length) return null;
  return list[slideIndex.value % list.length] ?? list[0] ?? null;
});

const nextWallpaper = computed<WallpaperItem | null>(() => {
  const list = selectedWallpapers.value;
  if (list.length < 2) return null;
  return list[(slideIndex.value + 1) % list.length] ?? null;
});

const wallpaperIntervalMs = computed(() => {
  const sec = screensaverConfig.value?.interval_s ?? 60;
  return Math.max(10, Math.min(3600, sec)) * 1000;
});

const timeText = computed(() =>
  now.value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }),
);

const dateText = computed(() => {
  const md = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' }).format(now.value);
  const wd = new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(now.value);
  return `${md} ${wd}`;
});

const allDevices = computed(() => Object.values(devicesStore.byAlias));

const targetRoom = computed(() => {
  if (ui.kioskRoom) {
    const found = roomsStore.roomById(ui.kioskRoom);
    if (found) return found;
  }
  return roomsStore.rooms.find((r) => !r.name.includes('室外')) ?? roomsStore.rooms[0] ?? null;
});

function pickSensor(
  devices: Device[],
  cls: 'temperature' | 'humidity',
): SensorDevice | null {
  return (
    (devices.find(
      (d) =>
        d.type === 'sensor' &&
        (d as SensorDevice).device_class === cls &&
        (d as SensorDevice).value !== null,
    ) as SensorDevice | undefined) ?? null
  );
}

const indoorEnv = computed(() => {
  const room = targetRoom.value;
  const roomDevices = allDevices.value.filter(d => d.room === room?.id);
  const tempSensor = pickSensor(roomDevices, "temperature");
  const humiditySensor = pickSensor(roomDevices, "humidity");
  const climate = roomDevices.find((d) => d.type === 'climate') as ClimateDevice | undefined;

  const tempValue =
    tempSensor && tempSensor.value !== null
      ? formatSensorValue(tempSensor)
      : climate && typeof climate.current_temp === 'number' && Number.isFinite(climate.current_temp)
        ? `${climate.current_temp}°C`
        : null;

  const humidityValue =
    humiditySensor && humiditySensor.value !== null ? formatSensorValue(humiditySensor) : null;

  return {
    label: room ? room.name : '室内',
    tempText: tempValue,
    humidityText: humidityValue,
  };
});

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function resetIdleTimer(): void {
  clearIdleTimer();
  if (ui.screensaverActive || kioskStore.editMode || assistantStore.liveActive) return;
  idleTimer = setTimeout(() => {
    if (kioskStore.editMode || assistantStore.liveActive) return;
    now.value = new Date();
    ui.setScreensaverActive(true);
  }, effectiveIdleMs.value);
}

function handleUserActivity(): void {
  if (ui.screensaverActive) return;
  resetIdleTimer();
}

function clearSlideTimer(): void {
  if (slideTimer !== null) {
    clearInterval(slideTimer);
    slideTimer = null;
  }
}

function syncSlideTimer(): void {
  clearSlideTimer();
  if (!ui.screensaverActive || !showWallpaperMode.value || selectedWallpapers.value.length <= 1) {
    return;
  }
  slideTimer = setInterval(() => {
    const count = selectedWallpapers.value.length;
    if (count > 1) {
      slideIndex.value = (slideIndex.value + 1) % count;
    }
  }, wallpaperIntervalMs.value);
}

function preloadNextWallpaper(): void {
  const nxt = nextWallpaper.value;
  if (!nxt || typeof Image === 'undefined') return;
  const img = new Image();
  img.src = nxt.url;
}

function handleWallpaperError(wid: string): void {
  const last = lastUrlRefreshByWid.get(wid) ?? 0;
  const ts = Date.now();
  if (ts - last < 30_000) return;
  lastUrlRefreshByWid.set(wid, ts);
  void kioskStore.fetchWallpapers(true).catch(() => {});
}

function swallowEvent(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
  if (typeof event.stopImmediatePropagation === 'function') {
    event.stopImmediatePropagation();
  }
}

function handleAbsorbedEvent(event: Event): void {
  swallowEvent(event);
  if (event.type === 'click') {
    disarmWakeAbsorption();
  }
}

function disarmWakeAbsorption(): void {
  if (absorbTimer !== null) {
    clearTimeout(absorbTimer);
    absorbTimer = null;
  }
  if (!absorbArmed || typeof window === 'undefined') return;
  absorbArmed = false;
  window.removeEventListener('click', handleAbsorbedEvent, true);
  window.removeEventListener('pointerup', handleAbsorbedEvent, true);
  window.removeEventListener('mouseup', handleAbsorbedEvent, true);
  window.removeEventListener('touchend', handleAbsorbedEvent, true);
}

function armWakeAbsorption(): void {
  if (typeof window === 'undefined' || absorbArmed) return;
  absorbArmed = true;
  window.addEventListener('click', handleAbsorbedEvent, true);
  window.addEventListener('pointerup', handleAbsorbedEvent, true);
  window.addEventListener('mouseup', handleAbsorbedEvent, true);
  window.addEventListener('touchend', handleAbsorbedEvent, true);
  absorbTimer = setTimeout(() => {
    disarmWakeAbsorption();
  }, 450);
}

function dismissScreensaver(): void {
  ui.setScreensaverActive(false);
  resetIdleTimer();
  const prev = previousFocusedEl;
  previousFocusedEl = null;
  if (prev && prev.isConnected) {
    prev.focus();
  }
}

function handleWakePointerDown(event: PointerEvent): void {
  swallowEvent(event);
  armWakeAbsorption();
  dismissScreensaver();
}

function handleWakeClick(event: MouseEvent): void {
  swallowEvent(event);
  disarmWakeAbsorption();
  dismissScreensaver();
}

function handleWakeKeydown(event: KeyboardEvent): void {
  if (!ui.screensaverActive) return;
  if (event.key === "Tab") { event.preventDefault(); return; }
  if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
    swallowEvent(event);
    dismissScreensaver();
  }
}

let keyListenerAttached = false;

function attachScreensaverKeyListener(): void {
  if (keyListenerAttached || typeof window === 'undefined') return;
  keyListenerAttached = true;
  window.addEventListener('keydown', handleWakeKeydown, true);
}

function detachScreensaverKeyListener(): void {
  if (!keyListenerAttached || typeof window === 'undefined') return;
  keyListenerAttached = false;
  window.removeEventListener('keydown', handleWakeKeydown, true);
}

watch(
  () => [
    screensaverConfig.value?.mode,
    screensaverConfig.value?.wallpapers.length ?? 0,
  ],
  ([mode, len]) => {
    if (mode === 'wallpaper' && Number(len) > 0 && !kioskStore.wallpapersLoaded) {
      void kioskStore.fetchWallpapers().catch(() => {});
    }
  },
  { immediate: true },
);

watch([effectiveIdleMs, () => kioskStore.editMode, () => assistantStore.liveActive], ([, isEditing, isLive]) => {
  if (isEditing || isLive) {
    clearIdleTimer();
  } else {
    resetIdleTimer();
  }
});

watch(
  [() => ui.screensaverActive, showWallpaperMode, wallpaperIntervalMs, () => selectedWallpapers.value.length],
  ([active, wall, , count]) => {
    if (active && wall) {
      if (slideIndex.value >= Number(count)) {
        slideIndex.value = 0;
      }
      preloadNextWallpaper();
      syncSlideTimer();
    } else {
      clearSlideTimer();
    }
  },
);

watch(currentWallpaper, () => {
  if (ui.screensaverActive && showWallpaperMode.value) {
    preloadNextWallpaper();
  }
});

watch(
  () => ui.screensaverActive,
  async (active) => {
    if (active) {
      now.value = new Date();
      slideIndex.value = 0;
      clearIdleTimer();
      previousFocusedEl =
        typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      attachScreensaverKeyListener();
      if (
        screensaverConfig.value?.mode === 'wallpaper' &&
        screensaverConfig.value.wallpapers.length > 0 &&
        !kioskStore.wallpapersLoaded
      ) {
        void kioskStore.fetchWallpapers().catch(() => {});
      }
      await nextTick();
      overlayEl.value?.focus({ preventScroll: true });
      syncSlideTimer();
    } else {
      clearSlideTimer();
      detachScreensaverKeyListener();
      resetIdleTimer();
    }
  },
);

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

onMounted(() => {
  void wakeLock.enable();
  resetIdleTimer();
  clockTimer = setInterval(() => {
    now.value = new Date();
  }, 15_000);
  if (typeof window !== 'undefined') {
    for (const evt of ACTIVITY_EVENTS) {
      window.addEventListener(evt, handleUserActivity, { capture: true, passive: true });
    }
  }
});

onUnmounted(() => {
  clearIdleTimer();
  clearSlideTimer();
  if (clockTimer !== null) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
  detachScreensaverKeyListener();
  disarmWakeAbsorption();
  if (typeof window !== 'undefined') {
    for (const evt of ACTIVITY_EVENTS) {
      window.removeEventListener(evt, handleUserActivity, true);
    }
  }
  if (overlayEl.value) demotePopover(overlayEl.value);
  void wakeLock.disable();
  ui.setScreensaverActive(false);
});
const step = ref(0);
const moving = ref(false);
watch([() => ui.screensaverActive, showWallpaperMode], ([active, photo], _, cleanup) => {
  if (!active || photo) return;
  let move: ReturnType<typeof setTimeout>;
  let reveal: ReturnType<typeof setTimeout>;
  const timer = setInterval(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      step.value++;
      return;
    }
    moving.value = true;
    move = setTimeout(() => step.value++, 600);
    reveal = setTimeout(() => moving.value = false, 1200);
  }, 60_000);
  cleanup(() => {
    clearInterval(timer);
    clearTimeout(move);
    clearTimeout(reveal);
    moving.value = false;
  });
}, { immediate: true });
const position = computed(() => {
  if (showWallpaperMode.value) {
    const { x,y } = clockPosition(slideIndex.value);
    return { transform: 'translate(' + x * 24 + 'px,' + (y - 1) * 24 + 'px)' };
  }
  const { x,y } = clockPosition(step.value);
  return { left: x * 100 + '%', top: y * 100 + '%', transform: 'translate(' + -x * 100 + '%,' + -y * 100 + '%)' };
});
</script>
<template>
  <Teleport to="body">
    <Transition name="saver" @enter="promotePopover" @after-leave="demotePopover">
      <div
        v-if="ui.screensaverActive"
        ref="overlayEl"
        class="kiosk-screensaver"
        :popover="supportsPopover ? 'manual' : undefined"
        role="dialog"
        aria-modal="true"
        :aria-label="showWallpaperMode ? '照片屏保' : '墙面时钟屏保'"
        :data-night="nightDimActive ? 'true' : 'false'"
        :data-mode="showWallpaperMode ? 'wallpaper' : 'clock'"
        tabindex="-1"
        @pointerdown="handleWakePointerDown"
        @click="handleWakeClick"
        @keydown="handleWakeKeydown"
      >
        <WakeIndicator class="screensaver-mic" screensaver />
        <template v-if="showWallpaperMode && currentWallpaper">
          <div class="wallpaper-stage" :data-count="selectedWallpapers.length">
            <Transition name="wp-fade">
              <img
                :key="currentWallpaper.id"
                :src="currentWallpaper.url"
                :alt="currentWallpaper.name"
                class="wallpaper-img"
                @error="handleWallpaperError(currentWallpaper.id)"
              />
            </Transition>
          </div>
        </template>
        <div class="safe">
          <div class="screensaver-stage" :class="{ moving }" :style="position">
            <time class="screensaver-clock">{{ timeText }}</time>
            <p><span>{{ dateText }}</span>
              <span v-if="connection.status !== 'connected'">离线</span>
              <span v-if="indoorEnv.tempText"><span class="sr-only">{{ indoorEnv.label }}温度</span>{{ indoorEnv.tempText }}</span>
              <span v-if="indoorEnv.humidityText"><span class="sr-only">{{ indoorEnv.label }}湿度</span>{{ indoorEnv.humidityText }}</span>
            </p>
            <span class="sr-only">轻触唤醒控制面板</span>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
<style scoped>
.saver-leave-active { pointer-events: none; }
@media (prefers-reduced-motion: no-preference) {
  .saver-enter-active { transition: opacity 400ms var(--ease-out); }
  .saver-leave-active { transition: opacity 300ms var(--ease-out); }
  .saver-enter-from, .saver-leave-to { opacity: 0; }
}
.kiosk-screensaver { position: fixed; inset: 0; background: black; color: var(--clock-ink); z-index: 90; overflow: hidden; outline: none; touch-action: none; }
.kiosk-screensaver[popover] { margin: 0; padding: 0; border: 0; width: 100%; height: 100%; max-width: none; max-height: none; }
.safe { position: absolute; inset: min(76px,10vh) min(84px,7vw); }
.screensaver-stage { position: absolute; width: max-content; max-width: 100%; transition: opacity .6s var(--ease-out); }
.moving { opacity: 0; transition: opacity .6s var(--ease-out); }
time { display: block; font: 200 min(212px,28vw)/.82 var(--font-digits); letter-spacing: -.05em; margin-left: -10px; }
p { margin: 36px 0 0; font-size: min(28px,4vw); color: var(--clock-muted); display: flex; gap: 32px; flex-wrap: wrap; }
[data-night=true] { color: var(--clock-night-ink); }
[data-night=true] p { color: var(--clock-night-muted); }
.wallpaper-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
/* 固定黑色渐变保证亮照片上的白字可读。 */
.wallpaper-stage::after { content: ''; position: absolute; inset: auto 0 0; height: max(60%, 480px); background: linear-gradient(transparent, rgb(0 0 0 / .5) 34%, rgb(0 0 0 / .82)); }
[data-mode=wallpaper] .screensaver-stage { bottom: 0; color: white; }
@media (prefers-reduced-motion: no-preference) {
  [data-mode=wallpaper] .screensaver-stage { transition: transform 1s var(--ease-out); }
}
[data-mode=wallpaper] p { color: white; }
.wp-fade-enter-active,.wp-fade-leave-active { transition: opacity 1s var(--ease-out); }
.wp-fade-enter-from,.wp-fade-leave-to { opacity: 0; }
.screensaver-mic { position: absolute; right: 28px; bottom: 28px; z-index: 2; }
@media (prefers-reduced-motion: reduce) { .kiosk-screensaver, .screensaver-stage { transition: none !important; } }
</style>
