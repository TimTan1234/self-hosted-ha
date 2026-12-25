import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { formatChargerFault } from '@/utils/deviceMeta';
import { createMemoryHistory, createRouter } from 'vue-router';
import DeviceDetailView from '@/views/DeviceDetailView.vue';
import { Slider } from '@ui-sdk/vue/slider';
import { flushPromises, mount } from '@vue/test-utils';
import type { EVChargerDevice, LightDevice, VehicleDevice } from '@/api/types';
import DeviceActionPicker from '@/components/controls/DeviceActionPicker.vue';
import SwipeConfirm from '@/components/controls/SwipeConfirm.vue';
import GarageStage from '@/components/details/GarageStage.vue';
import { delayMinutes, garageCommand, garageScene, garageState, supportsSpatial } from '@/utils/garage';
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

  it('enables a numeric stopping target and sends null when switching it off', async () => {
    const car = makeVehicle();
    const action = { device: car.alias, action: 'set_target_soc', params: { target_soc: null } };
    const picker = mount(DeviceActionPicker, { props: { devices: [car], modelValue: action, idPrefix: 'car' } });
    const control = picker.get('[aria-label="充到目标电量后停止"]');
    expect(control.attributes('aria-checked')).toBe('false');
    expect(picker.find('#car-target-soc').exists()).toBe(false);
    await control.trigger('click');
    const limited = { ...action, params: { target_soc: 80 } };
    expect(picker.emitted('update:modelValue')?.[0]).toEqual([limited]);
    await picker.setProps({ modelValue: limited });
    expect(control.attributes('aria-checked')).toBe('true');
    expect((picker.get('#car-target-soc').element as HTMLInputElement).value).toBe('80');
    await control.trigger('click');
    expect(picker.emitted('update:modelValue')?.[1]).toEqual([action]);
    picker.unmount();
  });

  it('maps every reported status and prioritizes offline and fault flags', () => {
    const states = {
      unplugged: 'idle available unplugged charger_free',
      plugged: 'plugged_in waiting stopped charger_insert charger_wait',
      charging: 'charging charger_charging', paused: 'paused charger_pause',
      finished: 'completed finished charger_end', fault: 'fault error charger_fault charger_free_fault',
      offline: 'unknown missing',
    };
    for (const [state, values] of Object.entries(states)) {
      for (const status of values.split(' ')) expect(garageState(makeCharger({ status }))).toBe(state);
    }
    expect(garageState(makeCharger({ status: 'charging', faults: ['err_cp'] }))).toBe('fault');
    expect(garageState(makeCharger({ available: false, faults: ['err_cp'] }))).toBe('offline');
    expect(garageCommand(makeCharger({ status: 'charger_pause' }))).toBe('start');
    expect(garageCommand(makeCharger({ actions: [] }))).toBeUndefined();
  });

  it.each([{ status: 'charger_free_fault' }, { status: 'charger_free' }, { status: 'unplugged' },
    { status: 'unknown' }, { available: false }, { faults: ['err_temp'] }])('blocks start and scheduling for %o', async patch => {
    useConnectionStore().setWsStatus('connected');
    const charger = makeCharger(patch);
    useDevicesStore().applySnapshot({ [charger.alias]: charger });
    const view = mount(GarageStage, { props: { charger } });
    expect(garageCommand(charger)).toBeUndefined();
    expect(view.find('.swipe-track').exists()).toBe(false);
    await view.get('[aria-label^="充电预约"]').trigger('click');
    expect(view.find('input[type=time]').exists()).toBe(false);
    expect(view.text()).not.toContain('分钟后');
    view.unmount();
  });

  it.each([{ power_kw: 3.6 }, { current_a: 16 }])('allows stop only while a fault still draws power %o', async reading => {
    const charger = makeCharger({ ...reading, status: 'charger_fault', faults: ['err_temp'] });
    const devices = useDevicesStore();
    useConnectionStore().setWsStatus('connected');
    devices.applySnapshot({ [charger.alias]: charger });
    const send = vi.fn().mockReturnValue('req-stop');
    devices.setActionSender(send);
    const view = mount(GarageStage, { props: { charger } });
    expect(view.text()).toContain('温度过高');
    expect(view.get('.swipe-label').text()).toBe('停止充电');
    await view.get('.swipe-thumb').trigger('keydown', { key: 'End' });
    expect(send).toHaveBeenCalledWith(charger.alias, 'stop', {});
    expect(garageCommand({ ...charger, actions: ['start'] })).toBeUndefined();
    view.unmount();
  });

  it('schedules only on confirmation using the current minute', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 5, 7, 7, 0));
      useConnectionStore().setWsStatus('connected');
      const charger = makeCharger();
      const devices = useDevicesStore();
      devices.applySnapshot({ [charger.alias]: charger });
      const send = vi.fn().mockReturnValue('req-time');
      devices.setActionSender(send);
      const view = mount(GarageStage, { props: { charger } });
      await view.get('[aria-label^="充电预约"]').trigger('click');
      const input = view.get('input[type=time]');
      await input.setValue('07:03');
      await input.setValue('07:30');
      expect(send).not.toHaveBeenCalled();
      vi.setSystemTime(new Date(2026, 5, 7, 7, 5));
      await view.get('[aria-label="从 07:30 开始充电"]').trigger('click');
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(charger.alias, 'schedule', { delay_minutes: 25 });
      expect(view.text()).toContain('30 分钟后');
      view.unmount();
    } finally { vi.useRealTimers(); }
  });

  it('uses the next occurrence of a selected minute, including across midnight', () => {
    const now = new Date(2026, 5, 7, 23, 58);
    expect(delayMinutes('00:01', now)).toBe(3);
    expect(delayMinutes('23:58', now)).toBe(1440);
    expect(delayMinutes('23:59', now)).toBe(1);
  });

  it('shows one option group at a time, applies hardware caps and blocks pending commands', async () => {
    const charger = makeCharger();
    const vehicle = makeVehicle();
    useConnectionStore().setWsStatus('connected');
    const devices = useDevicesStore();
    devices.applySnapshot({ [charger.alias]: charger, [vehicle.alias]: vehicle });
    const view = mount(GarageStage, { props: { charger, vehicle } });
    const buttons = view.findAll('.stats button');
    expect(buttons).toHaveLength(4);
    for (const button of buttons) {
      await button.trigger('click');
      expect(view.findAll('.stats [aria-expanded=true]')).toHaveLength(1);
      expect(button.attributes('aria-expanded')).toBe('true');
    }
    await buttons[3]!.trigger('click');
    expect(view.findAll('.stats [aria-expanded=true]')).toHaveLength(0);
    await buttons[1]!.trigger('click');
    await view.setProps({ charger: makeCharger({ current_limit_a: 10, pending: true }) });
    expect(view.get('[aria-label="16 A"]').attributes('disabled')).toBeDefined();
    await view.setProps({ charger: makeCharger({ actions: [] }), vehicle: makeVehicle({ actions: [] }) });
    expect(view.findAll('.stats button')).toHaveLength(1);
    expect(view.find('.swipe-track').exists()).toBe(false);
    expect(view.find('[aria-label="16 A"]').exists()).toBe(false);
    view.unmount();
  });

  it.each(['vehicle', 'ev_charger'])('详情页仅配对同房间唯一的对方设备：%s', async type => {
    const car = makeVehicle();
    const charger = makeCharger();
    const [current, other] = type === 'vehicle' ? [car, charger] : [charger, car];
    const store = useDevicesStore();
    const extra = { ...other, alias: 'garage.extra', room: 'other' };
    store.applySnapshot({ [current.alias]: current, [other.alias]: other, [extra.alias]: extra });
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/device/:alias', component: DeviceDetailView }] });
    await router.push('/device/' + current.alias);
    const view = mount(DeviceDetailView, { global: { plugins: [router] } });
    const stage = () => view.getComponent(GarageStage).props();
    expect(stage().vehicle?.alias).toBe(car.alias);
    expect(stage().charger?.alias).toBe(charger.alias);
    store.applyDeviceUpdate(extra.alias, { ...extra, room: current.room });
    await flushPromises();
    expect(stage().vehicle?.alias).toBe(type === 'vehicle' ? car.alias : undefined);
    expect(stage().charger?.alias).toBe(type === 'ev_charger' ? charger.alias : undefined);
    view.unmount();
  });

  it('目标电量只在松手时发送最后一步，等待响应时还能再次拖动', async () => {
    const store = useDevicesStore();
    const car = makeVehicle();
    store.applySnapshot({ [car.alias]: car });
    const send = vi.fn().mockReturnValueOnce('first').mockReturnValueOnce('second');
    store.setActionSender(send);
    const view = mount(GarageStage, { props: { vehicle: car } });
    const slider = view.getComponent(Slider);
    slider.vm.$emit('valueChange', 83);
    window.dispatchEvent(new Event('pointercancel'));
    await flushPromises();
    expect(store.byAlias[car.alias]).toMatchObject({ target_soc: 80 });
    expect(send).not.toHaveBeenCalled();
    for (const target_soc of [81, 88, 95]) {
      slider.vm.$emit('valueChange', target_soc);
      expect(store.byAlias[car.alias]).toMatchObject({ target_soc });
      expect(send).not.toHaveBeenCalled();
    }
    slider.vm.$emit('valueCommit', 95);
    await flushPromises();
    expect(send.mock.calls).toEqual([[car.alias, 'set_target_soc', { target_soc: 95 }]]);
    expect(store.isDevicePending(car.alias)).toBe(true);
    expect(view.get('.target-row button').attributes('disabled')).toBeDefined();
    expect(slider.props('disabled')).toBe(false);
    slider.vm.$emit('valueChange', 92);
    slider.vm.$emit('valueChange', 85);
    expect(send).toHaveBeenCalledTimes(1);
    slider.vm.$emit('valueCommit', 85);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(car.alias, 'set_target_soc', { target_soc: 85 });
    view.unmount();
    store.reset();
  });

  it.each([true, false])('车辆离线保留最后电量，充电桩在线=%s', async available => {
    const charger = makeCharger({ available });
    const vehicle = makeVehicle({ available: false });
    useDevicesStore().applySnapshot({ [charger.alias]: charger, [vehicle.alias]: vehicle });
    const view = mount(GarageStage, { props: { vehicle, charger } });
    expect(view.get('.soc.muted').text()).toBe('62%');
    expect(view.get('.hero [role=group]').attributes('aria-label')).toBe('车辆，离线，最后电量 62%');
    expect(view.get('.range-km').text()).toBe(available ? '离线' : '—');
    expect(view.text().match(/离线/g)).toHaveLength(1);
    expect(view.get('.slide-area').text()).toContain(available ? '开始充电' : '离线');
    expect(view.get('.beam').attributes('style')).toContain('62%');
    expect(view.find('.beam b').exists()).toBe(false);
    expect(garageScene(charger, vehicle)).toMatchObject({ level: .62, target: null });
    await view.get('[aria-label^="目标电量"]').trigger('click');
    expect(view.getComponent(Slider).props('disabled')).toBe(true);
    view.unmount();
  });

  it('滑到 90% 时进入等待，解除等待后松手也不能确认', async () => {
    const view = mount(SwipeConfirm, { props: { label: '停止充电' } });
    const track = view.get('.swipe-track');
    Object.defineProperty(track.element, 'clientWidth', { value: 264 });
    await track.trigger('pointerdown', { pointerId: 1, button: 0, clientX: 10 });
    await track.trigger('pointermove', { pointerId: 1, clientX: 190 });
    expect(view.get('.swipe-thumb').attributes('aria-valuenow')).toBe('90');
    await view.setProps({ pending: true });
    expect(view.get('.swipe-thumb').attributes('aria-valuenow')).toBe('0');
    await view.setProps({ pending: false });
    await track.trigger('pointerup', { pointerId: 1, clientX: 190 });
    expect(view.emitted('confirm')).toBeUndefined();
    view.unmount();
  });

  it('does not finish a stop gesture as a start after a live status change', async () => {
    const slider = mount(SwipeConfirm, { props: { label: '停止充电' } });
    const track = slider.get('.swipe-track');
    await track.trigger('pointerdown', { pointerId: 1, button: 0, clientX: 10 });
    await track.trigger('pointermove', { pointerId: 1, clientX: 250 });
    await slider.setProps({ label: '开始充电' });
    await track.trigger('pointerup', { pointerId: 1, clientX: 250 });
    expect(slider.emitted('confirm')).toBeUndefined();
    await slider.get('[role=slider]').trigger('keydown', { key: 'End' });
    await slider.setProps({ label: '停止充电' });
    expect(slider.get('.swipe-label').text()).toBe('已发送');
    slider.unmount();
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

  it('SwipeConfirm fades label during drag, locks thumb at end on confirm, and unlocks on next interaction', async () => {
    const wrapper = mount(SwipeConfirm, {
      props: { label: '开始充电' },
    });
    const track = wrapper.get('.swipe-track');
    Object.defineProperty(track.element, 'clientWidth', { value: 264 });

    await track.trigger('pointerdown', { pointerId: 1, button: 0, clientX: 10 });
    await track.trigger('pointermove', { pointerId: 1, clientX: 110 });
    expect(Number((wrapper.get('.swipe-label').element as HTMLElement).style.opacity)).toBeLessThan(0.5);

    await track.trigger('pointermove', { pointerId: 1, clientX: 250 });
    await track.trigger('pointerup', { pointerId: 1, clientX: 250 });
    expect(wrapper.emitted('confirm')).toHaveLength(1);
    expect(track.attributes('data-confirmed')).toBeDefined();
    expect(wrapper.get('.swipe-fill').attributes('style')).toContain('scaleX(1)');
    expect((wrapper.get('.swipe-label').element as HTMLElement).style.opacity).toBe('1');

    // Starting a new drag immediately clears the confirmed end lock
    await track.trigger('pointerdown', { pointerId: 2, button: 0, clientX: 10 });
    expect(track.attributes('data-confirmed')).toBeUndefined();
    await track.trigger('pointermove', { pointerId: 2, clientX: 250 });
    await track.trigger('pointerup', { pointerId: 2, clientX: 250 });
    expect(wrapper.emitted('confirm')).toHaveLength(2);
    wrapper.unmount();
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

    const wrapper = mount(GarageStage, {
      props: { charger },
    });

    await wrapper.get('[aria-label^="电流上限"]').trigger('click');
    expect(wrapper.get('[aria-label="16 A"]').attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('[aria-label="32 A"]').exists()).toBe(false);
    // No 20A/24A/32A buttons above current_limit_a=16
    expect(wrapper.text()).toContain('16 A');
    expect(wrapper.text()).not.toContain('32 A');
    expect(wrapper.find('a.console-link').exists()).toBe(false);

    await wrapper.setProps({ charger: makeCharger({ status: 'fault' }) });
    expect(wrapper.find('a.console-link').exists()).toBe(false);
    // Enable console URL in ui store
    ui.setChargerConsoleUrl('https://192.168.1.90:8080');
    await wrapper.vm.$nextTick();
    const link = wrapper.find('a.console-link');
    expect(link.exists()).toBe(true);
    expect(link.attributes('href')).toBe('https://192.168.1.90:8080/');
    expect(link.attributes('rel')).toBe('noopener noreferrer');

    await wrapper.setProps({ charger });
    await wrapper.get('[aria-label^="充电预约"]').trigger('click');
    const unlimitedBtn = wrapper
      .findAll('.time-row button')
      .find((b) => b.text() === '不限');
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
    expect(tile.get('.tile-open-btn').attributes('aria-label')).toContain('62% · 210 km · —');
    expect(tile.text()).not.toContain('未充电');

    const sender = vi.fn().mockReturnValue('req-veh-1');
    devicesStore.setActionSender(sender);

    const detail = mount(GarageStage, {
      props: { vehicle: car },
    });
    expect(detail.text()).not.toContain('未充电');
    expect(detail.find('.soc-caption').text()).toBe('—');

    await detail.get('.target-row button').trigger('click');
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

it('translates charger faults without exposing driver codes', () => {
  for (const [codes, reason] of [
    ['err_temp err_10 err_11 over_temperature overtemp', '温度过高'],
    ['err_ocp', '电流过大'], ['err_a_ovp err_b_ovp err_c_ovp', '电压过高'],
    ['err_leak', '漏电'], ['err_leak_sck', '漏电自检失败'], ['err_pe', '接地故障'],
    ['err_cp', '与车辆通信失败'], ['err_esb', '急停已按下'], ['unknown_code', '充电桩故障'],
  ] as const) {
    for (const code of codes.split(' ')) expect(formatChargerFault(code)).toBe(reason);
  }
});

describe('车库舞台', () => {
  it.each([
    ['unplugged', false, 'idle'], ['plugged_in', true, 'idle'], ['scheduled', true, 'idle'],
    ['charging', true, 'ok'], ['paused', true, 'half'], ['completed', true, 'idle'],
    ['fault', true, 'danger'], ['charger_free_fault', false, 'danger'], ['offline', true, 'idle'],
  ] as const)('%s', (status, wired, tone) => {
    const charger = makeCharger({
      status: ['scheduled', 'offline'].includes(status) ? 'plugged_in' : status,
      schedule: { active: status === 'scheduled', start_at: null, source: null },
    });
    expect(garageScene(charger, makeVehicle({ soc: 72, target_soc: 80 }), status === 'offline'))
      .toEqual({ wired, tone, dim: status === 'offline', level: .72, target: .8, flow: status === 'charging' });
  });
  it('故障优先于充电功率', () => {
    expect(garageScene(makeCharger({ status: 'charging', faults: ['err_cp'], power_kw: 3 }), makeVehicle()))
      .toMatchObject({ tone: 'danger', flow: false, wired: true });
  });
  it('离线保留未插枪状态', () => {
    expect(garageScene(makeCharger({ status: 'unplugged', available: false }), makeVehicle()).wired).toBe(false);
  });
  it('缺少车辆', () => expect(garageScene(makeCharger())).toMatchObject({ level: null, target: null }));
  it('缺少充电桩', () => expect(garageScene(undefined, makeVehicle())).toMatchObject({ wired: false, flow: false }));
  it('无电量', () => expect(garageScene(makeCharger(), makeVehicle({ soc: null })).level).toBeNull());
  it('无目标', () => expect(garageScene(makeCharger(), makeVehicle({ target_soc: null })).target).toBeNull());
  it('本机记忆', () => {
    localStorage.removeItem('ha_view');
    const ui = useUiStore(createPinia());
    expect(ui.spatial).toBe(true);
    ui.selectView(false);
    expect(useUiStore(createPinia()).spatial).toBe(false);
    ui.selectView(true);
    expect(useUiStore(createPinia()).spatial).toBe(true);
    localStorage.removeItem('ha_view');
  });
  it.each(['', 'SwiftShader', 'llvmpipe', 'Software', 'Basic Render Driver'])('回退卡片 %s', name => {
    const canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getContext').mockReturnValue(name ? {
      getExtension: (key: string) => key === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 37446 } : null,
      getParameter: () => name,
    } as unknown as WebGL2RenderingContext : null);
    expect(supportsSpatial(canvas)).toBe(false);
  });
});
