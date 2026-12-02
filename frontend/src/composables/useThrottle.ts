import { onUnmounted } from 'vue';

export interface ThrottledFn<Args extends unknown[]> {
  call: (...args: Args) => void;
  flush: (...args: Args) => void;
  cancel: () => void;
}

export function createThrottle<Args extends unknown[]>(
  fn: (...args: Args) => void,
  waitMs = 200,
): ThrottledFn<Args> {
  let lastInvokeTime = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingArgs: Args | null = null;

  function cancel(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pendingArgs = null;
  }

  function invokeNow(args: Args): void {
    lastInvokeTime = Date.now();
    fn(...args);
  }

  function call(...args: Args): void {
    const now = Date.now();
    const elapsed = lastInvokeTime === 0 ? waitMs : now - lastInvokeTime;
    const remaining = waitMs - elapsed;

    if (remaining <= 0) {
      cancel();
      invokeNow(args);
      return;
    }

    pendingArgs = args;
    if (timer === null) {
      timer = setTimeout(() => {
        timer = null;
        if (pendingArgs !== null) {
          const toRun = pendingArgs;
          pendingArgs = null;
          invokeNow(toRun);
        }
      }, remaining);
    }
  }

  function flush(...args: Args): void {
    cancel();
    invokeNow(args);
  }

  return { call, flush, cancel };
}

export function useThrottle<Args extends unknown[]>(
  fn: (...args: Args) => void,
  waitMs = 200,
): ThrottledFn<Args> {
  const throttled = createThrottle(fn, waitMs);
  onUnmounted(() => throttled.cancel());
  return throttled;
}
