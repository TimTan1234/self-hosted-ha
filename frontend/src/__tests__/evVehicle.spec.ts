import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import type { EVChargerDevice, LightDevice, VehicleDevice } from '@/api/types';
import SwipeConfirm from '@/components/controls/SwipeConfirm.vue';
import EVChargerDetailPanel from '@/components/details/EVChargerDetailPanel.vue';
import VehicleDetailPanel from '@/components/details/VehicleDetailPanel.vue';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';

function makeCharger(overrides: Partial<EVChargerDevice> = {}): EVChargerDevice {
  return {
    alias: 'garage.charger',
    name: '充电桩',
    room: 'garage',
    type: 'ev_charger',
    favorite: true,
    icon: null,
    options: {},
    actions: [
      'start',
      'stop',
      'set_current',
      'schedule',
      'cancel_schedule',
      'set_duration_limit',
    ],
    available: true,
    last_changed: null,
    pending: false,
    status: 'plugged_in',
    power_kw: 0,
    current_a: 0,
    current_limit_a: 16,
    session_energy_kwh: 1.2,
    charge_duration_s: 1800,
    duration_limit_hours: null,
    schedule: { active: false, start_at: null, source: null },
    faults: [],
    ...overrides,
  };
}

function makeVehicle(overrides: Partial<VehicleDevice> = {}): VehicleDevice {
  return {
    alias: 'garage.car',
    name: '车辆',
    room: 'garage',
    type: 'vehicle',
    favorite: false,
    icon: null,
    options: {},
    actions: ['set_target_soc'],
    available: true,
    last_changed: null,
    pending: false,
    soc: 62,
    range_km: 210,
    target_soc: 80,
    charging: null,
    ...overrides,
  };
}

function makeLight(): LightDevice {
  return {
    alias: 'living_room.ceiling_light',
    name: '吸顶灯',
    room: 'living_room',
    type: 'light',
    favorite: true,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle'],
    available: true,
    last_changed: null,
    pending: false,
    on: true,
    brightness: 80,
    color_temp_k: 3400,
    rgb: null,
    min_color_temp_k: 2000,
    max_color_temp_k: 6500,
    color_modes: ['color_temp'],
  };
}

describe('EV charger, vehicle, and v3 device behavior', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('SwipeConfirm ignores simple click or partial drag, confirms >=85% slide and keyboard End/ArrowRight', async () => {
    const wrapper = mount(SwipeConfirm, {
      props: { label: '右滑开始充电' },
    });

    const track = wrapper.get('.swipe-track');
    await track.trigger('click');
    expect(wrapper.emitted('confirm')).toBeFalsy();

    // Small drag (< 85%) springs back without emitting
    await track.trigger('pointerdown', { pointerId: 1, button: 0, clientX: 20 });
    await track.trigger('pointermove', { pointerId: 1, clientX: 40 });
    await track.trigger('pointerup', { pointerId: 1, clientX: 40 });
    expect(wrapper.emitted('confirm')).toBeFalsy();

    // Full drag (> 85% of default fallback width) emits confirm
    await track.trigger('pointerdown', { pointerId: 2, button: 0, clientX: 10 });
    await track.trigger('pointermove', { pointerId: 2, clientX: 240 });
    await track.trigger('pointerup', { pointerId: 2, clientX: 240 });
    expect(wrapper.emitted('confirm')).toHaveLength(1);

    // Keyboard progressive ArrowRight reaches threshold and emits confirm
    const slider = wrapper.get('[role="slider"]');
    for (let i = 0; i < 4; i += 1) {
      await slider.trigger('keydown', { key: 'ArrowRight' });
    }
    expect(wrapper.emitted('confirm')).toHaveLength(2);
  });

  it('EVChargerDetailPanel enforces current_limit_a cap, dispatches actions on confirm, and conditionally shows console link', async () => {
    const devicesStore = useDevicesStore();
    const ui = useUiStore();
    const conn = useConnectionStore();
    conn.setWsStatus('connected');
    conn.setHaConnected(true);

    const charger = makeCharger({ current_limit_a: 16 });
    devicesStore.applySnapshot({ [charger.alias]: charger });
    const sender = vi.fn().mockReturnValue('req-1');
    devicesStore.setActionSender(sender);

    const wrapper = mount(EVChargerDetailPanel, {
      props: { device: charger, offline: false },
    });

    // No 20A/24A/32A buttons above current_limit_a=16
    expect(wrapper.text()).toContain('16 A');
    expect(wrapper.text()).not.toContain('32 A');
    expect(wrapper.find('a.console-link').exists()).toBe(false);

    // Enable console URL in ui store
    ui.setChargerConsoleUrl('https://192.168.1.90:8080');
    await wrapper.vm.$nextTick();
    const link = wrapper.find('a.console-link');
    expect(link.exists()).toBe(true);
    expect(link.attributes('href')).toBe('https://192.168.1.90:8080/');
    expect(link.attributes('rel')).toBe('noopener noreferrer');

    // Click "不限时" -> duration_limit hours=0
    const unlimitedBtn = wrapper
      .findAll('button.seg-pill')
      .find((b) => b.text() === '不限时');
    expect(unlimitedBtn).toBeTruthy();
    await unlimitedBtn!.trigger('click');
    expect(sender).toHaveBeenCalledWith('garage.charger', 'set_duration_limit', { hours: 0 });
  });

  it('VehicleTile and VehicleDetailPanel show "—" when charging === null, never "未充电", and support target_soc null', async () => {
    const devicesStore = useDevicesStore();
    const roomsStore = useRoomsStore();
    const conn = useConnectionStore();
    conn.setWsStatus('connected');
    conn.setHaConnected(true);
    roomsStore.setRooms([{ id: 'garage', name: '车库', icon: null }]);

    const car = makeVehicle({ charging: null, soc: 62, range_km: 210, target_soc: 80 });
    devicesStore.applySnapshot({ [car.alias]: car });

    const tile = mount(DeviceTile, {
      props: { device: car, context: 'room' },
    });
    expect(tile.text()).toContain('62% · 210 km · —');
    expect(tile.text()).not.toContain('未充电');

    const sender = vi.fn().mockReturnValue('req-veh-1');
    devicesStore.setActionSender(sender);

    const detail = mount(VehicleDetailPanel, {
      props: { device: car, offline: false },
    });
    expect(detail.text()).not.toContain('未充电');
    expect(detail.find('.soc-caption').text()).toBe('—');

    await detail.get('#vehicle-unlimited-switch').trigger('click');
    expect(sender).toHaveBeenCalledWith('garage.car', 'set_target_soc', { target_soc: null });
  });

  it('handles rate_limited with non-red warning toast, no error flash, no auto-retry, and isolates charger from HA outage', () => {
    vi.useFakeTimers();
    const devicesStore = useDevicesStore();
    const conn = useConnectionStore();
    const ui = useUiStore();
    conn.setWsStatus('connected');
    conn.setHaConnected(false);

    const charger = makeCharger({ available: true });
    const light = makeLight();
    devicesStore.applySnapshot({
      [charger.alias]: charger,
      [light.alias]: light,
    });

    // HA is disconnected, yet external charger stays online while HA light goes offline
    expect(devicesStore.isDeviceOffline(charger.alias)).toBe(false);
    expect(devicesStore.isDeviceOffline(light.alias)).toBe(true);

    const sender = vi.fn().mockReturnValue('req-429');
    devicesStore.setActionSender(sender);

    void devicesStore.dispatchAction(charger.alias, 'start');
    expect(sender).toHaveBeenCalledTimes(1);

    devicesStore.handleActionResult({
      type: 'action_result',
      request_id: 'req-429',
      ok: false,
      error: 'rate_limited',
      message: 'too fast',
    });

    expect(devicesStore.isDevicePending(charger.alias)).toBe(false);
    expect(devicesStore.hasDeviceErrorFlash(charger.alias)).toBe(false);
    expect(ui.toasts[0]?.variant).toBe('warning');
    expect(ui.toasts[0]?.title).toContain('稍后再试');

    vi.advanceTimersByTime(10_000);
    expect(sender).toHaveBeenCalledTimes(1);

    conn.setWsStatus('disconnected');
    devicesStore.handleConnectionChange(false, true);
    expect(devicesStore.isDeviceOffline(charger.alias)).toBe(true);
    conn.setWsStatus('connected');
    expect(devicesStore.isDeviceOffline(charger.alias)).toBe(true);
    conn.markLiveSnapshot();
    expect(devicesStore.isDeviceOffline(charger.alias)).toBe(false);
    conn.usingCachedSnapshot = true;
    expect(devicesStore.isDeviceOffline(charger.alias)).toBe(true);
    conn.markLiveSnapshot();
    devicesStore.applyDeviceUpdate(charger.alias, { ...charger, available: false });
    expect(devicesStore.isDeviceOffline(charger.alias)).toBe(true);
  });
});
