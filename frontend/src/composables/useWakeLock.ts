import { onUnmounted, ref } from 'vue';

export function useWakeLock() {
  const supported = ref(
    typeof navigator !== 'undefined' && 'wakeLock' in navigator && !!navigator.wakeLock,
  );
  const active = ref(false);

  let enabled = false;
  let acquiring = false;
  let hasGranted = false;
  let sentinel: WakeLockSentinel | null = null;
  let listenerAttached = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 2000;

  function cancelRetry(): void {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  // The OS can revoke a granted lock without hiding the page. Back off if
  // grants are short-lived, but leave permission denials to a user gesture.
  function onRelease(lock: WakeLockSentinel, since: number): void {
    if (sentinel !== lock) return;
    sentinel = null;
    active.value = false;
    if (!enabled || document.visibilityState !== 'visible') return;
    if (Date.now() - since >= 60_000) retryDelay = 2000;
    retryTimer = setTimeout(() => { void acquire(); }, retryDelay);
    retryDelay = Math.min(60_000, retryDelay * 2);
  }

  async function acquire(): Promise<boolean> {
    if (!supported.value || !enabled || acquiring || sentinel) return false;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      return false;
    }
    cancelRetry();
    acquiring = true;
    try {
      const obtained = await navigator.wakeLock.request('screen');
      if (!enabled || document.visibilityState !== 'visible') {
        await obtained.release().catch(() => {});
        return false;
      }
      sentinel = obtained;
      hasGranted = true;
      const since = Date.now();
      if (obtained.released) {
        onRelease(obtained, since);
        return false;
      }
      obtained.addEventListener('release', () => onRelease(obtained, since), { once: true });
      active.value = true;
      return true;
    } catch (err) {
      active.value = false;
      const name = err instanceof DOMException ? err.name : '';
      const permDenied =
        !hasGranted &&
        (name === 'NotAllowedError' || name === 'SecurityError' || name === 'NotSupportedError');
      if (!permDenied && enabled && typeof document !== 'undefined' && document.visibilityState === 'visible') {
        retryTimer = setTimeout(() => { void acquire(); }, retryDelay);
        retryDelay = Math.min(60_000, retryDelay * 2);
      }
      return false;
    } finally {
      acquiring = false;
    }
  }

  function handleVisibilityChange(): void {
    if (document.visibilityState !== 'visible') {
      cancelRetry();
      return;
    }
    if (enabled && !sentinel) {
      void acquire();
    }
  }

  function handleUserGesture(): void {
    if (enabled && !sentinel) {
      void acquire();
    }
  }

  async function enable(): Promise<void> {
    enabled = true;
    if (!listenerAttached && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      document.addEventListener('pointerdown', handleUserGesture, { passive: true });
      listenerAttached = true;
    }
    await acquire();
  }

  async function disable(): Promise<void> {
    enabled = false;
    hasGranted = false;
    cancelRetry();
    retryDelay = 2000;
    if (listenerAttached && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('pointerdown', handleUserGesture);
      listenerAttached = false;
    }
    const previous = sentinel;
    sentinel = null;
    active.value = false;
    if (previous) await previous.release().catch(() => {});
  }

  onUnmounted(() => {
    void disable();
  });

  return {
    supported,
    active,
    enable,
    disable,
  };
}
