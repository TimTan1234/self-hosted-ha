import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import HomeDeviceList from '@/components/controls/HomeDeviceList.vue';
import { describe, expect, it } from 'vitest';
import type { Device } from '@/api/types';
import { homeDeviceRows } from '@/utils/homeDevices';

const build = (patch: object) => ({ alias: 'phone.light', name: '台灯', type: 'light', room: 'study',
  on: true, actions: ['turn_on', 'turn_off', 'toggle'], available: true, ...patch }) as Device;
const row = (patch: object, ready = true) => homeDeviceRows({ a: build(patch) }, () => ready)[0]!;

describe('whole-home device list', () => {
  it('keeps pending, disconnected, and incomplete states out of confirmed totals', () => {
    for (const item of [row({ pending: true }), row({}, false), row({ on: null })]) {
      expect(item.state).toBe('unknown');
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

it('keeps a running tile in its room during a command and after switching off', async () => {
  Element.prototype.getAnimations ??= () => [];
  const view = mount(HomeDeviceList, { props: { rows: [row({})] }, global: { plugins: [createPinia()] } });
  try {
    await flushPromises();
    const first = document.querySelector('.sheet .tile');
    expect(first).toBeTruthy();
    for (const state of [{ pending: true }, { on: false }]) {
      await view.setProps({ rows: [row(state)] });
      expect(document.querySelector('.sheet .tile')).toBe(first);
      expect(document.querySelector('.sheet h3')?.textContent).not.toBe('状态未知');
    }
    expect(first?.hasAttribute('data-on')).toBe(false);
    await view.setProps({ rows: [row({ on: false }), row({ alias: 'new' })] });
    expect(document.querySelectorAll('.sheet .tile')).toHaveLength(2);
  } finally { view.unmount(); }
});

it('opens a device immediately while the list remains open', async () => {
  Element.prototype.getAnimations ??= () => [];
  const view = mount(HomeDeviceList, { props: { rows: [row({})] }, global: { plugins: [createPinia()] } });
  try {
    await flushPromises();
    document.querySelector<HTMLButtonElement>('.sheet .tile-open-btn')!.click();
    expect(view.emitted('open')).toEqual([['phone.light']]);
    expect(view.emitted('closed')).toBeUndefined();
  } finally { view.unmount(); }
});
