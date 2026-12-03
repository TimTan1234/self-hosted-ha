import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { ActionResult } from '@/api/types';
import { type LightFixture, normalizeLightFixture } from '@/utils/lightFixture';

export type ThemePreference = 'system' | 'light' | 'dark';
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
export const LIGHT_FIXTURES_STORAGE_KEY = 'ha_light_fixtures';

function readStoredLightFixtures(): Record<string, LightFixture> {
  try {
    const raw = window.localStorage.getItem(LIGHT_FIXTURES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, LightFixture> = {};
    for (const [alias, val] of Object.entries(parsed)) {
      const normalized = normalizeLightFixture(val);
      if (alias && normalized) out[alias] = normalized;
    }
    return out;
  } catch {
    return {};
  }
}

function saveStoredLightFixtures(map: Record<string, LightFixture>): void {
  try {
    if (Object.keys(map).length === 0) {
      window.localStorage.removeItem(LIGHT_FIXTURES_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LIGHT_FIXTURES_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage access failure
  }
}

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
  const darkHex = night ? '#110F0D' : '#151311';
  const lightHex = '#F3EFE7';
  const lightMeta = document.querySelector('meta[name="theme-color"][media*="light"]');
  const darkMeta = document.querySelector('meta[name="theme-color"][media*="dark"]');

  if (themeAttr === 'light') {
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
  } else {
    delete document.documentElement.dataset.kiosk;
  }
}

let toastSeq = 0;

export const useUiStore = defineStore('ui', () => {
  const theme = ref<ThemePreference>(readStoredTheme());
  const nightOverride = ref<boolean | null>(null);
  const isNight = ref<boolean>(isNightHour());
  const kioskMode = ref(false);
  const kioskRoom = ref<string | null>(null);
  const screensaverActive = ref(false);
  const toasts = ref<ToastItem[]>([]);
  const tokenName = ref<string | null>(null);
  const chargerConsoleUrl = ref<string>(readStoredChargerConsoleUrl());
  const lightFixtures = ref<Record<string, LightFixture>>(readStoredLightFixtures());
  const pwaNeedRefresh = ref(false);
  const pwaUpdateHandler = ref<(() => Promise<void> | void) | null>(null);

  const toastTimers = new Map<string, ReturnType<typeof setTimeout>>();

  function setTheme(next: ThemePreference): void {
    theme.value = next;
    saveStoredTheme(next);
    applyThemeToDom(next);
  }

  function refreshCircadian(now: Date = new Date()): void {
    const night = nightOverride.value !== null ? nightOverride.value : isNightHour(now);
    isNight.value = night;
    applyCircadianToDom(night);
  }

  function setNightPreview(enabled: boolean): void {
    nightOverride.value = enabled;
    isNight.value = enabled;
    applyCircadianToDom(enabled);
  }

  function setKiosk(active: boolean, roomId: string | null = null): void {
    kioskMode.value = active;
    kioskRoom.value = active && roomId ? roomId : null;
    if (!active) {
      screensaverActive.value = false;
    }
    applyKioskToDom(active);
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

  function getLightFixtureOverride(alias: string): LightFixture | null {
    return lightFixtures.value[alias] ?? null;
  }

  function setLightFixtureOverride(alias: string, fixture: LightFixture | null): void {
    if (!alias) return;
    const next = { ...lightFixtures.value };
    if (fixture === null) {
      delete next[alias];
    } else {
      next[alias] = fixture;
    }
    lightFixtures.value = next;
    saveStoredLightFixtures(next);
  }

  function extractTokenNameFromSource(source: string): void {
    if (!source.startsWith('user:')) return;
    const extracted = source.slice('user:'.length).trim();
    if (extracted) {
      tokenName.value = extracted;
    }
  }

  function dismissToast(id: string): void {
    const timer = toastTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      toastTimers.delete(id);
    }
    toasts.value = toasts.value.filter((t) => t.id !== id);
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
    for (const evicted of nextToasts.slice(5)) {
      const evictedTimer = toastTimers.get(evicted.id);
      if (evictedTimer !== undefined) {
        clearTimeout(evictedTimer);
        toastTimers.delete(evicted.id);
      }
    }
    toasts.value = nextToasts.slice(0, 5);

    const ttl = options.durationMs ?? (options.items?.length ? 8000 : 4500);
    if (ttl > 0) {
      const timer = setTimeout(() => {
        dismissToast(id);
      }, ttl);
      toastTimers.set(id, timer);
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

    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const next: ThemePreference =
        event.newValue === 'light' || event.newValue === 'dark' ? event.newValue : 'system';
      theme.value = next;
      applyThemeToDom(next);
    };

    window.addEventListener('storage', onStorage);
    const interval = setInterval(() => refreshCircadian(), 60_000);

    return () => {
      window.removeEventListener('storage', onStorage);
      clearInterval(interval);
    };
  }

  function reset(): void {
    for (const timer of toastTimers.values()) {
      clearTimeout(timer);
    }
    toastTimers.clear();
    toasts.value = [];
    tokenName.value = null;
  }

  return {
    theme,
    isNight,
    nightOverride,
    kioskMode,
    kioskRoom,
    screensaverActive,
    toasts,
    tokenName,
    chargerConsoleUrl,
    lightFixtures,
    pwaNeedRefresh,
    setTheme,
    refreshCircadian,
    setNightPreview,
    setKiosk,
    setTokenName,
    setChargerConsoleUrl,
    getLightFixtureOverride,
    setLightFixtureOverride,
    extractTokenNameFromSource,
    pushToast,
    dismissToast,
    setPwaUpdate,
    triggerPwaUpdate,
    setScreensaverActive,
    initThemeSync,
    reset,
  };
});
