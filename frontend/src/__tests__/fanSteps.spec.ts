import { describe, expect, it } from 'vitest';
import { fanPctToStepIndex, fanStepIndexToPct } from '@/utils/deviceMeta';

describe('fan step <-> percentage', () => {
  it('sends the upper bound of each speed', () => {
    expect([1, 2, 3].map((i) => fanStepIndexToPct(i, 3))).toEqual([33, 66, 100]);
    expect([1, 2, 3, 4].map((i) => fanStepIndexToPct(i, 4))).toEqual([25, 50, 75, 100]);
    expect([1, 2, 3, 4, 5].map((i) => fanStepIndexToPct(i, 5))).toEqual([20, 40, 60, 80, 100]);
    expect(fanStepIndexToPct(0, 3)).toBe(0);
  });

  it.each([3, 4, 5, 6])('round-trips and matches HA ceil mapping for %i speeds', (count) => {
    for (let i = 1; i <= count; i += 1) {
      const pct = fanStepIndexToPct(i, count);
      expect(fanPctToStepIndex(pct, count)).toBe(i);
      expect(Math.ceil((pct * count) / 100)).toBe(i);
    }
  });

  it('reads HA reported 67 and 66 as speed 2 of 3', () => {
    expect(fanPctToStepIndex(66, 3)).toBe(2);
    expect(fanPctToStepIndex(67, 3)).toBe(2);
  });
});
