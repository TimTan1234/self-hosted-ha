import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { useMinBusy } from '@/composables/useMinBusy';

describe('useMinBusy', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('holds busy for the minimum time after a fast request', async () => {
    const loading = ref(false);
    const scope = effectScope();
    const busy = scope.run(() => useMinBusy(loading, 600))!;
    loading.value = true;
    await nextTick();
    expect(busy.value).toBe(true);
    vi.advanceTimersByTime(50);
    loading.value = false;
    await nextTick();
    expect(busy.value).toBe(true);
    vi.advanceTimersByTime(549);
    expect(busy.value).toBe(true);
    vi.advanceTimersByTime(1);
    expect(busy.value).toBe(false);
    scope.stop();
  });

  it('turns off at once after a slow request', async () => {
    const loading = ref(false);
    const scope = effectScope();
    const busy = scope.run(() => useMinBusy(loading, 600))!;
    loading.value = true;
    await nextTick();
    vi.advanceTimersByTime(900);
    loading.value = false;
    await nextTick();
    vi.advanceTimersByTime(0);
    expect(busy.value).toBe(false);
    scope.stop();
  });
});
