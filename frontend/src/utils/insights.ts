import type { SensorDevice } from '@/api/types';
import { formatChargerStatus } from './deviceMeta';

export const labels = {
  temperature: '温度', humidity: '湿度', pm25: 'PM2.5', illuminance: '照度',
  power: '功率', energy: '电量', session: '本次充电', status: '充电状态',
};
export type ReadingKind = keyof typeof labels;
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

export function readValue(d: SensorDevice, kind: ReadingKind, offline: boolean) {
  if (offline) return '待确认';
  const raw = String(d.value ?? '').trim();
  if (!raw || /^(unavailable|unknown|nan|null|none)$/i.test(raw)) return '—';
  if (kind === 'status') return formatChargerStatus(raw.toLowerCase());
  if (!Number.isFinite(Number(raw))) return '—';
  const p = d.options?.precision;
  return typeof p === 'number' && Number.isInteger(p) && p >= 0
    ? Number(raw).toFixed(Math.min(6, p)) : String(Number(raw));
}
