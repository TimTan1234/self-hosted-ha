export const nightOptions = [
  { label: '自动', value: null }, { label: '开', value: true }, { label: '关', value: false },
];

export function lowQuota(status?: { daily_limit: number; requests_today: number } | null, compact = false) {
  if (!status?.daily_limit) return '';
  const left = Math.max(0, status.daily_limit - status.requests_today);
  return left < status.daily_limit / 10 ? (compact ? '剩 ' : '今天还能用 ') + left + ' 次' : '';
}

export function timeOptions(seconds: number[], current: number) {
  return Array.from(new Set([...seconds, current])).map(value => ({
    value, label: value % 60 ? value + ' 秒' : value / 60 + ' 分钟',
  }));
}

export function clockPosition(step: number) {
  return { x: (step * 0.61803398875) % 1, y: 1 - (step * 0.41421356237) % 1 };
}
