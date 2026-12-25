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
    expect(lightWrapper.get('.tile-open-btn').attributes('aria-label')).toBe('客厅，主灯，已开启，亮度 71%，打开详情');

    await lightWrapper.find('.tile-power-btn').trigger('click');
    expect(sender).toHaveBeenCalledWith('r1.light', 'turn_off', {});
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
    expect(coverWrapper.get('.tile-icon').attributes('aria-label')).toBe('关闭飘窗帘');
    expect(coverWrapper.find('[aria-label^="停止"]').exists()).toBe(false);
    const closed = { ...fixtures[3] as CoverDevice, position: 0, state: 'closed' };
    expect(mount(DeviceTile, { props: { device: closed } }).get('.tile-icon').attributes('aria-label')).toBe('打开飘窗帘');

    const sensorWrapper = mount(DeviceTile, { props: { device: fixtures[5]! } });
    expect(sensorWrapper.text()).toContain('15.6°');
    expect(sensorWrapper.get('.tile-open-btn').attributes('aria-label')).toContain('只读');

    const binaryWrapper = mount(DeviceTile, { props: { device: fixtures[6]! } });
    expect(binaryWrapper.text()).toContain('有人');
  });

  it('renders pending, offline, and error states distinctly', () => {
    const fixtures = setupFixtures();
    const light = fixtures[0]!;

    const pendingW = mount(DeviceTile, { props: { device: light, forcePending: true } });
    expect(pendingW.get('.tile-open-btn').attributes('aria-label')).toContain('同步中');

    const offlineW = mount(DeviceTile, { props: { device: light, forceOffline: true } });
    expect(offlineW.get('.tile-open-btn').attributes('aria-label')).toContain('离线');
    expect((offlineW.find('.tile-power-btn').element as HTMLButtonElement).disabled).toBe(true);

    const errorW = mount(DeviceTile, { props: { device: light, forceError: true } });
    expect(errorW.get('.tile-open-btn').attributes('aria-label')).toContain('失败');
  });

  function setup(device: Device, offline = false) {
    const store = useDevicesStore();
    store.applySnapshot({ [device.alias]: device });
    const send = vi.fn(() => 'req');
    store.setActionSender(send);
    const tile = mount(DeviceTile, { props: { device, forceOffline: offline } });
    vi.spyOn(tile.element, 'getBoundingClientRect').mockReturnValue({ width: 200 } as DOMRect);
    function pointer(type: string, x: number, y = 30) {
      const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      (type === 'pointerdown' ? tile.element : window).dispatchEvent(event);
    }
    function drag(dx: number, dy = 0) {
      pointer('pointerdown', 60);
      pointer('pointermove', 60 + dx, 30 + dy);
      pointer('pointerup', 60 + dx, 30 + dy);
    }
    return { send, tile, pointer, drag };
  }

  it.each([0, 250])('拖动亮度停留 %i 毫秒后松手，末值只发送一次', pause => {
    vi.useFakeTimers();
    try {
      const light = setupFixtures()[0] as LightDevice;
      const { send, pointer } = setup(light);
      pointer('pointerdown', 60);
      pointer('pointermove', 80);
      pointer('pointermove', 100);
      vi.advanceTimersByTime(pause);
      expect(send).toHaveBeenCalledTimes(pause ? 2 : 1);
      pointer('pointerup', 100);
      vi.advanceTimersByTime(250);
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith(light.alias, 'set_brightness', { brightness: 91 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('adjusts only on horizontal movement over 8px, relative to the current light level, without a click', async () => {
    const light = setupFixtures()[0] as LightDevice;
    const { send, tile, drag } = setup(light);
    drag(8);
    drag(28, 32);
    expect(send).not.toHaveBeenCalled();
    drag(20);
    expect(send).toHaveBeenLastCalledWith(light.alias, 'set_brightness', { brightness: 81 });
    await tile.get('.tile-open-btn').trigger('click');
    expect(tile.emitted('open')).toBeUndefined();
    drag(-200);
    expect(send).toHaveBeenLastCalledWith(light.alias, 'set_brightness', { brightness: 1 });
    const off = setup({ ...light, on: false });
    off.drag(40);
    expect(off.send).toHaveBeenLastCalledWith(light.alias, 'set_brightness', { brightness: 20 });
  });

  it.each([true, false])('cancels touchend only after a long press (held=%s)', async held => {
    vi.useFakeTimers();
    const tile = mount(DeviceTile, { props: { device: setupFixtures()[0]!, context: 'home' } });
    try {
      const button = tile.get('.tile-open-btn');
      button.element.dispatchEvent(new MouseEvent('pointerdown', { button: 0, bubbles: true }));
      vi.advanceTimersByTime(held ? 550 : 100);
      window.dispatchEvent(new MouseEvent('pointerup'));
      const end = new Event('touchend', { bubbles: true, cancelable: true });
      button.element.dispatchEvent(end);
      expect(!!tile.emitted('edit')).toBe(held);
      expect(end.defaultPrevented).toBe(held);
    } finally {
      tile.unmount();
      vi.useRealTimers();
    }
  });

  it('opens on the first keyboard click after release outside the tile', async () => {
    const light = setupFixtures()[0]!;
    const { tile, drag } = setup(light);
    drag(250);
    await new Promise(resolve => setTimeout(resolve, 0));
    await tile.get('.tile-open-btn').trigger('click', { detail: 0 });
    expect(tile.emitted('open')).toEqual([[light.alias]]);
  });

  it('only sends cover position once on release and cancels interrupted gestures', async () => {
    const cover = { ...setupFixtures()[3] as CoverDevice, actions: ['set_position', 'open', 'close'] };
    const { pointer, send, tile } = setup(cover);
    for (const end of ['pointercancel', 'blur', 'pointerup']) {
      pointer('pointerdown', 50);
      pointer('pointermove', 85);
      pointer('pointermove', 120);
      await Promise.resolve();
      expect(tile.get('.tile-value').text()).toBe('75%');
      expect(send).not.toHaveBeenCalled();
      pointer(end, 120);
    }
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(cover.alias, 'set_position', { position: 75 });
  });

  it('removes HVAC colour while offline', () => {
    const device = { ...setupFixtures()[2] as ClimateDevice, hvac_action: 'cooling' };
    expect(setup(device).tile.attributes('data-tone')).toBe('cool');
    const unknown = setup({ ...device, mode: null }).tile;
    expect(unknown.attributes('data-tone')).toBeUndefined();
    expect(unknown.get('.tile-open-btn').attributes('aria-label')).toContain('状态未知');
    const { tile } = setup(device, true);
    expect(tile.attributes('data-tone')).toBeUndefined();
    expect(tile.attributes('data-on')).toBeUndefined();
    expect(tile.find('.tile-power-btn:disabled').exists()).toBe(true);
  });

  it('rounds fan speed to device steps, preserves full range and disables unsupported drag', () => {
    const base = setupFixtures()[4] as FanDevice;
    const fan = { ...base, actions: ['toggle', 'set_percentage'] };
    const { tile, drag, send } = setup(fan);
    expect(tile.attributes('data-adjustable')).toBe('true');
    expect(tile.get('.tile-value').text()).toBe('50%');
    for (const [dx, percentage] of [[-110, 0], [-47, 25], [47, 75], [110, 100]]) {
      drag(dx);
      expect(send).toHaveBeenLastCalledWith(fan.alias, 'set_percentage', { percentage });
    }
    expect(tile.emitted('open')).toBeUndefined();
    const three = setup({ ...fan, percentage_step: 100 / 3, percentage: 100 });
    expect(three.tile.get('.tile-value').text()).toBe('100%');
    expect(three.tile.attributes('style')).toContain('--v: 100%');
    three.drag(-65);
    expect(three.send).toHaveBeenLastCalledWith(fan.alias, 'set_percentage', { percentage: 66 });
    three.drag(-132);
    expect(three.send).toHaveBeenLastCalledWith(fan.alias, 'set_percentage', { percentage: 33 });
    const fine = setup({ ...fan, percentage_step: 1, percentage: 100 });
    expect(fine.tile.get('.tile-value').text()).toBe('100%');
    expect(fine.tile.attributes('style')).toContain('--v: 100%');
    fine.drag(-22);
    expect(fine.send).toHaveBeenLastCalledWith(fan.alias, 'set_percentage', { percentage: 89 });
    const offline = setup(fan, true);
    offline.drag(100);
    expect(offline.send).not.toHaveBeenCalled();
    const fixed = setup(base);
    fixed.drag(100);
    expect(fixed.send).not.toHaveBeenCalled();
    expect(fixed.tile.attributes('style')).toContain('--v: 50%');
  });
});
