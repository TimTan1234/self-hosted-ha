import {
  mdiCameraOutline,
  mdiCurtains,
  mdiDevices,
  mdiFan,
  mdiGauge,
  mdiLightbulbOutline,
  mdiRadioboxMarked,
  mdiSpeaker,
  mdiThermostat,
  mdiToggleSwitch,
} from '@mdi/js';
import type { DeviceRemoveConflictDetail, DiscoveryCandidate } from '@/api/types';

export const ALIAS_PATTERN = /^[a-z0-9_]+\.[a-z0-9_]+$/;

export const DISCOVERY_TYPE_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'light', label: '灯具' },
  { id: 'switch', label: '开关' },
  { id: 'climate', label: '空调' },
  { id: 'cover', label: '窗帘' },
  { id: 'fan', label: '风扇' },
  { id: 'media_player', label: '媒体播放' },
  { id: 'camera', label: '摄像头' },
  { id: 'sensor', label: '传感器' },
  { id: 'binary_sensor', label: '状态传感器' },
];

export function isPrimaryCandidateType(type: string): boolean {
  return type !== 'sensor' && type !== 'binary_sensor';
}

export function defaultSelectedEntityIds(candidates: DiscoveryCandidate[]): string[] {
  return candidates.filter((c) => isPrimaryCandidateType(c.type)).map((c) => c.entity_id);
}

export interface DiscoveryDeviceGroup {
  key: string;
  deviceId: string | null;
  title: string;
  subtitle: string;
  area: string | null;
  manufacturer: string | null;
  model: string | null;
  candidates: DiscoveryCandidate[];
}

export function groupCandidatesByDevice(
  candidates: DiscoveryCandidate[],
): DiscoveryDeviceGroup[] {
  const byDevice = new Map<string, DiscoveryDeviceGroup>();
  const ordered: DiscoveryDeviceGroup[] = [];

  for (const cand of candidates) {
    const key = cand.device_id ? `dev:${cand.device_id}` : `ent:${cand.entity_id}`;
    let group = byDevice.get(key);
    if (!group) {
      const hardware = [cand.manufacturer, cand.model].filter(Boolean).join(' ');
      const subtitleParts = [hardware, cand.area].filter(Boolean);
      group = {
        key,
        deviceId: cand.device_id,
        title: cand.device_name || cand.name || cand.entity_id,
        subtitle: subtitleParts.join(' · '),
        area: cand.area,
        manufacturer: cand.manufacturer,
        model: cand.model,
        candidates: [],
      };
      byDevice.set(key, group);
      ordered.push(group);
    }
    group.candidates.push(cand);
  }

  return ordered;
}

export function resolveCandidateIcon(type: string): string {
  switch (type) {
    case 'light':
      return mdiLightbulbOutline;
    case 'switch':
      return mdiToggleSwitch;
    case 'climate':
      return mdiThermostat;
    case 'cover':
      return mdiCurtains;
    case 'fan':
      return mdiFan;
    case 'sensor':
      return mdiGauge;
    case 'binary_sensor':
      return mdiRadioboxMarked;
    case 'media_player':
      return mdiSpeaker;
    case 'camera':
      return mdiCameraOutline;
    default:
      return mdiDevices;
  }
}

export function formatDiscoveryState(state: string | null | undefined): string {
  if (state == null || state === '') return '未知';
  const normalized = state.trim().toLowerCase();
  if (normalized === 'on') return '已开启';
  if (normalized === 'off') return '已关闭';
  if (normalized === 'unavailable') return '不可用';
  if (normalized === 'unknown') return '未知';
  if (normalized === 'open') return '已打开';
  if (normalized === 'closed') return '已关闭';
  if (normalized === 'idle') return '空闲';
  if (normalized === 'playing') return '播放中';
  if (normalized === 'paused') return '已暂停';
  return state;
}

export interface RemoveConflictResolvers {
  sceneName?: (id: string) => string;
  scheduleName?: (id: string) => string;
  roomName?: (id: string) => string;
}

export function formatRemoveConflictMessage(
  detail: unknown,
  resolvers: RemoveConflictResolvers = {},
): string {
  if (!detail || typeof detail !== 'object') {
    return typeof detail === 'string' && detail ? detail : '无法移除该设备，请先清理相关引用';
  }
  const obj = detail as DeviceRemoveConflictDetail;
  const sections: string[] = [];

  if (Array.isArray(obj.scenes) && obj.scenes.length > 0) {
    const names = obj.scenes.map((id) => resolvers.sceneName?.(id) ?? id);
    sections.push(`场景（${names.join('、')}）`);
  }
  if (Array.isArray(obj.schedules) && obj.schedules.length > 0) {
    const names = obj.schedules.map((id) => resolvers.scheduleName?.(id) ?? id);
    sections.push(`定时（${names.join('、')}）`);
  }
  if (Array.isArray(obj.kiosk) && obj.kiosk.length > 0) {
    const names = obj.kiosk.map((id) => resolvers.roomName?.(id) ?? id);
    sections.push(`平板布局（${names.join('、')}）`);
  }

  if (sections.length > 0) {
    return `请先从以下场景 / 定时 / 平板布局中移除该设备：${sections.join('；')}`;
  }
  if (typeof obj.message === 'string' && obj.message) {
    return obj.message;
  }
  return '无法移除该设备，请先清理相关引用';
}
