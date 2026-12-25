import { expect, it } from 'vitest';
import { inputMode, formatRemainingTtl } from '@/utils/assistant';
import { nightOptions, clockPosition, timeOptions, lowQuota } from '@/utils/preferences';

it('maps night options without losing the automatic state', () => {
  expect(Object.fromEntries(nightOptions.map(o => [o.label, o.value]))).toEqual({ 自动:null, 开:true, 关:false });
});
it('retains custom idle and photo intervals', () => {
  expect(timeOptions([30,60], 45)).toContainEqual({value:45,label:'45 秒'});
  expect(timeOptions([15,30], 180)).toContainEqual({value:180,label:'3 分钟'});
  expect(timeOptions([15,30], 30)).toHaveLength(2);
});
it('covers both axes within the safe bounds without repeating a short cycle', () => {
  const points = Array.from({length:240}, (_,i) => clockPosition(i));
  for (const axis of ['x','y'] as const) {
    const values = points.map(p=>p[axis]);
    expect(new Set(values).size).toBe(240);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThanOrEqual(1);
    expect(Math.min(...values)).toBeLessThan(.01);
    expect(Math.max(...values)).toBeGreaterThan(.99);
  }
});
it('switches input actions and keeps the stop button during live typing', () => {
  expect(inputMode(' ',false,false)).toBe('idle');
  expect(inputMode('灯',false,false)).toBe('text');
  expect(inputMode('',true,false)).toBe('recording');
  expect(inputMode('灯',false,true)).toBe('live');
  expect(inputMode('',false,false)).toBe('idle');
});
it('limits quota copy and shows seconds in the last minute', () => {
  expect(lowQuota({daily_limit:100,requests_today:90})).toBe('');
  expect(lowQuota({daily_limit:100,requests_today:97})).toBe('今天还能用 3 次');
  expect(formatRemainingTtl(1680000)).toBe('还有 28 分钟');
  expect(formatRemainingTtl(40000)).toBe('还有 40 秒');
  expect(formatRemainingTtl(0)).toBe('已过期');
});
