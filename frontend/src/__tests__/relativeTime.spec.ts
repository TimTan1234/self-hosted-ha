import { expect, it } from 'vitest';
import { formatRelativeTime } from '@/composables/useRelativeTime';

it('相对时间只在数字与单位之间加空格', () => {
  const iso = '2026-12-24T12:00:00Z';
  const now = Date.parse(iso);
  expect(formatRelativeTime(iso, now + 4 * 3600000)).toBe('4 小时前');
  expect(formatRelativeTime(iso, now - 12 * 60000)).toBe('12 分钟后');
  expect(formatRelativeTime(iso, now + 86400000)).toBe('昨天');
});
