import { describe, expect, it } from 'vitest';
import type { SensorDevice } from '@/api/types';
import { defaultReading, readingRooms, readingKind, readValue } from '@/utils/insights';
import { formatAttachedEntityValue, formatChildSummaryBadges, formatHubChildValue } from '@/utils/deviceGroups';
import { formatSensorValue } from '@/utils/deviceMeta';
import { formatKioskReading } from '@/utils/kiosk';
import { environmentSummary, roomMetrics } from '@/utils/roomMetrics';

function sensor(patch: Partial<SensorDevice>): SensorDevice {
  return {
    alias: 'study.sensor', room: 'study', name: '读数', type: 'sensor',
    favorite: false, available: true, pending: false, actions: [], icon: null,
    last_changed: null, options: {}, value: 0, unit: null, device_class: null, ...patch,
  };
}

describe('environment and energy sources', () => {
  it('skips equipment and missing values when picking the ambient reading', () => {
    const sensors = [
      sensor({ alias: 'study.cpu_temperature', device_class: 'temperature', value: 67, unit: '°C' }),
      sensor({ alias: 'study.temperature', device_class: 'temperature', value: 'unavailable', unit: '°C' }),
      sensor({ alias: 'study.desk', device_class: 'temperature', value: -3.7, unit: '°C' }),
      sensor({ alias: 'study.humidity', value: '0', unit: '%' }),
      sensor({ alias: 'study.pm25', value: -1, unit: 'μg/m³' }),
    ];
    expect(environmentSummary(sensors)).toMatchObject({ tempText: '-3.7°C', humidityText: '0%' });
    expect(roomMetrics(sensors, () => true)).toEqual([
      { alias: 'study.desk', label: '温度', value: '-3.7°C' },
      { alias: 'study.humidity', label: '湿度', value: '0%' },
    ]);
    const rooms = readingRooms(Object.fromEntries(sensors.map(d => [d.alias, d])), () => false);
    expect(defaultReading(rooms.get('study')!)?.alias).toBe('study.desk');
    const outdoor = sensor({ alias: 'outdoor.temp', room: 'outdoor', device_class: 'temperature', value: 0, unit: '°C' });
    expect(environmentSummary([...sensors, outdoor], d => d.room === 'outdoor'))
      .toMatchObject({ tempText: '0°C', humidityText: undefined });
  });

  it('omits invalid PM2.5 in device groups, sensors, history and wall readings', () => {
    const pm = sensor({ alias: 'study.pm25', device_class: 'pm25', parent: 'study.purifier', unit: 'μg/m³' });
    for (const value of [-1, '-0.1', null, NaN, Infinity, '  Unavailable ', 'unknown', 'None', 'null', '  ']) {
      const d = { ...pm, value };
      expect(formatSensorValue(d)).toBe('--');
      expect(formatHubChildValue(d)).toBe('—');
      expect(formatAttachedEntityValue({ domain: 'sensor', device_class: 'pm25', state: String(value), unit: pm.unit })).toBe('—');
      expect(formatChildSummaryBadges('study.purifier', { [d.alias]: d })).toEqual([]);
      expect(readValue(d, 'pm25', false)).toBe('—');
      expect(formatKioskReading({ device: d.alias }, d)).toMatchObject({ valueText: '--' });
    }
    expect(formatKioskReading({ device: pm.alias }, { ...pm, value: '0' }))
      .toMatchObject({ valueText: '0', pm25Level: '优' });
  });

  it('uses consistent energy precision without adding a unit to missing readings', () => {
    const meter = sensor({ alias: 'study.energy', value: 12345.62, unit: 'kWh' });
    expect(formatSensorValue(meter)).toBe('12345.6kWh');
    expect(formatKioskReading({ device: meter.alias }, meter).valueText).toBe('12345.6');
    expect(readValue(meter, 'energy', false)).toBe('12345.6');
    expect(formatSensorValue({ ...meter, value: 'unavailable' })).toBe('--');
  });

  it('formats numeric strings with units while preserving unitless text codes', () => {
    const code = sensor({ value: '00123' });
    expect(formatSensorValue(code)).toBe('00123');
    expect(formatHubChildValue(code)).toBe('00123');
    expect(formatKioskReading({ device: code.alias }, code).valueText).toBe('00123');
    expect(formatSensorValue({ ...code, value: '123.456', unit: 'kWh' })).toBe('123.5kWh');
  });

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
