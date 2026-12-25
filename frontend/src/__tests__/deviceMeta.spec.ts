import { describe, expect, it } from 'vitest';
import type { SensorDevice } from '@/api/types';
import { formatActionChinese, formatSensorValue } from '@/utils/deviceMeta';

function sensor(patch: Partial<SensorDevice>): SensorDevice {
  return {
    alias: 'study.sensor', room: 'study', name: '读数', type: 'sensor',
    favorite: false, available: true, pending: false, actions: [], icon: null,
    last_changed: null, options: {}, value: 0, unit: null, device_class: null, ...patch,
  };
}

describe('formatActionChinese turn_on', () => {
  it('names the swatch, custom hex colour, brightness and colour temperature in the record', () => {
    expect(formatActionChinese('turn_on', { rgb: [118, 194, 224] })).toBe('开启 · 颜色 晴空蓝');
    expect(formatActionChinese('turn_on', { rgb: [12, 34, 255] })).toBe('开启 · 颜色 #0C22FF');
    expect(formatActionChinese('turn_on', { rgb: [300, -5, 12.6] })).toBe('开启 · 颜色 #FF000D');
    expect(formatActionChinese('turn_on', { brightness: 40, rgb: [232, 93, 42] })).toBe('开启 · 亮度 40% · 颜色 暖陶橙');
    expect(formatActionChinese('turn_on', { color_temp_k: 4016.4 })).toBe('开启 · 色温 4016K');
    expect(formatActionChinese('turn_on', {})).toBe('开启');
  });

  it('writes only 开启 for rgb values that are not three finite numbers', () => {
    for (const rgb of [[1, 2], [1, 2, 3, 4], ['a', 'b', 'c'], [1, 2, NaN], 'red', null]) {
      expect(formatActionChinese('turn_on', { rgb })).toBe('开启');
    }
  });
});

describe('charger status labels', () => {
  const raw: Array<[string, string]> = [
    ['charger_free', '空闲'],
    ['charger_insert', '已插枪'],
    ['charger_free_fault', '故障（未插枪）'],
    ['charger_wait', '等待充电'],
    ['charger_charging', '充电中'],
    ['charger_pause', '已暂停'],
    ['charger_end', '充电结束'],
    ['charger_fault', '故障'],
  ];

  it('shows Chinese for all eight raw Feyree states and leaves other values alone', () => {
    for (const [value, label] of raw) {
      expect(formatSensorValue(sensor({ value }))).toBe(label);
    }
    expect(formatSensorValue(sensor({ value: 'charger_xyz' }))).toBe('charger_xyz');
    expect(formatSensorValue(sensor({ value: 'mystery', unit: 'kW' }))).toBe('mysterykW');
    expect(formatSensorValue(sensor({ value: 24.5, unit: '°C' }))).toBe('24.5°C');
  });
});

it.each([
  [25, '预约 25 分钟后充电'],
  [641, '预约 10 小时 41 分钟后充电'],
  [60, '预约 1 小时后充电'],
] as const)('formats a charging delay of %i minutes', (delay_minutes, label) => {
  expect(formatActionChinese('schedule', { delay_minutes })).toBe(label);
});
