import { describe, expect, it } from 'vitest';
import type { SensorDevice } from '@/api/types';
import { readingKind, readValue } from '@/utils/insights';

function sensor(patch: Partial<SensorDevice>): SensorDevice {
  return {
    alias: 'study.sensor', room: 'study', name: '读数', type: 'sensor',
    favorite: false, available: true, pending: false, actions: [], icon: null,
    last_changed: null, options: {}, value: 0, unit: null, device_class: null, ...patch,
  };
}

describe('environment and energy sources', () => {
  it('keeps the equipment temperature out of room summaries', () => {
    expect(readingKind(sensor({ alias: 'other.nas_temperature', device_class: 'temperature' }))).toBeUndefined();
    expect(readingKind(sensor({ alias: 'study.temperature' }))).toBe('temperature');
    expect(readingKind(sensor({ device_class: 'pm25' }))).toBe('pm25');
  });

  it('distinguishes power, energy and charging sessions even without the HA class', () => {
    expect(readingKind(sensor({ unit: 'kW' }))).toBe('power');
    expect(readingKind(sensor({ unit: 'kWh' }))).toBe('energy');
    expect(readingKind(sensor({ alias: 'other.charger_session_energy', device_class: 'energy' }))).toBe('session');
    expect(readValue(sensor({ value: 'charging' }), 'status', false)).toBe('充电中');
  });

  it('retains real zeroes and hides missing or unconfirmed data', () => {
    expect(readValue(sensor({ value: '0', options: { precision: 2 } }), 'energy', false)).toBe('0.00');
    for (const value of [null, '', ' ', 'unknown', 'unavailable', NaN, Infinity]) {
      expect(readValue(sensor({ value }), 'power', false)).toBe('—');
    }
    expect(readValue(sensor({ value: 120 }), 'power', true)).toBe('待确认');
  });
});
