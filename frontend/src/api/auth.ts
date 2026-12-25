export const TOKEN_STORAGE_KEY = 'ha_auth_token';
export const WAKE_WORD_KEY = 'ha_wake_word_enabled';
export const HOME_FAVORITES_KEY = 'ha_home_favorites_v1';

const unauthorizedListeners = new Set<() => void>();
let memoryToken: string | null = null;
let storageFailed = false;

export function getToken(): string | null {
  try {
    const val = window.localStorage.getItem(TOKEN_STORAGE_KEY);
    if (val && val.trim()) {
      storageFailed = false;
      return val.trim();
    }
    return storageFailed ? memoryToken : null;
  } catch {
    storageFailed = true;
    return memoryToken;
  }
}

export function setToken(token: string): void {
  const normalized = token.trim();
  if (!normalized) return;
  const previous = getToken();
  memoryToken = normalized;
  try {
    if (normalized !== previous) {
      window.localStorage.removeItem(WAKE_WORD_KEY);
      window.localStorage.removeItem(HOME_FAVORITES_KEY);
    }
    window.localStorage.setItem(TOKEN_STORAGE_KEY, normalized);
    storageFailed = false;
  } catch {
    storageFailed = true;
  }
}

export function clearToken(): void {
  memoryToken = null;
  storageFailed = false;
  try {
    window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    window.localStorage.removeItem(WAKE_WORD_KEY);
    window.localStorage.removeItem(HOME_FAVORITES_KEY);
  } catch {
    // Keep memoryToken cleared even when storage access fails
  }
}

export function consumeUrlToken(win: Window = window): string | null {
  try {
    const url = new URL(win.location.href);
    const param = url.searchParams.get('token');
    if (param === null) return null;

    const trimmed = param.trim();
    if (trimmed) {
      setToken(trimmed);
    }

    url.searchParams.delete('token');
    const cleanUrl = `${url.pathname}${url.search}${url.hash}`;
    win.history.replaceState(win.history.state, '', cleanUrl);
    return trimmed || null;
  } catch {
    return null;
  }
}

export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

export function notifyUnauthorized(): void {
  for (const listener of unauthorizedListeners) {
    listener();
  }
}
