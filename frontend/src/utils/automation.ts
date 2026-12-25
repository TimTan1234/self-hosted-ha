import type { AutomationRule, Device } from '@/api/types';
import { formatScheduleDays } from './actionSchema';
import { resolveFieldForLeg } from './sceneAuto';

export function needsAttention(rule: AutomationRule) {
  return Boolean(rule.load_error || (rule.last_result && rule.last_result !== 'ok'));
}
export function sortedRules(rules: AutomationRule[]) {
  return [...rules].sort((a, b) => Number(needsAttention(b)) - Number(needsAttention(a)));
}

const duration = (s: string) => Number(s) % 60 ? s + ' 秒' : Number(s) / 60 + ' 分钟';
const weekdays = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export function triggerText(raw: string, devices: Record<string, Device>): string {
  if (raw === 'HA trigger') return '由 Home Assistant 触发';
  const jitter = raw.match(/^(.+) jitter=(\d+)\.\.(\d+)min$/);
  if (jitter) {
    const base = triggerText(jitter[1], devices);
    return base === jitter[1] ? raw : base + `，随机推迟 ${jitter[2]}–${jitter[3]} 分钟`;
  }
  const time = raw.match(/^time at (\d\d:\d\d)(?: on ([a-z,]+))?$/);
  if (time) {
    const days = time[2]?.split(',').map(d => weekdays.indexOf(d) + 1);
    return days?.includes(0) ? raw : (days ? formatScheduleDays(days) : '每天') + ' ' + time[1];
  }
  const sun = raw.match(/^time (sunrise|sunset)(?: ([+-])(\d+)min)?$/);
  if (sun) return (sun[1] === 'sunrise' ? '日出' : '日落') +
    (sun[2] ? (sun[2] === '+' ? '后 ' : '前 ') + sun[3] + ' 分钟' : '时');
  const cron = raw.match(/^time cron '(.+)'$/);
  if (cron) return '按计划 ' + cron[1];
  const delay = raw.match(/^(debounce|throttle) (\d+)s$/);
  if (delay) return delay[1] === 'debounce' ? '稳定 ' + duration(delay[2]) + '后' : '至少间隔 ' + duration(delay[2]);
  const state = raw.match(/^state (\S+)((?: (?:attr|from|to|for)=\S+)+)$/);
  if (!state) return raw;
  const { attr, from, to, for: wait } = Object.fromEntries(state[2].trim().split(' ').map(part => part.split('=')));
  if (!to || (wait && !/^\d+s$/.test(wait))) return raw;
  const device = devices[state[1]];
  const field = resolveFieldForLeg(device, attr);
  const word = (v: string) => field.stateOptions?.find(o => String(o.value) === v.toLowerCase())?.label ??
    (v === 'True' ? '开' : v === 'False' ? '关' : v);
  return [device?.name ?? state[1], attr && field.label, from ? `从 ${word(from)} 变为 ${word(to)}` : word(to),
    wait && duration(wait.slice(0, -1))].filter(Boolean).join(' ');
}
