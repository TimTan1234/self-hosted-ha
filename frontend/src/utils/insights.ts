import type { Device, SensorDevice, VehicleDevice, EVChargerDevice } from '@/api/types';
import { formatChargerStatus } from './deviceMeta';

export const labels = {
  battery: '电池', temperature: '温度', humidity: '湿度', pm25: 'PM2.5', illuminance: '照度',
  power: '功率', energy: '电量', session: '本次充电', status: '充电状态',
};
export type ReadingKind = Exclude<keyof typeof labels, 'battery'>;
export const ambientKinds = ['temperature', 'humidity', 'pm25', 'illuminance'] as const;

export function readingKind(d: SensorDevice): ReadingKind | undefined {
  const key = d.alias.split('.').pop();
  if (key === 'charger_status') return 'status';
  if (key === 'charger_session_energy') return 'session';
  if (d.device_class === 'power' || ['W', 'kW'].includes(d.unit ?? '') || key?.endsWith('_power')) return 'power';
  if (d.device_class === 'energy' || ['Wh', 'kWh'].includes(d.unit ?? '') || key?.endsWith('_energy')) return 'energy';
  // Equipment temperatures are not room readings.
  if (/(^|[._-])(nas|cpu|gpu|battery|disk|processor|server)([._-]|$)/i.test(d.alias)) return;
  return ambientKinds.find(k => k === d.device_class || k === key);
}

export function readingNumber(n: number, precision?: number, unit?: string | null) {
  const cap = (unit === 'kWh' || unit === 'Wh') && n >= 100 ? 1 : 6;
  return precision == null ? String(Number(n.toFixed(Math.min(cap, 2)))) : n.toFixed(Math.min(cap, precision));
}

type Point = { t: number; v: number };
export function holdHistory(points: Point[], unit: string | null | undefined, duration: number) {
  if (!unit || !['lx', 'W', 'kW', 'Wh', 'kWh'].includes(unit)) return points;
  const held: Point[] = [];
  for (const point of points) {
    const prev = held.at(-1);
    if (prev && prev.v !== point.v && point.t - prev.t > duration / 48) {
      held.push({ t: point.t - duration / 200, v: prev.v });
    }
    held.push(point);
  }
  return held;
}

function precision(p: unknown) {
  return typeof p === 'number' && Number.isInteger(p) && p >= 0 ? Math.min(6, p) : undefined;
}

export function readValue(d: SensorDevice, kind: ReadingKind, offline: boolean) {
  if (offline) return '—';
  const raw = String(d.value ?? '').trim();
  if (!raw || /^(unavailable|unknown|nan|null|none)$/i.test(raw)) return '—';
  if (kind === 'status') return formatChargerStatus(raw.toLowerCase());
  if (!Number.isFinite(Number(raw))) return '—';
  return readingNumber(Number(raw), precision(d.options?.precision), d.unit);
}

export function extendHistory(points: { t: number; v: number }[], online: boolean, now = Math.floor(Date.now() / 1000)) {
  const last = points.at(-1);
  if (online && last && last.t < now) points.push({ t: now, v: last.v });
}

interface Reading {
  alias: string;
  key: string;
  kind: string;
  name: string;
  value: string;
  unit: string;
  history: boolean;
  offline: boolean;
  precision?: number;
}

export function readingRooms(devices: Record<string, Device>, offline: (alias: string) => boolean) {
  const rooms = new Map<string, Reading[]>();
  const sources = Object.values(devices).filter((d): d is SensorDevice | VehicleDevice | EVChargerDevice =>
    d.type === 'sensor' || d.type === 'vehicle' || d.type === 'ev_charger');
  for (const d of sources) {
    const down = offline(d.alias);
    const add = (kind: string, name: string, raw: number | string | null | undefined, unit = '', history = false) => {
      const value = down || raw == null ? '—' : String(raw);
      const p = d.options?.precision;
      const list = rooms.get(d.room) ?? [];
      list.push({ alias: d.alias, key: d.alias + ':' + kind, kind, name, value, unit: value === '—' ? '' : unit,
        history, offline: down, precision: precision(p) });
      rooms.set(d.room, list);
    };
    if (d.type === 'vehicle') add('soc', '车辆电量', d.soc, '%');
    else if (d.type === 'ev_charger') {
      add('status', labels.status, formatChargerStatus(d.status));
      add('power', '充电功率', d.power_kw, 'kW');
      add('session', labels.session, d.session_energy_kwh == null ? null : readingNumber(d.session_energy_kwh, undefined, 'kWh'), 'kWh');
    } else {
      const kind = readingKind(d);
      const unit = d.unit?.trim();
      if (kind) add(kind, labels[kind], readValue(d, kind, down), kind === 'status' ? '' : unit === '°C' ? '°' : unit,
        kind !== 'status' && d.options?.history !== false);
      else if ('filter_threshold' in d || d.filter_level != null) add('filter', '滤芯', d.filter_level, '%', d.options?.history === true);
    }
  }
  for (const list of rooms.values()) {
    for (const entry of list) {
      if (list.some(other => other !== entry && other.kind === entry.kind)) {
        const d = devices[entry.alias];
        entry.name = (d.parent && devices[d.parent]?.name) || d.name;
      }
    }
  }
  return rooms;
}

export function defaultReading(list: Reading[]) {
  return list.find(r => r.history && r.kind === 'temperature') ?? list.find(r => r.history);
}
