import { describe, expect, it } from 'vitest';
import { easeOutQuart, easeOutQuint, rubberBand, solveSpring } from '@/spatial/motion';

describe('spatial motion math', () => {
  it('easeOutQuart and easeOutQuint clamp, match boundaries, and rise monotonically', () => {
    for (const fn of [easeOutQuart, easeOutQuint]) {
      expect(fn(-0.2)).toBe(0);
      expect(fn(0)).toBe(0);
      expect(fn(1)).toBe(1);
      expect(fn(1.4)).toBe(1);
      expect(fn(0.25)).toBeGreaterThan(0.25);
      let prev = -1;
      for (let i = 0; i <= 20; i++) {
        const value = fn(i / 20);
        expect(value).toBeGreaterThanOrEqual(prev);
        prev = value;
      }
    }
    expect(easeOutQuint(0.25)).toBeGreaterThan(easeOutQuart(0.25));
  });

  it('rubberBand is odd, monotonic, and strictly bounded by limit', () => {
    expect(rubberBand(0, 18.5)).toBe(0);
    expect(rubberBand(-10, 18.5)).toBeCloseTo(-rubberBand(10, 18.5));
    expect(rubberBand(100, 18.5)).toBeLessThanOrEqual(18.5);
    expect(rubberBand(100, 18.5)).toBeGreaterThan(18);
    expect(rubberBand(5, 18.5)).toBeGreaterThan(rubberBand(2, 18.5));
    expect(rubberBand(10, 0)).toBe(0);
  });

  it('solveSpring settles critically damped zoom smoothly within bounded duration', () => {
    const spring = solveSpring(0.36, 1, -0.5, 0, 0.001, 0.0005);
    expect(spring.position(0)).toBeCloseTo(-0.5);
    expect(spring.velocity(0)).toBeCloseTo(0);
    expect(spring.duration).toBeGreaterThan(100);
    expect(spring.duration).toBeLessThanOrEqual(900);
    // Critically damped spring from rest should never overshoot past 0
    for (let t = 0; t <= spring.duration; t += 10) {
      expect(spring.position(t)).toBeLessThanOrEqual(1e-9);
    }
    expect(Math.abs(spring.position(spring.duration))).toBeLessThanOrEqual(0.001);
  });

  it('solveSpring preserves initial velocity and settles underdamped rotation cleanly', () => {
    const spring = solveSpring(0.34, 0.88, 12, -0.08, 0.03, 0.002);
    expect(spring.position(0)).toBeCloseTo(12);
    expect(spring.velocity(0)).toBeCloseTo(-0.08);
    expect(spring.duration).toBeGreaterThan(100);
    expect(spring.duration).toBeLessThanOrEqual(900);
    expect(Math.abs(spring.position(spring.duration))).toBeLessThanOrEqual(0.03);
    expect(Math.abs(spring.velocity(spring.duration))).toBeLessThanOrEqual(0.002);
  });

  it('solveSpring returns immediate rest curve when already within tolerance', () => {
    const spring = solveSpring(0.36, 1, 0.0001, 0, 0.001, 0.0005);
    expect(spring.duration).toBe(1);
    expect(spring.position(0)).toBe(0);
    expect(spring.velocity(0)).toBe(0);
  });
});
