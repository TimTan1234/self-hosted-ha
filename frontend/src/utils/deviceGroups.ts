import { labels, readingNumber } from './insights';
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

export function isClearFault(name: string, value: unknown) {
  return /(?:Device Fault|故障)\s*$/i.test(name) && Number(value ?? 0) === 0;
}

export function isMainReading(entity: Pick<AttachedEntity, 'domain' | 'entity_category' | 'state' | 'name'>) {
  return ['sensor', 'binary_sensor'].includes(entity.domain) && !entity.entity_category &&
    !isUnavailableEntity(entity) && !isClearFault(entity.name, entity.state) && !entity.name.includes(' * ');
}

export function commonPrefix(names: string[]) {
  if (names.length < 2) return '';
  let prefix = names[0]!;
  for (const name of names) {
    while (!name.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  return prefix.slice(0, prefix.lastIndexOf(' ') + 1);
}

const suffixes = [
  ['Filter Life Level', '滤芯余量'], ['Filter Used Time', '滤芯已用'],
  ['Has Someone Duration', '有人时长'], ['No One Duration', '无人时长'],
  ['Delay Remain Time', '剩余时间'], ['Presence Status', '有人'],
  ['Submersion State', '水浸'], ['Device Fault', '故障'], ['Status', '状态'],
  ['Double Click', '双击'], ['Long Press', '长按'], ['PM2.5', 'PM2.5'],
] as const;

export function readingName(name: string, kind: string | null | undefined, prefix: string, deviceName = '') {
  const lower = name.trimEnd().toLowerCase();
  for (const [suffix, label] of suffixes) {
    if (lower.endsWith(suffix.toLowerCase())) return label;
  }
  if (kind && Object.hasOwn(labels, kind)) return labels[kind as keyof typeof labels];
  const short = name.startsWith(prefix) ? name.slice(prefix.length).trim() : name;
  const words = name.split(/\s+/);
  for (const word of deviceName.split(/\s+/)) {
    if (words[0] !== word) break;
    words.shift();
  }
  const rest = words.join(' ');
  return ((rest.length < short.length ? rest : short) || name).replace(/^(\S+)\s+\1(?=\s|$)/i, '$1');
}

export function formatReadingTime(iso: string) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  return date.toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

export function formatAttachedEntityValue(
  entity: Pick<AttachedEntity, 'domain' | 'state' | 'unit'>,
): string {
  if (isUnavailableEntity(entity)) return '—';
  const state = entity.state.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(state)) return formatReadingTime(state);
  const raw = Number.isFinite(Number(state)) ? readingNumber(Number(state), undefined, entity.unit?.trim()) : state;
  const lower = raw.toLowerCase();
  if (SWITCH_LIKE_DOMAINS.has(entity.domain)) {
    if (lower === 'on' || lower === 'true') return '开';
    if (lower === 'off' || lower === 'false') return '关';
  }
  if (entity.unit) {
    const unit = entity.unit.trim();
    if (!unit) return raw;
    if (unit === '°C') return raw + '°';
    const compact = unit.startsWith('%') || unit.startsWith('°');
    return compact ? `${raw}${unit}` : `${raw} ${unit}`;
  }
  return raw;
}

export function formatHubChildValue(device: Device): string {
  if (!device.available) return '—';
  if (device.type === 'sensor') {
    const sensor = device as SensorDevice;
    if (sensor.value != null && String(sensor.value).trim() && Number.isFinite(Number(sensor.value))) {
      return formatAttachedEntityValue({ domain: 'sensor', state: String(sensor.value), unit: sensor.unit });
    }
    return formatSensorValue(sensor);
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
