import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createThrottle } from '@/composables/useThrottle';

describe('createThrottle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-02T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces rapid calls within 200ms window and flushes exact final value', () => {
    const spy = vi.fn();
    const throttled = createThrottle(spy, 200);

    throttled.call(10); // leading invoke
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenLastCalledWith(10);

    vi.advanceTimersByTime(50);
    throttled.call(20);
    vi.advanceTimersByTime(50);
    throttled.call(30);
    expect(spy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(100); // reaches 200ms
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenLastCalledWith(30);

    // Immediate pointer release with final value
    vi.advanceTimersByTime(20);
    throttled.call(55);
    throttled.flush(62);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(spy).toHaveBeenLastCalledWith(62);

    vi.advanceTimersByTime(300);
    expect(spy).toHaveBeenCalledTimes(3);
  });
});
