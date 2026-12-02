import { onUnmounted, ref } from 'vue';

export function useWakeLock() {
  const supported = ref(
    typeof navigator !== 'undefined' && 'wakeLock' in navigator && !!navigator.wakeLock,
  );
  const active = ref(false);

  let enabled = false;
  let acquiring = false;
  let sentinel: WakeLockSentinel | null = null;
  let listenerAttached = false;

  async function acquire(): Promise<boolean> {
    if (!supported.value || !enabled || acquiring || sentinel) return false;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      return false;
    }
    acquiring = true;
    try {
      const obtained = await navigator.wakeLock.request('screen');
      if (!enabled) {
        await obtained.release().catch(() => {});
        return false;
      }
      sentinel = obtained;
      active.value = true;
      sentinel.addEventListener('release', () => {
        active.value = false;
        sentinel = null;
      });
      return true;
    } catch {
      active.value = false;
      return false;
    } finally {
      acquiring = false;
    }
  }

  function handleVisibilityChange(): void {
    if (document.visibilityState === 'visible' && enabled && !sentinel) {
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
    if (listenerAttached && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('pointerdown', handleUserGesture);
      listenerAttached = false;
    }
    if (sentinel) {
      try {
        await sentinel.release();
      } catch {
        // Ignore release errors
      }
      sentinel = null;
    }
    active.value = false;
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
