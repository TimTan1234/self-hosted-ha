import { describe, it, expect } from 'vitest';
import type { AutomationRule, ActivityItem, Device } from '@/api/types';
import { sortedRules, triggerText } from '@/utils/automation';
import { mergeAdjustments, sceneFailures, sceneSuffix } from '@/utils/activity';

const base = { room: 'study', favorite: false, icon: null, options: {}, actions: [], available: true, last_changed: null, pending: false };
const devices: Record<string, Device> = {
  motion: { ...base, alias: 'motion', active: false, name: '后院人体传感器', type: 'binary_sensor', device_class: 'motion' },
  light: { ...base, alias: 'light', name: '台灯', type: 'light' },
};

describe('automation descriptions', () => {
  it.each([
    ['time at 23:30', '每天 23:30'],
    ['time at 07:30 on mon,tue,wed,thu,fri', '工作日 07:30'],
    ['time sunset', '日落时'],
    ['time sunset -15min', '日落前 15 分钟'],
    ['time sunrise +10min jitter=0..10min', '日出后 10 分钟，随机推迟 0–10 分钟'],
    ["time cron '0 8 * * *'", '按计划 0 8 * * *'],
    ['state motion to=True for=300s', '后院人体传感器 有人 5 分钟'],
    ['state light attr=brightness from=10 to=20', '台灯 亮度 从 10 变为 20'],
    ['debounce 5s', '稳定 5 秒后'],
    ['throttle 60s', '至少间隔 1 分钟'],
    ['HA trigger', '由 Home Assistant 触发'],
    ['unknown trigger', 'unknown trigger'],
  ])('%s', (raw, label) => expect(triggerText(raw, devices)).toBe(label));

  it('puts failures first without reordering peers', () => {
    const rule: AutomationRule = { description: null, module: '', triggers: [], enabled: true, last_run: null,
      last_result: null, last_error: null, last_duration_ms: null, run_count: 0, error_count: 0, skipped_count: 0,
      load_error: null, name: 'default' };
    const rules = [{ ...rule, name: 'a' }, { ...rule, name: 'b', last_result: 'error' }, { ...rule, name: 'c', load_error: 'error' }];
    expect(sortedRules(rules).map(r => r.name)).toEqual(['b', 'c', 'a']);
  });
});

describe('activity', () => {
  const last: ActivityItem = { id: 1, latency_ms: null, context_id: null, error: null, message: null, kind: 'action', alias: 'light', action: 'set_brightness', source: 'user:a', ok: true,
    ts: '2026-12-22T10:02:00Z', params: { brightness: 70 } };
  it('handles scene summaries and legacy counts', () => {
    const row = { ...last, source: 'auto:off', kind: 'action', ok: true };
    const failed = { ...row, ok: false };
    const summary = { ...failed, kind: 'scene_auto', action: 'off', params: {}, message: "scene '离开游戏室' run (8/9 ok)" };
    expect(sceneSuffix(summary)).toBe(' 1 项未完成');
    expect(sceneSuffix({ ...summary, message: null })).toBe(' 没有全部完成');
    expect(mergeAdjustments([summary, row])).toEqual([summary]);
    expect(mergeAdjustments([summary, failed])).toEqual([summary, failed]);
    const listed = { ...summary, params: { failures: [failed] } };
    expect(mergeAdjustments([listed, failed])).toEqual([listed]);
    expect(mergeAdjustments([row])).toEqual([row]);
    const manual = { ...row, source: 'scene:off' };
    for (const offset of [-1, 120000, 120001]) {
      const result = { ...summary, kind: 'scene', ts: new Date(Date.parse(row.ts) + offset).toISOString() };
      expect(mergeAdjustments([result, manual])).toEqual(offset === 120000 ? [result] : [result, manual]);
    }
  });
  const first = { ...last, ts: '2026-12-22T10:01:00Z', params: { brightness: 20 } };
  it('retains the last sample, ignoring superseded changes', () => {
    expect(mergeAdjustments([last, { ...last, ok: false, error: 'superseded' }, first])).toEqual([last]);
    expect(mergeAdjustments([{ ...last, ok: false }, first])).toEqual([{ ...last, ok: false }]);
  });
  it('separates sources, actions, devices, switches and distant changes', () => {
    for (const patch of [{ alias: 'fan' }, { source: 'user:b' }, { action: 'set_volume' },
      { ts: '2026-12-22T10:00:59Z' }]) expect(mergeAdjustments([last, { ...first, ...patch }])).toHaveLength(2);
    const preset = { ...last, action: 'set_preset_mode', params: { preset_mode: 'auto' } };
    expect(mergeAdjustments([preset, { ...preset, params: { preset_mode: 'sleep' } }])).toEqual([preset]);
    const on = { ...last, action: 'turn_on' };
    expect(mergeAdjustments([on, on])).toHaveLength(2);
    expect(mergeAdjustments([last, on, first])).toHaveLength(3);
  });
  it('groups shared failure reasons', () => {
    const failures = ['light', 'motion'].map(alias => ({ alias, error: 'offline' }));
    expect(sceneFailures({ ...last, ok: false, params: { failures } }, devices)).toEqual({ count: 2, detail: '台灯、后院人体传感器 离线' });
  });
});
