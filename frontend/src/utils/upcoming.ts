import type { Countdown, ScheduleTarget, WeeklySchedule } from '@/api/types';

// The hub emits its own local time and UTC offset. Keep the household clock even
// if a travelling phone's browser uses another time zone.
export function householdTime(iso: string) {
  const parts = /^(\d{4})-(\d\d)-(\d\d)T(\d\d:\d\d)/.exec(iso);
  return parts ? Number(parts[2]) + '月' + Number(parts[3]) + '日 ' + parts[4] : '时间待确认';
}

export function nextStart(item: WeeklySchedule) {
  return item.skip?.at ?? (item.until ? item.next_phases?.at : item.next_run);
}

interface Upcoming {
  key: string;
  due: string;
  name: string;
  target: ScheduleTarget;
  phase: '开始' | '结束' | '定时' | '倒计时';
}

export function upcoming(
  now: number, schedules: WeeklySchedule[], countdowns: Countdown[],
  includes: (target: ScheduleTarget) => boolean = () => true,
) {
  const result: Upcoming[] = [];
  function add(key: string, due: string | null | undefined, name: string, target: ScheduleTarget, phase: Upcoming['phase']) {
    if (!due || !includes(target)) return;
    const delta = Date.parse(due) - now;
    if (delta > 0 && delta <= 86_400_000) result.push({ key, due, name, target, phase });
  }
  for (const entry of schedules) {
    if (!entry.enabled || entry.blocked_by_power) continue;
    if (entry.until) {
      add('start:' + entry.id, entry.next_phases?.at, entry.name, entry.then, '开始');
      add('end:' + entry.id, entry.next_phases?.until, entry.name, entry.until.then, '结束');
    } else {
      add('once:' + entry.id, entry.next_run, entry.name, entry.then, '定时');
    }
  }
  for (const timer of countdowns) {
    if (timer.status === 'active') {
      add('timer:' + timer.id, timer.due, timer.source, { device: timer.device, action: 'turn_off', params: {} }, '倒计时');
    }
  }
  return result.sort((a, b) => Date.parse(a.due) - Date.parse(b.due));
}
