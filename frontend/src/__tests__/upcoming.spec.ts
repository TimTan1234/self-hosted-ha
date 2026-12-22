import { expect, it } from 'vitest';
import type { Countdown, WeeklySchedule } from '@/api/types';
import { upcoming, householdTime, nextStart } from '@/utils/upcoming';

const now = Date.parse('2026-12-20T23:00:00+08:00');
const closing = '2026-12-21T01:00:00+08:00';
const next = '2026-12-21T22:00:00+08:00';
const night: WeeklySchedule = {
  id: 'night', name: '夜间', at: '22:00', days: [1, 2], then: { scene: 'evening' }, enabled: true,
  until: { at: '01:00', then: { device: 'bedroom.light', action: 'turn_off', params: {} } },
  next_phases: { at: next, until: closing }, next_run: closing, last_run: null, last_result: null, last_error: null,
};
const timer: Countdown = { id: '1', device: 'fan', source: '妈妈手机', due: '2026-12-20T23:35:00+08:00',
  reason: null, status: 'active' };

it('uses household times when the phone is in a different zone and keeps both phases ordered', () => {
  expect(householdTime(closing)).toBe('12月21日 01:00');
  expect(upcoming(now, [night], [timer]).map(i => i.phase)).toEqual(['倒计时', '结束', '开始']);
  expect(nextStart(night)).toBe(next);
  expect(upcoming(now, [night], [], target => 'device' in target)).toHaveLength(1);
});

it('uses the server’s dates for skips and never predicts an extra start or end', () => {
  const skips = { ...night, skip: { at: next }, next_phases: { until: closing, at: '2026-12-22T22:00:00+08:00' } };
  expect(nextStart(skips)).toBe(next);
  expect(upcoming(now, [skips], []).map(i => i.phase)).toEqual(['结束']);
});

it('excludes reviews, disabled and blocked jobs, observed past deadlines, and events after 24 hours', () => {
  const schedules = [{ ...night, enabled: false }, { ...night, blocked_by_power: true }];
  expect(upcoming(now, schedules, [{ ...timer, status: 'review' }, { ...timer, status: 'sending' },
    { ...timer, due: new Date(now).toISOString() }, { ...timer, due: new Date(now + 86_400_001).toISOString() }])).toEqual([]);
  expect(upcoming(now, [{ ...night, until: null, next_run: new Date(now + 86_400_000).toISOString() }], [])).toHaveLength(1);
});
