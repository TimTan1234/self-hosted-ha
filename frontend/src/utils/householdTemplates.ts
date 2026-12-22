import type { BinarySensorDevice, Device, LightDevice, SensorDevice } from '@/api/types';

export const VACANCY_MINUTES = 10;
export const FILTER_THRESHOLD = 10;

export function isPresenceSensor(device: Device): device is BinarySensorDevice {
  return device.type === 'binary_sensor' && device.available && !!device.room
    && 'occupied' in device && typeof device.occupied === 'boolean';
}

export function canTurnOffLight(device: Device, room: string): device is LightDevice {
  return device.type === 'light' && !device.protect_power && device.room === room
    && device.actions.includes('turn_off');
}

export function filterLevel(device: SensorDevice): number | null {
  const level = device.filter_level;
  return device.available && device.unit === '%' && typeof level === 'number'
    && level >= 0 && level <= 100 ? level : null;
}

export function needsFilterChange(device: Device): device is SensorDevice {
  if (device.type !== 'sensor' || !('filter_threshold' in device) || device.filter_threshold == null) return false;
  const level = filterLevel(device);
  return level !== null && level <= device.filter_threshold;
}
