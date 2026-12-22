import { describe, expect, it } from 'vitest';
import type { Device } from '@/api/types';
import { directPower, homeDeviceRows } from '@/utils/homeDevices';

const build = (patch: object) => ({ alias: 'phone.light', name: '台灯', type: 'light', room: 'study',
  on: true, actions: ['turn_on', 'turn_off', 'toggle'], available: true, ...patch }) as Device;
const row = (patch: object, ready = true) => homeDeviceRows({ a: build(patch) }, () => ready)[0]!;

describe('whole-home device list', () => {
  it('prefers an explicit action and never adds actions based on appearance', () => {
    expect(directPower(row({ display_as: 'fan' }))).toBe('turn_off');
    expect(directPower(row({ actions: ['turn_on'] }))).toBeNull();
    expect(directPower(row({ protect_power: true, actions: ['toggle'] }))).toBeNull();
    expect(directPower(row({ on: false }))).toBe('turn_on');
  });
  it('keeps pending, disconnected, and incomplete states out of confirmed totals', () => {
    for (const item of [row({ pending: true }), row({}, false), row({ on: null })]) {
      expect(item.state).toBe('unknown');
      expect(directPower(item)).toBeNull();
    }
  });
  it('groups readings but preserves power channels', () => {
    const devices = { p: build({ alias: 'p' }), s: build({ alias: 's', parent: 'p', type: 'sensor' }),
      c: build({ alias: 'c', parent: 'p', type: 'switch' }) };
    const rows = homeDeviceRows(devices, () => true);
    expect(rows.map(r => r.device.alias)).toEqual(['p', 'c']);
    expect(rows[0]!.children).toEqual([devices.s]);
  });
});
