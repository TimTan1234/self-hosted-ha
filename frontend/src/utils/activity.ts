import type { ActivityItem, Device } from '@/api/types';
import { formatActionChinese, formatDisplayAs } from './deviceMeta';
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

const COUNTDOWN_LABELS: Record<string, string> = {
  set: '设置倒计时', extend: '延长倒计时', cancel: '取消倒计时', acknowledge: '已核对倒计时',
};

const SCENE_EDIT_LABELS: Record<string, string> = {
  create: '新建场景',
  update: '编辑场景',
  delete: '删除场景',
  reorder: '调整场景顺序',
};

const KIOSK_EDIT_LABELS: Record<string, string> = {
  update: '墙屏布局保存',
  reset: '墙屏恢复默认',
  wallpaper_add: '上传壁纸',
  wallpaper_delete: '删除壁纸',
};

interface ActivityNames {
  room: (id: string) => string | undefined;
  scene: (id: string) => string | undefined;
  rule?: (id: string) => string | undefined;
}

// The name recorded with the entry survives a later rename or delete.
function sceneTitle(item: ActivityItem, id: string, names: ActivityNames): string {
  if (typeof item.params?.name === 'string') return item.params.name;
  return names.scene(id) ?? item.message?.match(/^scene '(.+)' run/)?.[1] ?? '已删除的场景';
}

export function activityTitle(item: ActivityItem, devices: Record<string, Device>, names: ActivityNames): [string, string?] {
  if (item.kind === 'scene' || item.kind === 'scene_auto') {
    const fail = sceneFailures(item, devices);
    return [sceneTitle(item, item.action, names) + sceneSuffix(item, fail?.count)];
  }
  if (item.kind === 'kiosk_edit') {
    const label = KIOSK_EDIT_LABELS[item.action] ?? '更新墙屏';
    const roomId = typeof item.params?.room === 'string' ? item.params.room : '';
    const roomName = roomId ? (names.room(roomId) ?? '') : '';
    return [roomName ? `${label} ${roomName}` : label];
  }
  if (item.kind === 'automation') {
    const ruleName = item.source.startsWith('rule:') ? item.source.slice(5) : item.action;
    const label = names.rule?.(ruleName);
    return [label && (label !== ruleName || /[一-鿿]/.test(label)) ? `自动化 ${label}` : '自动化'];
  }
  if (item.kind === 'scene_edit') {
    const label = SCENE_EDIT_LABELS[item.action] ?? '更新场景';
    const scId = typeof item.params?.scene === 'string' ? item.params.scene : '';
    const scName = scId ? sceneTitle(item, scId, names) : '';
    return [scName ? `${label} ${scName}` : label];
  }
  const dev = item.alias ? devices[item.alias] : undefined;
  const devName = dev?.name ?? (item.alias && /[一-鿿]/.test(item.alias) ? item.alias : '未知设备');
  if (item.kind === 'countdown') {
    return [devName, COUNTDOWN_LABELS[item.action] ?? '倒计时'];
  }
  if (item.kind === 'rename') {
    const newName = typeof item.params?.name === 'string' ? item.params.name : '';
    return [devName, newName ? `重命名为“${newName}”` : '恢复默认名称'];
  }
  if (item.kind === 'move_room') {
    const roomId = typeof item.params?.room === 'string' ? item.params.room : '';
    const roomName = roomId ? (names.room(roomId) ?? '') : '';
    return [devName, roomName ? `移至房间“${roomName}”` : '调整房间'];
  }
  if (item.kind === 'display') {
    const displayAs = typeof item.params?.display_as === 'string' ? item.params.display_as : '';
    return [devName, displayAs ? `显示为“${formatDisplayAs(displayAs)}”` : '恢复默认显示类型'];
  }
  if (item.kind === 'device_add') {
    return [devName, '添加新设备'];
  }
  if (item.kind === 'device_remove') {
    return [devName, '从系统移除'];
  }
  if (item.kind === 'assistant') {
    return [item.message?.replaceAll('待确认', '需确认') || '管家操作'];
  }
  if (item.kind === 'schedule' && item.action.startsWith('scene:')) {
    const scId = item.action.slice(6);
    const scName = names.scene(scId) ?? '已删除的场景';
    return [`定时执行场景 ${scName}`];
  }
  const action = formatActionChinese(item.action, item.params, dev?.type);
  return [devName, action === item.action && !/[一-鿿]/.test(action) ? '设备操作' : action];
}

export function activityError(item: ActivityItem, devices: Record<string, Device>): string {
  if (item.kind === 'scene' || item.kind === 'scene_auto') return sceneFailures(item, devices)?.detail ?? '';
  // Schedule messages include the internal job name and phase in English.
  return failureDetail(item.error, devices, item.kind === 'schedule' && item.error ? null : item.message);
}
