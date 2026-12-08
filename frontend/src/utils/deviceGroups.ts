import type { InjectionKey, ComputedRef } from 'vue';
import type {
  AttachedEntity,
  BinarySensorDevice,
  Device,
  EventDevice,
  FanDevice,
  LightDevice,
  SensorDevice,
  SwitchDevice,
} from '@/api/types';
import { formatBinarySensorState, formatEventType, formatSensorValue } from './deviceMeta';

export const TILE_CHILD_SUMMARY_KEY: InjectionKey<ComputedRef<string[]>> = Symbol(
  'tile-child-summary',
);

const UNAVAILABLE_STATES = new Set(['unavailable', 'unknown', 'none', '']);
const SWITCH_LIKE_DOMAINS = new Set(['switch', 'binary_sensor', 'input_boolean']);

export function isGroupedChild(device: Device, byAlias: Record<string, Device>): boolean {
  return Boolean(device.parent && device.parent in byAlias);
}

export function filterVisibleGridDevices<T extends Device>(
  devices: T[],
  byAlias: Record<string, Device>,
): T[] {
  return devices.filter((d) => !isGroupedChild(d, byAlias));
}

export function getChildDevices(parentAlias: string, byAlias: Record<string, Device>): Device[] {
  return Object.values(byAlias).filter((d) => d.parent === parentAlias);
}

function childSummaryPriority(dev: Device): number | null {
  if (!dev.available) return null;
  if (dev.type === 'sensor') {
    const s = dev as SensorDevice;
    if (s.value === null) return null;
    const dc = (s.device_class ?? '').toLowerCase();
    const nameLower = s.name.toLowerCase();
    if (dc === 'pm25' || nameLower.includes('pm2.5') || nameLower.includes('pm25')) return 0;
    if (dc === 'temperature') return 1;
    if (dc === 'humidity') return 2;
    return null;
  }
  if (dev.type === 'binary_sensor') {
    const b = dev as BinarySensorDevice;
    const dc = (b.device_class ?? '').toLowerCase();
    if (dc === 'occupancy' || dc === 'presence' || dc === 'motion') return 3;
    return null;
  }
  return null;
}

function formatChildSummaryChip(dev: Device): string | null {
  if (dev.type === 'sensor') {
    const s = dev as SensorDevice;
    if (s.value === null) return null;
    const dc = (s.device_class ?? '').toLowerCase();
    const nameLower = s.name.toLowerCase();
    if (dc === 'pm25' || nameLower.includes('pm2.5') || nameLower.includes('pm25')) {
      const num = typeof s.value === 'number' ? Math.round(s.value) : s.value;
      return `PM2.5 ${num}`;
    }
    return formatSensorValue(s);
  }
  if (dev.type === 'binary_sensor') {
    return formatBinarySensorState(dev as BinarySensorDevice);
  }
  return null;
}

export function formatChildSummaryBadges(
  parentAlias: string,
  byAlias: Record<string, Device>,
  maxCount = 2,
): string[] {
  const ranked: Array<{ priority: number; text: string }> = [];
  for (const dev of Object.values(byAlias)) {
    if (dev.parent !== parentAlias) continue;
    const priority = childSummaryPriority(dev);
    if (priority === null) continue;
    const text = formatChildSummaryChip(dev);
    if (!text) continue;
    ranked.push({ priority, text });
  }
  ranked.sort((a, b) => a.priority - b.priority);
  return ranked.slice(0, maxCount).map((r) => r.text);
}

export function stripDeviceNamePrefix(entityName: string, parentName: string): string {
  const trimmedEntity = entityName.trim();
  const trimmedParent = parentName.trim();
  if (!trimmedParent || !trimmedEntity) return trimmedEntity;
  if (!trimmedEntity.toLowerCase().startsWith(trimmedParent.toLowerCase())) {
    return trimmedEntity;
  }
  const rest = trimmedEntity
    .slice(trimmedParent.length)
    .replace(/^[\s\-_·•*:：/—–]+/, '')
    .trim();
  return rest || trimmedEntity;
}

export function isUnavailableEntity(entity: Pick<AttachedEntity, 'state'>): boolean {
  const normalized = (entity.state ?? '').trim().toLowerCase();
  return UNAVAILABLE_STATES.has(normalized);
}

export function isDiagnosticOrConfig(entity: Pick<AttachedEntity, 'entity_category'>): boolean {
  return entity.entity_category === 'diagnostic' || entity.entity_category === 'config';
}

export function formatAttachedEntityValue(
  entity: Pick<AttachedEntity, 'domain' | 'state' | 'unit'>,
): string {
  if (isUnavailableEntity(entity)) return '—';
  const raw = entity.state.trim();
  const lower = raw.toLowerCase();
  if (SWITCH_LIKE_DOMAINS.has(entity.domain)) {
    if (lower === 'on' || lower === 'true') return '开';
    if (lower === 'off' || lower === 'false') return '关';
  }
  if (entity.unit) {
    const unit = entity.unit.trim();
    if (!unit) return raw;
    const compact = unit.startsWith('%') || unit.startsWith('°');
    return compact ? `${raw}${unit}` : `${raw} ${unit}`;
  }
  return raw;
}

export function formatHubChildValue(device: Device): string {
  if (!device.available) return '—';
  if (device.type === 'sensor') {
    return formatSensorValue(device as SensorDevice);
  }
  if (device.type === 'binary_sensor') {
    return formatBinarySensorState(device as BinarySensorDevice);
  }
  if (device.type === 'event') {
    const ev = device as EventDevice;
    return ev.last_event ? formatEventType(ev.last_event) : '尚未按过';
  }
  if (device.type === 'switch') {
    return (device as SwitchDevice).on ? '开' : '关';
  }
  if (device.type === 'light') {
    const light = device as LightDevice;
    if (!light.on) return '关';
    return light.brightness !== null ? `开 · ${Math.round(light.brightness)}%` : '开';
  }
  if (device.type === 'fan') {
    const fan = device as FanDevice;
    if (!fan.on) return '关';
    return fan.percentage !== null ? `开 · ${Math.round(fan.percentage)}%` : '开';
  }
  return '在线';
}
