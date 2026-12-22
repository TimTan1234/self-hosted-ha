import type { Device } from '@/api/types';
import { effectiveDisplayType, isAirPurifierDevice, isControllableActive } from './deviceMeta';

export type PowerState = 'on' | 'off' | 'unknown' | 'read';
export function homeDeviceState(device: Device, reliable: boolean): PowerState {
  if (!reliable || device.pending) return 'unknown';
  if (['light', 'switch', 'fan'].includes(device.type)) {
    return 'on' in device && typeof device.on === 'boolean' ? (device.on ? 'on' : 'off') : 'unknown';
  }
  if (device.type === 'media_player') return isControllableActive(device) ? 'on' : 'read';
  if (device.type === 'climate') return 'mode' in device && device.mode
    ? (isControllableActive(device) ? 'on' : 'off') : 'unknown';
  return 'read';
}

export function homeDeviceRows(devices: Record<string, Device>, reliable: (d: Device) => boolean) {
  const children = new Map<string, Device[]>();
  const list = Object.values(devices).filter(d => {
    if (!d.parent || !devices[d.parent] || !['sensor', 'binary_sensor', 'event'].includes(d.type)) return true;
    const group = children.get(d.parent) ?? [];
    group.push(d);
    children.set(d.parent, group);
    return false;
  });
  return list.map(device => {
    const state = homeDeviceState(device, reliable(device));
    return { device, state, children: children.get(device.alias) ?? [],
      visual: isAirPurifierDevice(device) ? 'purifier' : effectiveDisplayType(device) };
  });
}

export type HomeDeviceRow = ReturnType<typeof homeDeviceRows>[number];
export function directPower(row: HomeDeviceRow): 'turn_on' | 'turn_off' | 'toggle' | null {
  const { device, state } = row;
  if (!['light', 'switch', 'fan'].includes(device.type) || (state !== 'on' && state !== 'off')) return null;
  const action = state === 'on' ? 'turn_off' : 'turn_on';
  if (device.actions.includes(action)) return action;
  return device.actions.includes('toggle') && !device.protect_power ? 'toggle' : null;
}
