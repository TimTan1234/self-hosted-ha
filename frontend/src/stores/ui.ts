import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { ActionResult } from '@/api/types';

export type ThemePreference = 'system' | 'light' | 'dark';
export type Garage3dMode = 'car' | 'room';
export type ToastVariant = 'info' | 'success' | 'warning' | 'error';

export interface ToastItem {
  id: string;
  title: string;
  variant: ToastVariant;
  items?: ActionResult[];
  createdAt: number;
}

export const THEME_STORAGE_KEY = 'ha_theme';
export const CHARGER_CONSOLE_URL_KEY = 'ha_charger_console_url';
export const MOTION_IDLE_MS = 10_000;
export function sanitizeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    // Reject invalid URLs
  }
  return null;
}

function readStoredChargerConsoleUrl(): string {
  try {
    const val = window.localStorage.getItem(CHARGER_CONSOLE_URL_KEY) ?? '';
    return sanitizeHttpUrl(val) ?? '';
  } catch {
    return '';
  }
}

function saveStoredChargerConsoleUrl(url: string): void {
  try {
    if (!url) {
      window.localStorage.removeItem(CHARGER_CONSOLE_URL_KEY);
    } else {
      window.localStorage.setItem(CHARGER_CONSOLE_URL_KEY, url);
    }
  } catch {
    // Ignore storage access failure
  }
}

function readStoredTheme(): ThemePreference {
  try {
    const val = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (val === 'light' || val === 'dark' || val === 'system') return val;
  } catch {
    // Ignore storage access failure
  }
  return 'system';
}

function saveStoredTheme(theme: ThemePreference): void {
  try {
    if (theme === 'system') {
      window.localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    }
  } catch {
    // Ignore storage access failure
  }
}

export function isNightHour(date: Date = new Date()): boolean {
  const hour = date.getHours();
  return hour >= 22 || hour < 7;
}

export function syncThemeColorMeta(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const themeAttr = root.dataset.theme;
  const night = root.dataset.circadian === 'night';
  const darkHex = night ? '#060708' : '#0A0B0D';
  const lightHex = night ? '#DFE2E7' : '#EEF0F3';
  const lightMeta = document.querySelector('meta[name="theme-color"][media*="light"]');
  const darkMeta = document.querySelector('meta[name="theme-color"][media*="dark"]');

  if (night && root.dataset.kiosk === 'true') {
    lightMeta?.setAttribute('content', darkHex);
    darkMeta?.setAttribute('content', darkHex);
  } else if (themeAttr === 'light') {
    lightMeta?.setAttribute('content', lightHex);
    darkMeta?.setAttribute('content', lightHex);
  } else if (themeAttr === 'dark') {
    lightMeta?.setAttribute('content', darkHex);
    darkMeta?.setAttribute('content', darkHex);
  } else {
    lightMeta?.setAttribute('content', lightHex);
    darkMeta?.setAttribute('content', darkHex);
  }
}

export function applyThemeToDom(theme: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (theme === 'system') {
    delete root.dataset.theme;
    meta?.setAttribute('content', 'light dark');
  } else {
    root.dataset.theme = theme;
    meta?.setAttribute('content', theme);
  }
  syncThemeColorMeta();
}

export function applyCircadianToDom(night: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.circadian = night ? 'night' : 'day';
  syncThemeColorMeta();
}

export function applyKioskToDom(active: boolean): void {
  if (typeof document === 'undefined') return;
  if (active) {
    document.documentElement.dataset.kiosk = 'true';
    document.documentElement.dataset.motionIdle = 'true';
  } else {
    delete document.documentElement.dataset.kiosk;
  }
  syncThemeColorMeta();
}

let toastSeq = 0;

export const useUiStore = defineStore('ui', () => {
  const spatial = ref(true);
  try { spatial.value = localStorage.getItem('ha_view') !== 'cards'; } catch { /* Storage is optional. */ }
  function selectView(value: boolean) {
    spatial.value = value;
    try { localStorage.setItem('ha_view', value ? '3d' : 'cards'); } catch { /* Session only. */ }
  }
  const garage3dMode = ref<Garage3dMode>('car');
  try { garage3dMode.value = localStorage.getItem('ha_garage_3d') === 'room' ? 'room' : 'car'; } catch { /* Storage is optional. */ }
  function selectGarage3dMode(mode: Garage3dMode) {
    garage3dMode.value = mode;
    try { localStorage.setItem('ha_garage_3d', mode); } catch { /* Session only. */ }
  }
  const theme = ref<ThemePreference>(readStoredTheme());
  const systemPrefersDark = ref(false);
  const isDarkActive = computed(() => theme.value === 'dark' || (theme.value === 'system' && systemPrefersDark.value));
  const nightOverride = ref<boolean | null>(null);
  const isNight = ref<boolean>(isNightHour());
  const favoritesOpen = ref(false);
  const kioskMode = ref(false);
  const displayDark = computed(() => isDarkActive.value || (kioskMode.value && isNight.value));
  const kioskRoom = ref<string | null>(null);
  const screensaverActive = ref(false);
  const toasts = ref<ToastItem[]>([]);
  const tokenName = ref<string | null>(null);
  const chargerConsoleUrl = ref<string>(readStoredChargerConsoleUrl());
  const pwaNeedRefresh = ref(false);
  const pwaUpdateHandler = ref<(() => Promise<void> | void) | null>(null);

  const toastTimers = new Map<string, {
    timer?: ReturnType<typeof setTimeout>;
    remaining: number;
    started: number;
    holds: Set<string>;
  }>();
  let motionIdleTimer: ReturnType<typeof setTimeout> | undefined;
  let motionSyncActive = false;

  function clearMotionIdleTimer(): void {
    if (motionIdleTimer !== undefined) {
      clearTimeout(motionIdleTimer);
      motionIdleTimer = undefined;
    }
  }

  function pauseMotion(): void {
    clearMotionIdleTimer();
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.motionIdle = 'true';
  }

  function wakeMotion(): void {
    if (typeof document === 'undefined') return;
    if (kioskMode.value || document.documentElement.dataset.kiosk === 'true' || document.hidden) {
      pauseMotion();
      return;
    }
    if ('motionIdle' in document.documentElement.dataset) {
      delete document.documentElement.dataset.motionIdle;
    }
    clearMotionIdleTimer();
    motionIdleTimer = setTimeout(() => {
      motionIdleTimer = undefined;
      document.documentElement.dataset.motionIdle = 'true';
    }, MOTION_IDLE_MS);
  }

  function setTheme(next: ThemePreference): void {
    theme.value = next;
    saveStoredTheme(next);
    applyThemeToDom(next);
  }

  function toggleTheme(): void {
    const next = isDarkActive.value ? 'light' : 'dark';
    setTheme(next);
  }

  function refreshCircadian(now: Date = new Date()): void {
    const night = nightOverride.value !== null ? nightOverride.value : isNightHour(now);
    isNight.value = night;
    applyCircadianToDom(night);
  }

  function setNightPreview(enabled: boolean | null): void {
    nightOverride.value = enabled;
    refreshCircadian();
  }

  function setKiosk(active: boolean, roomId: string | null = null): void {
    kioskMode.value = active;
    kioskRoom.value = active && roomId ? roomId : null;
    if (!active) {
      screensaverActive.value = false;
    }
    applyKioskToDom(active);
    if (active) {
      pauseMotion();
    } else if (motionSyncActive) {
      wakeMotion();
    }
  }

  function setScreensaverActive(active: boolean): void {
    screensaverActive.value = active;
  }

  function setTokenName(name: string | null): void {
    tokenName.value = name;
  }

  function setChargerConsoleUrl(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed) {
      chargerConsoleUrl.value = '';
      saveStoredChargerConsoleUrl('');
      return true;
    }
    const safe = sanitizeHttpUrl(trimmed);
    if (!safe) return false;
    chargerConsoleUrl.value = safe;
    saveStoredChargerConsoleUrl(safe);
    return true;
  }

  function extractTokenNameFromSource(source: string): void {
    if (!source.startsWith('user:')) return;
    const extracted = source.slice('user:'.length).trim();
    if (extracted) {
      tokenName.value = extracted;
    }
  }

  function clearToastTimer(id: string): void {
    clearTimeout(toastTimers.get(id)?.timer);
    toastTimers.delete(id);
  }

  function dismissToast(id: string): void {
    clearToastTimer(id);
    toasts.value = toasts.value.filter(t => t.id !== id);
  }

  function scheduleToast(id: string): void {
    const clock = toastTimers.get(id);
    if (!clock || clock.holds.size || clock.timer !== undefined) return;
    clock.started = Date.now();
    clock.timer = setTimeout(() => dismissToast(id), clock.remaining);
  }

  function holdToast(id: string, reason: 'hover' | 'focus' | 'details', hold: boolean): void {
    const clock = toastTimers.get(id);
    if (!clock) return;
    if (hold) {
      clock.holds.add(reason);
      if (clock.timer !== undefined) {
        clearTimeout(clock.timer);
        clock.timer = undefined;
        clock.remaining = Math.max(0, clock.remaining - (Date.now() - clock.started));
      }
    } else {
      clock.holds.delete(reason);
      scheduleToast(id);
    }
  }

  function pushToast(
    title: string,
    variant: ToastVariant = 'info',
    options: { items?: ActionResult[]; durationMs?: number } = {},
  ): string {
    toastSeq += 1;
    const id = `toast-${toastSeq}`;
    const item: ToastItem = {
      id,
      title,
      variant,
      items: options.items,
      createdAt: Date.now(),
    };
    const nextToasts = [item, ...toasts.value];
    for (const evicted of nextToasts.slice(5)) clearToastTimer(evicted.id);
    toasts.value = nextToasts.slice(0, 5);

    const ttl = options.durationMs ?? (options.items?.length ? 8000 : 4500);
    if (ttl > 0) {
      toastTimers.set(id, { started: 0, remaining: ttl, holds: new Set() });
      scheduleToast(id);
    }
    return id;
  }

  function setPwaUpdate(needRefresh: boolean, applyFn?: () => Promise<void> | void): void {
    pwaNeedRefresh.value = needRefresh;
    if (applyFn !== undefined) {
      pwaUpdateHandler.value = applyFn;
    }
  }

  async function triggerPwaUpdate(): Promise<void> {
    const fn = pwaUpdateHandler.value;
    pwaNeedRefresh.value = false;
    if (fn) {
      await fn();
    }
  }

  function initThemeSync(): () => void {
    applyThemeToDom(theme.value);
    refreshCircadian();
    const colorScheme = window.matchMedia('(prefers-color-scheme: dark)');
    systemPrefersDark.value = colorScheme.matches;
    const onColorSchemeChange = (event: MediaQueryListEvent) => {
      systemPrefersDark.value = event.matches;
    };
    colorScheme.addEventListener('change', onColorSchemeChange);

    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const next: ThemePreference =
        event.newValue === 'light' || event.newValue === 'dark' ? event.newValue : 'system';
      theme.value = next;
      applyThemeToDom(next);
    };

    window.addEventListener('storage', onStorage);
    motionSyncActive = true;
    if (
      kioskMode.value ||
      document.documentElement.dataset.kiosk === 'true' ||
      window.location.pathname.startsWith('/kiosk')
    ) {
      pauseMotion();
    } else {
      wakeMotion();
    }
    const motionEvents = ['pointerdown', 'touchstart', 'keydown', 'scroll', 'wheel'] as const;
    for (const eventName of motionEvents) {
      window.addEventListener(eventName, wakeMotion, { capture: true, passive: true });
    }
    const onVisibilityChange = () => {
      refreshCircadian();
      if (document.hidden) pauseMotion();
      else wakeMotion();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    const interval = setInterval(() => refreshCircadian(), 60_000);

    return () => {
      motionSyncActive = false;
      clearMotionIdleTimer();
      for (const eventName of motionEvents) {
        window.removeEventListener(eventName, wakeMotion, { capture: true });
      }
      delete document.documentElement.dataset.motionIdle;
      window.removeEventListener('storage', onStorage);
      colorScheme.removeEventListener('change', onColorSchemeChange);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearInterval(interval);
    };
  }

  function reset(): void {
    clearMotionIdleTimer();
    for (const clock of toastTimers.values()) {
      clearTimeout(clock.timer);
    }
    toastTimers.clear();
    toasts.value = [];
    tokenName.value = null;
  }

  return {
    theme, spatial, selectView, garage3dMode, selectGarage3dMode,
    isDarkActive, displayDark,
    isNight,
    nightOverride,
    favoritesOpen,
    kioskMode,
    kioskRoom,
    screensaverActive,
    toasts,
    tokenName,
    chargerConsoleUrl,
    pwaNeedRefresh,
    setTheme,
    toggleTheme,
    refreshCircadian,
    setNightPreview,
    setKiosk,
    setTokenName,
    setChargerConsoleUrl,
    extractTokenNameFromSource,
    pushToast,
    dismissToast,
    holdToast,
    setPwaUpdate,
    triggerPwaUpdate,
    setScreensaverActive,
    initThemeSync,
    reset,
  };
});
