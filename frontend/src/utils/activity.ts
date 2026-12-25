import type { ActivityItem, Device } from '@/api/types';
import { failureDetail } from './actionResult';

function adjustment(item: ActivityItem) {
  return (item.action === 'set_preset_mode' && !!item.params?.preset_mode) ||
    (item.action.startsWith('set_') && Object.values(item.params ?? {}).some(v => typeof v === 'number'));
}

// Entries arrive newest first. Compare adjacent samples so a long drag stays together.
export function mergeAdjustments(items: ActivityItem[]) {
  const summaries = items.filter(i => i.kind === 'scene' || i.kind === 'scene_auto');
  let previous: ActivityItem | undefined;
  return items.filter(item => {
    if (item.error === 'superseded' || item.params?.superseded === true) return false;
    const scene = item.kind === 'action' && /^(scene|auto):(.+)$/.exec(item.source)?.[2];
    if (scene && summaries.some(summary => {
      const delay = Date.parse(summary.ts) - Date.parse(item.ts);
      return summary.action === scene && delay >= 0 && delay <= 120000 &&
        (item.ok || (Array.isArray(summary.params?.failures) && summary.params.failures.length));
    })) return false;
    const newer = previous;
    previous = item;
    if (!newer || !item.alias || item.source !== newer.source ||
        item.alias !== newer.alias || item.action !== newer.action || item.kind !== newer.kind ||
        !adjustment(item) || !adjustment(newer)) return true;
    return !(Math.abs(Date.parse(newer.ts) - Date.parse(item.ts)) <= 60000);
  });
}

export function sceneFailures(item: ActivityItem, devices: Record<string, Device>) {
  const failures = item.params?.failures;
  if (item.ok || !Array.isArray(failures) || !failures.length) return;
  const names = new Map<string, string[]>();
  let count = 0;
  for (const f of failures) {
    if (!f || f.superseded || f.error === 'superseded') continue;
    const offline = (f.error === 'ha_unavailable' && f.alias && devices[f.alias]?.available === false) ||
      /离线|offline/i.test([f.error, f.message].join(' '));
    const reason = offline ? '离线' : failureDetail(f.error, devices, f.message).replace('智能家居中枢', '中枢');
    const list = names.get(reason) ?? [];
    list.push(devices[f.alias]?.name ?? '未知设备');
    names.set(reason, list);
    count++;
  }
  if (count) return { count, detail: [...names].map(([reason, list]) => list.join('、') + ' ' + reason).join('，') };
}

export function sceneSuffix(item: ActivityItem, count?: number) {
  if (item.ok) return '';
  const match = item.message?.match(/\((\d+)\/(\d+) ok\)/);
  const missing = count ?? (match ? Number(match[2]) - Number(match[1]) : 0);
  return missing > 0 ? ' ' + missing + ' 项未完成' : ' 没有全部完成';
}
