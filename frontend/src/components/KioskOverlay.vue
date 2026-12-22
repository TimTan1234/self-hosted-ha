<script lang="ts">
export const KIOSK_IDLE_MS = 60_000;
</script>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  mdiHomeThermometerOutline,
  mdiPause,
  mdiPlay,
  mdiThermometer,
  mdiWaterPercent,
  mdiWifiAlert,
  mdiWifiOff,
} from '@mdi/js';
import type { ClimateDevice, Device, LightDevice, SensorDevice, WallpaperItem } from '@/api/types';
import MdiIcon from '@/components/MdiIcon.vue';
import WakeIndicator from './assistant/WakeIndicator.vue';
import { useWakeLock } from '@/composables/useWakeLock';
import { useAssistantStore } from '@/stores/assistant';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useKioskStore } from '@/stores/kiosk';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { formatSensorValue } from '@/utils/deviceMeta';
import { formatKioskReading } from '@/utils/kiosk';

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
const driftPaused = ref(false);
const overlayEl = ref<HTMLElement | null>(null);
const slideIndex = ref(0);
let previousFocusedEl: HTMLElement | null = null;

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
  const outdoorIds = new Set(
    roomsStore.rooms.filter((r) => r.name.includes('室外')).map((r) => r.id),
  );
  const roomDevices = room
    ? allDevices.value.filter((d) => d.room === room.id)
    : allDevices.value.filter((d) => !outdoorIds.has(d.room));
  const fallbackIndoorDevices = allDevices.value.filter((d) => !outdoorIds.has(d.room));

  const tempSensor =
    pickSensor(roomDevices, 'temperature') ?? pickSensor(fallbackIndoorDevices, 'temperature');
  const humiditySensor =
    pickSensor(roomDevices, 'humidity') ?? pickSensor(fallbackIndoorDevices, 'humidity');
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

const outdoorEnv = computed(() => {
  const outdoorIds = new Set(
    roomsStore.rooms.filter((r) => r.name.includes('室外')).map((r) => r.id),
  );
  if (outdoorIds.size === 0) {
    return { tempText: null as string | null, humidityText: null as string | null };
  }
  const outdoorDevices = allDevices.value.filter((d) => outdoorIds.has(d.room));
  const temp = pickSensor(outdoorDevices, 'temperature');
  const humidity = pickSensor(outdoorDevices, 'humidity');
  return {
    tempText: temp && temp.value !== null ? formatSensorValue(temp) : null,
    humidityText: humidity && humidity.value !== null ? formatSensorValue(humidity) : null,
  };
});

const cornerReadings = computed<string[]>(() => {
  const layoutReadings = activeLayout.value?.readings ?? [];
  if (layoutReadings.length > 0) {
    return layoutReadings.slice(0, 2).map((r) => {
      const f = formatKioskReading(r, devicesStore.byAlias[r.device], targetRoom.value?.name);
      return f.unitText ? `${f.valueText}${f.unitText}` : `${f.label} ${f.valueText}`;
    });
  }
  const fallback: string[] = [];
  if (indoorEnv.value.tempText) fallback.push(indoorEnv.value.tempText);
  if (indoorEnv.value.humidityText) fallback.push(indoorEnv.value.humidityText);
  return fallback;
});

const roomStatusSummary = computed(() => {
  const room = targetRoom.value;
  const scoped = room ? allDevices.value.filter((d) => d.room === room.id) : allDevices.value;
  const lightsOn = scoped.filter((d) => d.type === 'light' && (d as LightDevice).on).length;
  if (lightsOn > 0) return `${lightsOn} 盏灯开启`;
  if (scoped.length > 0) return `${room?.name ?? '全屋'}已就绪`;
  return '等待中枢同步';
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

function isControlTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('[data-screensaver-control]'));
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
  if (isControlTarget(event.target)) return;
  swallowEvent(event);
  armWakeAbsorption();
  dismissScreensaver();
}

function handleWakeClick(event: MouseEvent): void {
  if (isControlTarget(event.target)) return;
  swallowEvent(event);
  disarmWakeAbsorption();
  dismissScreensaver();
}

function handleWakeKeydown(event: KeyboardEvent): void {
  if (!ui.screensaverActive) return;
  if (event.key === 'Tab') {
    const focusable = overlayEl.value?.querySelector<HTMLElement>('[data-screensaver-control]');
    if (focusable && document.activeElement !== focusable) {
      event.preventDefault();
      focusable.focus();
    } else if (focusable && overlayEl.value) {
      event.preventDefault();
      overlayEl.value.focus();
    }
    return;
  }
  if (isControlTarget(event.target) && (event.key === 'Enter' || event.key === ' ')) {
    return;
  }
  if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
    swallowEvent(event);
    dismissScreensaver();
  }
}

function toggleDrift(): void {
  driftPaused.value = !driftPaused.value;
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
  void wakeLock.disable();
  ui.setScreensaverActive(false);
});
</script>

<template>
  <Teleport to="body">
    <div
      v-if="ui.screensaverActive"
      ref="overlayEl"
      class="kiosk-screensaver"
      role="dialog"
      aria-modal="true"
      :aria-label="showWallpaperMode ? '壁纸屏保' : '墙面时钟屏保'"
      :data-night="nightDimActive ? 'true' : 'false'"
      :data-mode="showWallpaperMode ? 'wallpaper' : 'clock'"
      tabindex="-1"
      @pointerdown="handleWakePointerDown"
      @click="handleWakeClick"
      @keydown="handleWakeKeydown"
    >
      <WakeIndicator class="screensaver-mic" screensaver />
      <template v-if="showWallpaperMode && currentWallpaper">
        <div class="wallpaper-stage">
          <Transition name="wp-fade">
            <img
              :key="currentWallpaper.id"
              :src="currentWallpaper.url"
              :alt="currentWallpaper.name"
              class="wallpaper-img"
              @error="handleWallpaperError(currentWallpaper.id)"
            />
          </Transition>
          <div class="wallpaper-scrim" aria-hidden="true" />
        </div>

        <div v-if="connection.status !== 'connected'" class="wallpaper-offline">
          <MdiIcon
            :path="connection.status === 'offline' ? mdiWifiOff : mdiWifiAlert"
            :size="18"
          />
          <span>{{ connection.status === 'offline' ? '离线 · 数据可能已过期' : '中枢离线' }}</span>
        </div>

        <div class="wallpaper-corner">
          <p class="wallpaper-time tabular-nums">{{ timeText }}</p>
          <p class="wallpaper-meta tabular-nums">
            <span>{{ dateText }}</span>
            <span v-for="(item, idx) in cornerReadings" :key="idx">{{ item }}</span>
          </p>
        </div>

        <div v-if="selectedWallpapers.length > 1" class="wallpaper-dots" aria-hidden="true">
          <span
            v-for="(wp, idx) in selectedWallpapers"
            :key="wp.id"
            class="wallpaper-dot"
            :data-active="idx === slideIndex % selectedWallpapers.length || undefined"
          />
        </div>
      </template>

      <template v-else>
        <div class="screensaver-stage" :data-drift="driftPaused ? 'paused' : 'active'">
          <p class="screensaver-date">{{ dateText }}</p>
          <p class="screensaver-clock tabular-nums">{{ timeText }}</p>

          <div class="screensaver-env tabular-nums">
            <span v-if="indoorEnv.tempText || indoorEnv.humidityText" class="env-badge">
              <MdiIcon :path="mdiHomeThermometerOutline" :size="20" />
              <span>{{ indoorEnv.label }}</span>
              <strong v-if="indoorEnv.tempText">{{ indoorEnv.tempText }}</strong>
              <span v-if="indoorEnv.humidityText">{{ indoorEnv.humidityText }}</span>
            </span>

            <span v-if="outdoorEnv.tempText || outdoorEnv.humidityText" class="env-badge">
              <MdiIcon :path="mdiThermometer" :size="20" />
              <span>室外</span>
              <strong v-if="outdoorEnv.tempText">{{ outdoorEnv.tempText }}</strong>
              <span v-if="outdoorEnv.humidityText" class="hum-pair">
                <MdiIcon :path="mdiWaterPercent" :size="18" />
                {{ outdoorEnv.humidityText }}
              </span>
            </span>
          </div>

          <p class="screensaver-summary">
            <span v-if="connection.status === 'offline'" class="warn-inline">
              <MdiIcon :path="mdiWifiOff" :size="16" />
              离线 · 数据可能已过期
            </span>
            <span v-else-if="connection.status === 'ha_offline'" class="warn-inline">
              <MdiIcon :path="mdiWifiAlert" :size="16" />
              中枢离线
            </span>
            <span v-else>{{ roomStatusSummary }}</span>
          </p>

          <p v-if="!nightDimActive" class="wake-hint">轻触任意位置唤醒控制面板</p>
        </div>

        <button
          type="button"
          class="drift-toggle-btn"
          data-screensaver-control="true"
          :aria-pressed="driftPaused"
          @pointerdown.stop
          @click.stop="toggleDrift"
        >
          <MdiIcon :path="driftPaused ? mdiPlay : mdiPause" :size="18" />
          <span>{{ driftPaused ? '恢复漂移' : '暂停漂移' }}</span>
        </button>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.kiosk-screensaver .screensaver-mic {
  position: absolute;
  padding-block: 8px;
  width: max-content;
  max-width: 88%;
  top: max(20px, env(safe-area-inset-top));
  left: 50%;
  transform: translateX(-50%);
  z-index: 2;
  border-radius: 24px;
  background: #1c1510;
  color: var(--kiosk-night-ink);
}

.kiosk-screensaver {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: grid;
  place-items: center;
  padding: max(var(--space-6), env(safe-area-inset-top, 0px))
    max(var(--space-6), env(safe-area-inset-right, 0px))
    max(var(--space-6), env(safe-area-inset-bottom, 0px))
    max(var(--space-6), env(safe-area-inset-left, 0px));
  background: #0c0a09;
  color: #f5f0e8;
  user-select: none;
  touch-action: manipulation;
  overflow: hidden;
}

.kiosk-screensaver[data-night='true'] {
  background: #0b0908;
  color: var(--kiosk-night-ink);
}

.kiosk-screensaver[data-mode='wallpaper'] {
  display: block;
  padding: 0;
  background: #0b0908;
}

.wallpaper-stage {
  position: absolute;
  inset: 0;
}

.wallpaper-img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.wallpaper-scrim {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    0deg,
    rgba(10, 8, 8, 0.76) 0%,
    rgba(10, 8, 8, 0.22) 45%,
    transparent 74%
  );
  pointer-events: none;
}

.wallpaper-offline {
  position: absolute;
  top: max(28px, env(safe-area-inset-top, 28px));
  left: max(36px, env(safe-area-inset-left, 36px));
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border-radius: var(--radius-pill);
  background: rgba(15, 13, 11, 0.72);
  color: #e6a832;
  font-size: var(--text-sm);
  font-weight: 600;
}

.wallpaper-corner {
  position: absolute;
  left: max(56px, env(safe-area-inset-left, 56px));
  bottom: max(48px, env(safe-area-inset-bottom, 48px));
  z-index: 2;
  color: #fbf4ea;
  text-shadow: var(--kiosk-wallpaper-shadow);
}

.wallpaper-time {
  font-size: var(--text-kiosk-clock);
  font-weight: 500;
  line-height: 1;
  letter-spacing: -0.03em;
}

.wallpaper-meta {
  margin-top: 12px;
  font-size: var(--text-lg);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 24px;
  color: #f1e6d8;
}

.wallpaper-dots {
  position: absolute;
  right: max(56px, env(safe-area-inset-right, 56px));
  bottom: max(60px, env(safe-area-inset-bottom, 60px));
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 10px;
}

.wallpaper-dot {
  width: 10px;
  height: 10px;
  border-radius: var(--radius-pill);
  background: rgba(251, 244, 234, 0.42);
  transition: width 240ms var(--ease-out), background-color 240ms var(--ease-out);
}

.wallpaper-dot[data-active] {
  width: 28px;
  background: #fbf4ea;
}

.wp-fade-enter-active,
.wp-fade-leave-active {
  transition: opacity 900ms ease;
}

.wp-fade-enter-from,
.wp-fade-leave-to {
  opacity: 0;
}

.screensaver-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: var(--space-4);
  transition: opacity var(--duration-sheet) var(--ease-out);
}

.kiosk-screensaver[data-night='true'] .screensaver-stage {
  color: var(--kiosk-night-ink);
}

.kiosk-screensaver[data-night='true'] .screensaver-date,
.kiosk-screensaver[data-night='true'] .screensaver-summary {
  color: var(--kiosk-night-ink-muted);
}

.kiosk-screensaver[data-night='true'] .screensaver-clock {
  font-size: calc(var(--text-kiosk-clock) * 1.35);
  font-weight: 500;
  color: var(--kiosk-night-ink);
}

.kiosk-screensaver[data-night='true'] .env-badge {
  border-color: var(--kiosk-night-border);
  background: var(--kiosk-night-surface);
  color: var(--kiosk-night-ink-soft);
}

.kiosk-screensaver[data-night='true'] .env-badge strong,
.kiosk-screensaver[data-night='true'] .hum-pair {
  color: var(--kiosk-night-ink);
}

.kiosk-screensaver[data-night='true'] .drift-toggle-btn {
  opacity: 0.65;
  color: var(--kiosk-night-ink-muted);
  border-color: var(--kiosk-night-btn-border);
}

@media (prefers-reduced-motion: no-preference) {
  .screensaver-stage {
    animation: kiosk-burnin-drift 180s ease-in-out infinite alternate;
  }

  .screensaver-stage[data-drift='paused'] {
    animation-play-state: paused;
  }
}

@media (prefers-reduced-motion: reduce) {
  .wp-fade-enter-active,
  .wp-fade-leave-active,
  .wallpaper-dot {
    transition: none;
  }
}

@keyframes kiosk-burnin-drift {
  0% {
    transform: translate3d(0, 0, 0);
  }
  33% {
    transform: translate3d(-24px, -14px, 0);
  }
  66% {
    transform: translate3d(24px, 14px, 0);
  }
  100% {
    transform: translate3d(-12px, 18px, 0);
  }
}

.screensaver-date {
  font-size: var(--text-base);
  color: #c8bfb2;
  letter-spacing: 0.04em;
}

.screensaver-clock {
  font-size: var(--text-kiosk-clock);
  font-weight: 300;
  line-height: 1;
  letter-spacing: -0.02em;
  color: #f5f0e8;
}

.screensaver-env {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  margin-top: var(--space-2);
}

.env-badge {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border-radius: var(--radius-pill);
  border: 1px solid #38322c;
  background: rgba(34, 31, 28, 0.78);
  color: #ede6dc;
  font-size: var(--text-sm);
  line-height: 1.2;
}

.env-badge strong {
  color: #f5f0e8;
  font-weight: 600;
}

.hum-pair {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: #c8bfb2;
}

.screensaver-summary {
  font-size: var(--text-sm);
  color: #d2c8ba;
}

.warn-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: #e6a832;
}

.wake-hint {
  margin-top: var(--space-3);
  font-size: var(--text-sm);
  color: #c8bfb2;
}

@media (prefers-reduced-motion: reduce) {
  .drift-toggle-btn {
    display: none;
  }
}

.drift-toggle-btn {
  position: fixed;
  right: max(var(--space-5), env(safe-area-inset-right, 0px));
  bottom: max(var(--space-5), env(safe-area-inset-bottom, 0px));
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: var(--touch-min);
  min-height: var(--touch-min);
  padding: 0 16px;
  border-radius: var(--radius-pill);
  border: 1px solid #4d453d;
  background: rgba(29, 26, 23, 0.9);
  color: #e5ddd2;
  font-size: var(--text-sm);
  font-weight: 500;
  line-height: 1.2;
}

.drift-toggle-btn[aria-pressed='true'] {
  border-color: var(--color-accent);
  color: #f48358;
}
</style>
