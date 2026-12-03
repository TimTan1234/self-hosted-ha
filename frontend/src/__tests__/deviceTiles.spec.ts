import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { mount } from '@vue/test-utils';
import type {
  BinarySensorDevice,
  ClimateDevice,
  CoverDevice,
  Device,
  FanDevice,
  LightDevice,
  SensorDevice,
  SwitchDevice,
} from '@/api/types';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';

function setupFixtures(): Device[] {
  const light: LightDevice = {
    alias: 'r1.light',
    name: '主灯',
    room: 'r1',
    type: 'light',
    favorite: true,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle', 'set_brightness'],
    available: true,
    last_changed: null,
    pending: false,
    on: true,
    brightness: 71,
    color_temp_k: 3400,
    rgb: null,
    min_color_temp_k: 2000,
    max_color_temp_k: 6500,
    color_modes: ['color_temp'],
  };

  const sw: SwitchDevice = {
    alias: 'r1.sw',
    name: '茶吧机',
    room: 'r1',
    type: 'switch',
    favorite: true,
    icon: null,
    options: {},
    actions: ['toggle'],
    available: true,
    last_changed: null,
    pending: false,
    on: false,
  };

  const climate: ClimateDevice = {
    alias: 'r1.ac',
    name: '全屋空调',
    room: 'r1',
    type: 'climate',
    favorite: true,
    icon: null,
    options: {},
    actions: ['set_mode', 'set_target_temp_range'],
    available: true,
    last_changed: null,
    pending: false,
    mode: 'heat_cool',
    current_temp: 22,
    target_temp: null,
    target_temp_low: 20,
    target_temp_high: 24,
    fan_mode: 'auto',
    hvac_action: 'idle',
    modes: ['off', 'heat_cool'],
    fan_modes: ['auto'],
    min_temp: 16,
    max_temp: 30,
  };

  const cover: CoverDevice = {
    alias: 'r1.cover',
    name: '飘窗帘',
    room: 'r1',
    type: 'cover',
    favorite: false,
    icon: null,
    options: {},
    actions: ['open', 'close'], // intentionally omit stop
    available: true,
    last_changed: null,
    pending: false,
    position: 40,
    moving: false,
    state: 'open',
  };

  const fan: FanDevice = {
    alias: 'r1.fan',
    name: '循环扇',
    room: 'r1',
    type: 'fan',
    favorite: false,
    icon: null,
    options: {},
    actions: ['toggle'],
    available: true,
    last_changed: null,
    pending: false,
    on: true,
    percentage: 50,
    percentage_step: 25,
    preset_mode: null,
    preset_modes: [],
    oscillating: null,
    direction: null,
  };

  const sensor: SensorDevice = {
    alias: 'r1.temp',
    name: '温度计',
    room: 'r1',
    type: 'sensor',
    favorite: false,
    icon: null,
    options: { precision: 1 },
    actions: [],
    available: true,
    last_changed: null,
    pending: false,
    value: 15.64,
    unit: '°C',
    device_class: 'temperature',
  };

  const binary: BinarySensorDevice = {
    alias: 'r1.motion',
    name: '过道感应',
    room: 'r1',
    type: 'binary_sensor',
    favorite: false,
    icon: null,
    options: {},
    actions: [],
    available: true,
    last_changed: '2026-12-02T04:00:00Z',
    pending: false,
    active: true,
    device_class: 'motion',
  };

  const generic: Device = {
    alias: 'r1.speaker',
    name: '音箱',
    room: 'r1',
    type: 'media_player',
    favorite: false,
    icon: null,
    options: {},
    actions: [],
    available: true,
    last_changed: null,
    pending: false,
  };

  return [light, sw, climate, cover, fan, sensor, binary, generic];
}

describe('DeviceTile family', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    useDevicesStore().reset();
    vi.restoreAllMocks();
  });

  it('renders all 8 device types with zero nested buttons and Mi Home split hit areas', async () => {
    const rooms = useRoomsStore();
    const devices = useDevicesStore();
    rooms.setRooms([{ id: 'r1', name: '客厅', icon: null }]);

    const fixtures = setupFixtures();
    const map = Object.fromEntries(fixtures.map((d) => [d.alias, d]));
    devices.applySnapshot(map);

    const sender = vi.fn(() => 'req-1');
    devices.setActionSender(sender);

    for (const dev of fixtures) {
      const wrapper = mount(DeviceTile, {
        props: { device: dev, context: 'home' },
      });
      expect(wrapper.findAll('button button')).toHaveLength(0);
      expect(wrapper.text()).toContain(dev.name);
      wrapper.unmount();
    }

    const lightWrapper = mount(DeviceTile, {
      props: { device: fixtures[0]!, context: 'home' },
    });
    expect(lightWrapper.text()).toContain('客厅 · 开启 · 亮度 71%');

    // Power button sends toggle without emitting open
    await lightWrapper.find('.tile-power-btn').trigger('click');
    expect(sender).toHaveBeenCalledWith('r1.light', 'toggle', {});
    expect(lightWrapper.emitted('open')).toBeUndefined();

    // Open button emits navigation alias
    await lightWrapper.find('.tile-open-btn').trigger('click');
    expect(lightWrapper.emitted('open')?.[0]).toEqual(['r1.light']);
  });

  it('respects CoverTile actions filtering, ClimateTile heat_cool range, and sensor formatters', () => {
    const devices = useDevicesStore();
    const fixtures = setupFixtures();
    devices.applySnapshot(Object.fromEntries(fixtures.map((d) => [d.alias, d])));

    const climateWrapper = mount(DeviceTile, { props: { device: fixtures[2]! } });
    expect(climateWrapper.text()).toContain('20–24°');

    const coverWrapper = mount(DeviceTile, { props: { device: fixtures[3]! } });
    const coverBtns = coverWrapper.findAll('.cover-btn').map((b) => b.text());
    expect(coverBtns).toEqual(['开', '关']);

    const sensorWrapper = mount(DeviceTile, { props: { device: fixtures[5]! } });
    expect(sensorWrapper.text()).toContain('15.6°C');
    expect(sensorWrapper.text()).toContain('只读');

    const binaryWrapper = mount(DeviceTile, { props: { device: fixtures[6]! } });
    expect(binaryWrapper.text()).toContain('有人');
  });

  it('renders pending, offline, and error states distinctly', () => {
    const fixtures = setupFixtures();
    const light = fixtures[0]!;

    const pendingW = mount(DeviceTile, { props: { device: light, forcePending: true } });
    expect(pendingW.text()).toContain('同步中');

    const offlineW = mount(DeviceTile, { props: { device: light, forceOffline: true } });
    expect(offlineW.text()).toContain('离线');
    expect((offlineW.find('.tile-power-btn').element as HTMLButtonElement).disabled).toBe(true);

    const errorW = mount(DeviceTile, { props: { device: light, forceError: true } });
    expect(errorW.text()).toContain('失败');
  });

  it('FanTile lets user directly adjust fan speed via inline slider without opening detail page', async () => {
    const devices = useDevicesStore();
    const fixtures = setupFixtures();
    const baseFan = fixtures[4] as FanDevice;
    const speedFan: FanDevice = {
      ...baseFan,
      actions: ['toggle', 'set_percentage'],
    };
    devices.applySnapshot({ [speedFan.alias]: speedFan });

    const sender = vi.fn(() => 'req-fan-speed');
    devices.setActionSender(sender);

    const fanWrapper = mount(DeviceTile, {
      props: { device: speedFan },
    });
    const range = fanWrapper.find<HTMLInputElement>('input[type="range"].fan-speed-input');
    expect(range.exists()).toBe(true);
    expect(range.attributes('min')).toBe('0');
    expect(range.attributes('max')).toBe('4');
    expect(range.attributes('step')).toBe('1');
    expect(range.element.value).toBe('2');

    await range.trigger('pointerdown');
    range.element.value = '3';
    await range.trigger('input');
    await range.trigger('change');

    expect(sender).toHaveBeenCalledWith(speedFan.alias, 'set_percentage', { percentage: 75 });
    expect(fanWrapper.emitted('open')).toBeUndefined();

    // 3-speed HA fan (percentage_step = 100/3) at 100% maps to index 3/3 (100% bar, never clamped at 67%)
    const threeSpeedFan: FanDevice = {
      ...speedFan,
      alias: 'r1.tower_fan',
      name: '直流变频塔扇',
      percentage: 100,
      percentage_step: 100 / 3,
    };
    devices.applySnapshot({ [threeSpeedFan.alias]: threeSpeedFan });
    const threeWrapper = mount(DeviceTile, { props: { device: threeSpeedFan } });
    const threeRange = threeWrapper.find<HTMLInputElement>('input[type="range"].fan-speed-input');
    expect(threeRange.attributes('max')).toBe('3');
    expect(threeRange.attributes('step')).toBe('1');
    expect(threeRange.element.value).toBe('3');
    expect(threeWrapper.find('.fan-speed-fill').attributes('style')).toContain('scaleX(1)');

    threeRange.element.value = '2';
    await threeRange.trigger('input');
    await threeRange.trigger('change');
    expect(sender).toHaveBeenLastCalledWith(threeSpeedFan.alias, 'set_percentage', {
      percentage: 67,
    });

    await threeWrapper.setProps({
      device: { ...threeSpeedFan, percentage: 100, percentage_step: 1 },
    });
    expect(threeRange.attributes('max')).toBe('100');
    expect(threeRange.element.value).toBe('100');
    expect(threeWrapper.find('.fan-speed-fill').attributes('style')).toContain('scaleX(1)');

    // Offline disables inline slider
    const offlineFan = mount(DeviceTile, {
      props: { device: speedFan, forceOffline: true },
    });
    expect(
      (offlineFan.find('input[type="range"].fan-speed-input').element as HTMLInputElement).disabled,
    ).toBe(true);

    // Fan without set_percentage falls back to read-only meter
    const readOnlyFanWrapper = mount(DeviceTile, {
      props: { device: baseFan },
    });
    expect(readOnlyFanWrapper.find('input[type="range"]').exists()).toBe(false);
    expect(readOnlyFanWrapper.find('.fan-meter').exists()).toBe(true);
  });
});
