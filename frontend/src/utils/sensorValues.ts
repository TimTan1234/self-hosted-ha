import type { AttachedEntity, Device, SensorDevice } from '@/api/types';

type SensorIdentity = Partial<Pick<AttachedEntity, 'device_class' | 'alias' | 'name'>>;

// Home Assistant can send an unavailable state even while the device is online.
export function isMissingReading(value: unknown, pm25 = false): boolean {
  if (value == null) return true;
  if (typeof value === 'number' && !Number.isFinite(value)) return true;
  if (typeof value === 'string') {
    const raw = value.trim();
    if (!raw || /^(?:unavailable|unknown|none|null|nan|[+-]?infinity|--|—)$/i.test(raw)) return true;
  }
  return pm25 && (!Number.isFinite(Number(value)) || Number(value) < 0);
}

export function isPm25Device(device: SensorIdentity): boolean {
  return device.device_class?.toLowerCase() === 'pm25' || device.alias?.endsWith('.pm25') ||
    (!device.device_class && /pm2\.?5/i.test(`${device.alias ?? ''} ${device.name ?? ''}`));
}

export function sensorValue(device: SensorDevice): SensorDevice['value'] {
  const value = device.value;
  const pm25 = isPm25Device(device);
  if (isMissingReading(value, pm25)) return null;
  // A unitless text sensor may contain an identifier with leading zeroes.
  if (typeof value === 'string' && (pm25 || device.unit?.trim() || sensorPrecision(device) != null)) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return value;
}

export function numericSensorValue(device: Device): number | null {
  if (device.type !== 'sensor' || !('value' in device)) return null;
  const value = sensorValue(device);
  return value != null && Number.isFinite(Number(value)) ? Number(value) : null;
}

export function sensorPrecision(device: Device): number | undefined {
  const p = device.options?.precision;
  return typeof p === 'number' && Number.isInteger(p) && p >= 0 ? Math.min(6, p) : undefined;
}

export function readingNumber(n: number, precision?: number, unit?: string | null) {
  const cap = (unit === 'kWh' || unit === 'Wh') && n >= 100 ? 1 : 6;
  return precision == null ? String(Number(n.toFixed(Math.min(cap, 2)))) : n.toFixed(Math.min(cap, precision));
}
