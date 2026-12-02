import { describe, expect, it } from 'vitest';
import { kelvinToRgb, mixRgb, perceptualLum, rgbStr } from '@/utils/colorTemp';

describe('colorTemp utilities', () => {
  it('maps Kelvin temperatures to physically accurate RGB values', () => {
    const warm = kelvinToRgb(2000);
    expect(warm.r).toBe(255);
    expect(warm.r).toBeGreaterThan(warm.g);
    expect(warm.g).toBeGreaterThan(warm.b);

    const neutral = kelvinToRgb(4000);
    expect(neutral.r).toBe(255);
    expect(neutral.b).toBeGreaterThan(warm.b);

    const cool = kelvinToRgb(6500);
    expect(cool.r).toBe(255);
    expect(cool.g).toBeGreaterThan(240);
    expect(cool.b).toBeGreaterThan(240);
  });

  it('clamps extreme Kelvin values and defaults cleanly on null', () => {
    expect(kelvinToRgb(null)).toEqual(kelvinToRgb(3400));
    expect(kelvinToRgb(100)).toEqual(kelvinToRgb(1000));
    expect(kelvinToRgb(90_000)).toEqual(kelvinToRgb(40_000));
  });

  it('computes monotonic perceptual luminance and RGB mixing', () => {
    expect(perceptualLum(false, 90)).toBe(0);
    expect(perceptualLum(true, 0)).toBe(0);
    expect(perceptualLum(true, 100)).toBe(1);
    expect(perceptualLum(true, 50)).toBeLessThan(perceptualLum(true, 80));

    const mid = mixRgb({ r: 0, g: 100, b: 200 }, { r: 100, g: 200, b: 0 }, 0.5);
    expect(mid).toEqual({ r: 50, g: 150, b: 100 });
    expect(rgbStr(mid)).toBe('rgb(50, 150, 100)');
    expect(rgbStr(mid, 0.5)).toBe('rgba(50, 150, 100, 0.500)');
  });
});
