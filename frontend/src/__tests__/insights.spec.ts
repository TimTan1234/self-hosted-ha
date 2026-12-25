import { describe, expect, it } from 'vitest';
import type { SensorDevice } from '@/api/types';
import { defaultReading, readingRooms, readingKind, readValue } from '@/utils/insights';

function sensor(patch: Partial<SensorDevice>): SensorDevice {
  return {
    alias: 'study.sensor', room: 'study', name: '读数', type: 'sensor',
    favorite: false, available: true, pending: false, actions: [], icon: null,
    last_changed: null, options: {}, value: 0, unit: null, device_class: null, ...patch,
  };
}

describe('environment and energy sources', () => {
  it('groups meters with sensors, ignores raw attributes and defaults to temperature then history', () => {
    const list = [
      sensor({ alias: 'raw', name: 'Seq-Safe' }),
      sensor({ alias: 'study.power', device_class: 'power' }),
      sensor({ alias: 'study.temperature' }),
      sensor({ alias: 'garage.charger_status', room: 'garage' }),
      sensor({ alias: 'garage.charger_session_energy', room: 'garage' }),
    ];
    const groups = readingRooms(Object.fromEntries(list.map(d => [d.alias, d])), () => false);
    expect(groups.get('study')).toHaveLength(2);
    expect(defaultReading(groups.get('study')!)?.kind).toBe('temperature');
    expect(defaultReading(groups.get('garage')!)?.kind).toBe('session');
  });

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

  it('shows Chinese for every raw charger state in the status reading', () => {
    const labels: Record<string, string> = {
      charger_free: '空闲', charger_insert: '已插枪', charger_free_fault: '故障（未插枪）',
      charger_wait: '等待充电', charger_charging: '充电中', charger_pause: '已暂停',
      charger_end: '充电结束', charger_fault: '故障',
    };
    for (const [value, label] of Object.entries(labels)) {
      expect(readValue(sensor({ value }), 'status', false)).toBe(label);
    }
    expect(readValue(sensor({ value: 'mystery_state' }), 'status', false)).toBe('mystery_state');
  });

  it('retains real zeroes and hides missing or unconfirmed data', () => {
    expect(readValue(sensor({ value: '0', options: { precision: 2 } }), 'energy', false)).toBe('0.00');
    for (const value of [null, '', ' ', 'unknown', 'unavailable', NaN, Infinity]) {
      expect(readValue(sensor({ value }), 'power', false)).toBe('—');
    }
    expect(readValue(sensor({ value: 120 }), 'power', true)).toBe('—');
  });
});
