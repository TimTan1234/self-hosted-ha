import { expect, it } from 'vitest';
import { commonPrefix, formatAttachedEntityValue, isMainReading, readingName } from '@/utils/deviceGroups';
import { formatActionChinese, formatFanMode, formatPresetMode } from '@/utils/deviceMeta';
import { extendHistory, holdHistory, readingNumber } from '@/utils/insights';

it('translates mixed-case presets and fan modes without changing unknown values', () => {
  for (const format of [formatPresetMode, formatFanMode]) {
    expect(['Direct Breeze', 'DIRECT MODE', 'straight wind', 'Natural Breeze', 'Natural MODE', 'natural wind',
      'Sleeping Mode', 'sleep mode', 'Night', 'Level1', 'LEVEL7', 'Level8', 'Mode'].map(format))
      .toEqual(['直吹', '直吹', '直吹', '自然风', '自然风', '自然风', '睡眠', '睡眠', '夜间', '1 档', '7 档', 'Level8', 'Mode']);
  }
  expect(formatFanMode('AUTO_LOW')).toBe('自动低风');
  expect(formatActionChinese('set_preset_mode', { preset_mode: 'Night' })).toBe('预设：夜间');
});

it('extends a single online sample to now exactly once', () => {
  const points = [{ t: 1, v: 0 }];
  extendHistory(points, false, 5);
  expect(points).toHaveLength(1);
  extendHistory(points, true, 5);
  extendHistory(points, true, 5);
  expect(points).toEqual([{ t: 1, v: 0 }, { t: 5, v: 0 }]);
});

it('keeps only usable uncategorized readings outside diagnostics', () => {
  const sample = { name: 'Reading', state: '0', entity_category: null, domain: 'sensor' };
  expect(isMainReading(sample)).toBe(true);
  expect(isMainReading({ ...sample, domain: 'binary_sensor', state: 'off' })).toBe(true);
  for (const change of [{ domain: 'switch' }, { state: 'unknown' }, { state: 'unavailable' },
    { entity_category: 'diagnostic' }, { entity_category: 'config' }, { name: 'Device * Mode' }]) {
    expect(isMainReading({ ...sample, ...change })).toBe(false);
  }
  expect(formatAttachedEntityValue({ ...sample, state: '2026-12-22T11:41:39.100', unit: null })).toBe('12/22 11:41');
  const prefix = commonPrefix(['Mi Fan Filter Filter Used Time', 'Mi Fan Flow']);
  expect(prefix).toBe('Mi Fan ');
  expect(readingName('Mi Fan Filter Filter Used Time', null, prefix)).toBe('滤芯已用');
  expect(readingName('Mi Fan Charge', 'battery', prefix)).toBe('电池');
  expect(formatAttachedEntityValue({ ...sample, state: '6.50099999999999', unit: 'kWh' })).toBe('6.5 kWh');
  expect(formatAttachedEntityValue({ ...sample, state: '6.5099', unit: null })).toBe('6.51');
});

it('shortens grouped child and entity names against the original device name', () => {
  const presence = '领普人体存在传感器 Human Body Sensor';
  const names = ['Illuminance', 'Has Someone Duration', 'No One Duration', '* Factory Settings Human Body Distance']
    .map(suffix => presence + ' ' + suffix);
  const prefix = commonPrefix(names);
  expect(names.map((name, index) => readingName(name, index ? null : 'illuminance', prefix, presence)))
    .toEqual(['照度', '有人时长', '无人时长', '* Factory Settings Human Body Distance']);
  expect(isMainReading({ domain: 'sensor', entity_category: null, state: '1', name: names[3]! })).toBe(false);
  const purifier = 'Mi Air Purifier 3/3H Air Purifier';
  expect(['temperature','humidity','pm25','Filter Filter Life Level','Filter Filter Used Time']
    .map(suffix => readingName(purifier + ' ' + suffix, suffix, 'Mi Air ', purifier)))
    .toEqual(['温度','湿度','PM2.5','滤芯余量','滤芯已用']);
  expect(readingName('Mi Air', null, 'Mi ', purifier)).toBe('Mi Air');
});

it('只翻译结尾，优先完整名称，正常故障值归入诊断', () => {
  expect(['a PRESENCE status', 'a status', 'x PM2.5', 'Status Test'].map(s => readingName(s, null, '')))
    .toEqual(['有人', '状态', 'PM2.5', 'Status Test']);
  for (const state of ['', '0', '1']) {
    expect(isMainReading({ name: 'Mi Device Fault', state, domain: 'sensor', entity_category: null })).toBe(state === '1');
  }
  expect(formatAttachedEntityValue({ domain: 'sensor', unit: '°C', state: '29.00' })).toBe('29°');
});

it('未指定精度时最多两位小数，附属电量达到 100 时最多一位', () => {
  expect(readingNumber(4.000362)).toBe('4');
  expect(readingNumber(0.126)).toBe('0.13');
  expect(formatAttachedEntityValue({ domain: 'sensor', unit: 'kWh', state: '103.95' })).toBe('104 kWh');
});

it('仅指定单位的长间隔保持前值，精度兼顾电量上限', () => {
  const points = [{ t: 0, v: 0 }, { t: 100, v: 1 }, { t: 300, v: 4 }];
  for (const unit of ['lx','W','kW','Wh','kWh']) {
    expect(holdHistory(points, unit, 4800)).toEqual([points[0], points[1], { t: 276, v: 1 }, points[2]]);
  }
  for (const unit of ['°','%','µg/m³']) expect(holdHistory(points, unit, 4800)).toEqual(points);
  expect(readingNumber(43)).toBe('43');
  expect(readingNumber(43, 1)).toBe('43.0');
  expect(readingNumber(100.256, 2, 'kWh')).toBe('100.3');
});
