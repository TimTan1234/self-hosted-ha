import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import * as api from '@/api/http';
import { useRoomOff } from '@/composables/useRoomOff';
import type { CoverDevice, ClimateDevice, LightDevice, SwitchDevice } from '@/api/types';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';

function makeLight(overrides: Partial<LightDevice> = {}): LightDevice {
  return {
    alias: 'room_a.main_light',
    name: '主灯',
    room: 'room_a',
    type: 'light',
    favorite: true,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle', 'set_brightness', 'set_color_temp'],
    available: true,
    last_changed: '2026-12-02T00:00:00Z',
    pending: false,
    on: false,
    brightness: null,
    color_temp_k: 4000,
    rgb: null,
    min_color_temp_k: 2000,
    max_color_temp_k: 6500,
    color_modes: ['color_temp'],
    ...overrides,
  };
}

function makeSwitch(overrides: Partial<SwitchDevice> = {}): SwitchDevice {
  return {
    alias: 'room_a.outlet',
    name: '插座',
    room: 'room_a',
    type: 'switch',
    favorite: false,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle'],
    available: true,
    last_changed: '2026-12-02T00:00:00Z',
    pending: false,
    on: false,
    ...overrides,
  };
}

function makeClimate(overrides: Partial<ClimateDevice> = {}): ClimateDevice {
  return {
    alias: 'room_a.ac',
    name: '空调',
    room: 'room_a',
    type: 'climate',
    favorite: true,
    icon: null,
    options: { temp_range: [16, 30] },
    actions: ['set_mode', 'set_target_temp', 'set_fan_mode'],
    available: true,
    last_changed: '2026-12-02T00:00:00Z',
    pending: false,
    mode: 'cool',
    current_temp: 25,
    target_temp: 23,
    target_temp_low: null,
    target_temp_high: null,
    fan_mode: 'auto',
    hvac_action: 'cooling',
    modes: ['off', 'cool', 'heat', 'auto'],
    fan_modes: ['auto', 'low', 'high'],
    min_temp: 16,
    max_temp: 30,
    ...overrides,
  };
}

describe('useDevicesStore state machine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setActivePinia(createPinia());
  });

  afterEach(() => {
    useDevicesStore().reset();
    useUiStore().reset();
    vi.useRealTimers();
  });

  it.each([
    [false, ['toggle', 'turn_on'], 'turn_on'],
    [true, ['toggle', 'turn_off'], 'turn_off'],
    [true, ['toggle'], 'toggle'],
    [false, ['toggle', 'turn_off'], 'toggle'],
  ] as const)('toggle 按当前状态 %s 和支持动作 %s 发送 %s', async (on, actions, expected) => {
    const store = useDevicesStore();
    const light = makeLight({ on, actions: [...actions] });
    store.applySnapshot({ [light.alias]: light });
    const send = vi.fn(() => 'request');
    store.setActionSender(send);
    await store.dispatchAction(light.alias, 'toggle');
    expect(send).toHaveBeenCalledWith(light.alias, expected, {});
  });

  it.each(['receipt', 'update'])('batch waits for both events, %s first', async first => {
    const store = useDevicesStore();
    const light = makeLight({ on: true });
    store.applySnapshot({ [light.alias]: light });
    store.setActionSender(() => 'batch');
    const done = vi.fn();
    const result = store.dispatchAndConfirm(light.alias, 'turn_off', {}).then(done);
    const receipt = () => store.handleActionResult({
      type: 'action_result', request_id: 'batch', ok: true, error: null, message: null,
    });
    const update = () => store.applyDeviceUpdate(light.alias, { ...light, on: false });
    (first === 'receipt' ? receipt : update)();
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    (first === 'receipt' ? update : receipt)();
    await result;
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ on: false }));
  });

  it.each(['timeout', 'superseded', 'disconnect', 'snapshot', 'receipt-only', 'rejected'])(
    'does not count an optimistic state as confirmed on %s', async reason => {
      const store = useDevicesStore();
      const light = makeLight({ on: true });
      store.applySnapshot({ [light.alias]: light });
      store.setActionSender(() => 'batch');
      const result = store.dispatchAndConfirm(light.alias, 'turn_off', {});
      if (reason === 'disconnect') store.handleConnectionChange(false);
      else if (reason === 'snapshot') store.applySnapshot({ [light.alias]: light });
      else if (reason !== 'timeout') store.handleActionResult({
        type: 'action_result', request_id: 'batch', ok: reason !== 'rejected',
        superseded: reason === 'superseded', error: null, message: null,
      });
      vi.advanceTimersByTime(6000);
      expect(await result).toBeUndefined();
      expect(store.byAlias[light.alias]).toMatchObject({ on: true });
    },
  );

  it('blocks commands until a live snapshot arrives after reconnection', async () => {
    const connection = useConnectionStore();
    const store = useDevicesStore();
    const light = makeLight();
    store.applySnapshot({ [light.alias]: light });
    const send = vi.fn(() => 'new');
    store.setActionSender(send);
    connection.setWsStatus('disconnected');
    connection.setWsStatus('connected');
    expect((await store.toggleDevicePower(light.alias)).accepted).toBe(false);
    connection.markLiveSnapshot();
    expect((await store.toggleDevicePower(light.alias)).accepted).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('snapshot replaces all devices and removes stale entries', () => {
    const store = useDevicesStore();
    store.applySnapshot({
      'room_a.main_light': makeLight(),
      'room_a.outlet': makeSwitch(),
    });
    expect(Object.keys(store.byAlias)).toHaveLength(2);

    store.applySnapshot({
      'room_a.main_light': makeLight({ on: true, brightness: 80 }),
    });
    expect(Object.keys(store.byAlias)).toEqual(['room_a.main_light']);
    expect((store.byAlias['room_a.main_light'] as LightDevice).brightness).toBe(80);
  });

  it('device_update merges a single device without overwriting siblings', () => {
    const store = useDevicesStore();
    store.applySnapshot({
      'room_a.main_light': makeLight({ on: false }),
      'room_a.outlet': makeSwitch({ on: true }),
    });

    store.applyDeviceUpdate('room_a.main_light', makeLight({ on: true, brightness: 65 }));

    expect((store.byAlias['room_a.main_light'] as LightDevice).on).toBe(true);
    expect((store.byAlias['room_a.main_light'] as LightDevice).brightness).toBe(65);
    expect((store.byAlias['room_a.outlet'] as SwitchDevice).on).toBe(true);
  });

  it('optimistic success when action_result arrives before device_update', async () => {
    const store = useDevicesStore();
    store.applySnapshot({ 'room_a.main_light': makeLight({ on: false }) });
    store.setActionSender(() => 'req-1');

    await store.dispatchAction('room_a.main_light', 'toggle');
    expect((store.byAlias['room_a.main_light'] as LightDevice).on).toBe(true);
    expect(store.isDevicePending('room_a.main_light')).toBe(true);

    store.handleActionResult({
      type: 'action_result',
      request_id: 'req-1',
      ok: true,
      error: null,
      message: null,
      superseded: false,
    });
    expect(store.isDevicePending('room_a.main_light')).toBe(true);

    store.applyDeviceUpdate('room_a.main_light', makeLight({ on: true, brightness: 72 }));
    expect(store.isDevicePending('room_a.main_light')).toBe(false);
    expect((store.byAlias['room_a.main_light'] as LightDevice).brightness).toBe(72);
  });

  it('optimistic success when device_update arrives before action_result', async () => {
    const store = useDevicesStore();
    store.applySnapshot({ 'room_a.main_light': makeLight({ on: false }) });
    store.setActionSender(() => 'req-2');

    await store.dispatchAction('room_a.main_light', 'turn_on', { brightness: 50 });
    expect(store.isDevicePending('room_a.main_light')).toBe(true);

    store.applyDeviceUpdate('room_a.main_light', makeLight({ on: true, brightness: 48 }));
    expect((store.byAlias['room_a.main_light'] as LightDevice).brightness).toBe(48);
    expect(store.isDevicePending('room_a.main_light')).toBe(true);

    store.handleActionResult({
      type: 'action_result',
      request_id: 'req-2',
      ok: true,
      error: null,
      message: null,
      superseded: false,
    });
    expect(store.isDevicePending('room_a.main_light')).toBe(false);
  });

  it('settles after 2000ms if action_result ok arrives and no device_update follows', async () => {
    const store = useDevicesStore();
    store.applySnapshot({ 'room_a.main_light': makeLight({ on: false }) });
    store.setActionSender(() => 'req-3');

    await store.dispatchAction('room_a.main_light', 'toggle');
    store.handleActionResult({
      type: 'action_result',
      request_id: 'req-3',
      ok: true,
      error: null,
      message: null,
    });

    vi.advanceTimersByTime(1999);
    expect(store.isDevicePending('room_a.main_light')).toBe(true);

    vi.advanceTimersByTime(1);
    expect(store.isDevicePending('room_a.main_light')).toBe(false);
  });

  it('rolls back snapshot and pushes error toast on action_result ok:false', async () => {
    const store = useDevicesStore();
    const ui = useUiStore();
    store.applySnapshot({
      'room_a.main_light': makeLight({ on: false, brightness: null }),
    });
    store.setActionSender(() => 'req-err');

    await store.dispatchAction('room_a.main_light', 'toggle');
    expect((store.byAlias['room_a.main_light'] as LightDevice).on).toBe(true);

    store.handleActionResult({
      type: 'action_result',
      request_id: 'req-err',
      ok: false,
      error: 'ha_error',
      message: 'device failed',
      superseded: false,
    });

    expect((store.byAlias['room_a.main_light'] as LightDevice).on).toBe(false);
    expect(store.isDevicePending('room_a.main_light')).toBe(false);
    expect(store.hasDeviceErrorFlash('room_a.main_light')).toBe(true);
    expect(ui.toasts[0]?.variant).toBe('error');
    expect(ui.toasts[0]?.title).toBe('主灯：设备没有执行');
  });

  it('rolls back and notifies timeout after 5000ms with no action_result', async () => {
    const store = useDevicesStore();
    const ui = useUiStore();
    store.applySnapshot({ 'room_a.main_light': makeLight({ on: false }) });
    store.setActionSender(() => 'req-timeout');

    await store.dispatchAction('room_a.main_light', 'toggle');
    expect((store.byAlias['room_a.main_light'] as LightDevice).on).toBe(true);

    vi.advanceTimersByTime(4999);
    expect(store.isDevicePending('room_a.main_light')).toBe(true);

    vi.advanceTimersByTime(1);
    expect(store.isDevicePending('room_a.main_light')).toBe(false);
    expect((store.byAlias['room_a.main_light'] as LightDevice).on).toBe(false);
    expect(ui.toasts[0]?.title).toBe('主灯：设备没有响应');
  });

  it('ignores superseded action_result without rollback or toast', async () => {
    const store = useDevicesStore();
    const ui = useUiStore();
    let seq = 0;
    store.applySnapshot({ 'room_a.main_light': makeLight({ on: true, brightness: 20 }) });
    store.setActionSender(() => `req-${++seq}`);

    await store.dispatchAction('room_a.main_light', 'set_brightness', { brightness: 40 });
    await store.dispatchAction('room_a.main_light', 'set_brightness', { brightness: 85 });

    store.handleActionResult({
      type: 'action_result',
      request_id: 'req-1',
      ok: true,
      error: null,
      message: null,
      superseded: true,
    });

    expect(ui.toasts).toHaveLength(0);
    expect(store.isDevicePending('room_a.main_light')).toBe(true);
    expect((store.byAlias['room_a.main_light'] as LightDevice).brightness).toBe(85);
  });

  it('preserves original snapshot across rapid double taps and ignores stale first result', async () => {
    const store = useDevicesStore();
    let seq = 0;
    store.applySnapshot({ 'room_a.outlet': makeSwitch({ on: false }) });
    store.setActionSender(() => `tap-${++seq}`);

    await store.dispatchAction('room_a.outlet', 'toggle'); // optimistic: true, snapshotBefore: false
    await store.dispatchAction('room_a.outlet', 'toggle'); // optimistic: false, keeps snapshotBefore: false

    store.handleActionResult({
      type: 'action_result',
      request_id: 'tap-1',
      ok: true,
      error: null,
      message: null,
    });
    expect(store.isDevicePending('room_a.outlet')).toBe(true);

    store.handleActionResult({
      type: 'action_result',
      request_id: 'tap-2',
      ok: true,
      error: null,
      message: null,
    });
    store.applyDeviceUpdate('room_a.outlet', makeSwitch({ on: false }));
    expect(store.isDevicePending('room_a.outlet')).toBe(false);
  });

  it('blocks actions when available=false or ha_connected=false', async () => {
    const store = useDevicesStore();
    const connection = useConnectionStore();
    const sender = vi.fn(() => 'should-not-send');
    store.setActionSender(sender);

    store.applySnapshot({
      'room_a.main_light': makeLight({ available: false }),
      'room_a.outlet': makeSwitch({ available: true }),
    });

    const unavailableRes = await store.dispatchAction('room_a.main_light', 'toggle');
    expect(unavailableRes.accepted).toBe(false);
    expect(store.isDeviceOffline('room_a.main_light')).toBe(true);

    connection.setHaConnected(false);
    const haOfflineRes = await store.dispatchAction('room_a.outlet', 'toggle');
    expect(haOfflineRes.accepted).toBe(false);
    expect(store.isDeviceOffline('room_a.outlet')).toBe(true);
    expect(sender).not.toHaveBeenCalled();
  });

  it('取消未发送的拖动恢复确认值，等待响应时保留预览值', async () => {
    const store = useDevicesStore();
    const light = makeLight({ on: true, brightness: 20 });
    const { alias } = light;
    store.applySnapshot({ [alias]: light });
    store.setActionSender(() => 'brightness');
    for (const send of [false, true]) {
      store.beginDrag(alias);
      store.previewDragState(alias, { brightness: 40 });
      expect(store.byAlias[alias]).toMatchObject({ brightness: 40 });
      if (send) await store.dispatchAction(alias, 'turn_on', { brightness: 40 });
      store.endDrag(alias);
      expect(store.isDevicePending(alias)).toBe(send);
      expect(store.byAlias[alias]).toMatchObject({ brightness: send ? 40 : 20 });
    }
  });

  it.each(['moving', 'stopped', 'failed', 'timeout'])('全关只在回执成功且半开窗帘仍在移动时确认：%s', async outcome => {
    const store = useDevicesStore();
    const cover: CoverDevice = { ...makeSwitch(), alias: 'room_a.cover', type: 'cover', name: '窗帘',
      actions: ['close'], position: 100, state: 'open', moving: false };
    store.applySnapshot({ [cover.alias]: cover });
    const send = vi.fn(() => 'close');
    store.setActionSender(send);
    const room = useRoomOff(() => cover.room, () => Object.values(store.byAlias));
    const result = room.turnOffAllRoomDevices();
    expect(send).toHaveBeenCalledWith(cover.alias, 'close', {});
    store.applyDeviceUpdate(cover.alias, { ...cover, position: 50, moving: outcome !== 'stopped' });
    if (outcome === 'timeout') vi.advanceTimersByTime(10000);
    else store.handleActionResult({ type: 'action_result', request_id: 'close', ok: outcome !== 'failed', error: null, message: null });
    await result;
    expect(useUiStore().toasts.some(t => t.title.includes('未确认：窗帘'))).toBe(outcome !== 'moving');
  });

  it('buffers incoming device_update during active slider drag and reconciles on endDrag', () => {
    const store = useDevicesStore();
    store.applySnapshot({
      'room_a.main_light': makeLight({ on: true, brightness: 30 }),
    });

    store.beginDrag('room_a.main_light');
    store.previewDragState('room_a.main_light', { brightness: 75 });
    store.applyDeviceUpdate('room_a.main_light', makeLight({ on: true, brightness: 45 }));

    // Stomping prevented while dragging
    expect((store.byAlias['room_a.main_light'] as LightDevice).brightness).toBe(75);

    store.endDrag('room_a.main_light');
    expect((store.byAlias['room_a.main_light'] as LightDevice).brightness).toBe(45);
  });

  it('does not retry via REST when sending loses the live connection', async () => {
    const store = useDevicesStore();
    const connection = useConnectionStore();
    connection.setWsStatus('connected');
    connection.markLiveSnapshot();
    const lamp = makeLight({ on: false });
    store.applySnapshot({ [lamp.alias]: lamp });
    const rest = vi.fn();
    store.setRestActionExecutor(rest);
    store.setActionSender(() => {
      connection.setWsStatus('disconnected');
      store.handleConnectionChange(false, true);
      return null;
    });
    const result = await store.dispatchAction(lamp.alias, 'toggle');
    expect(result.accepted).toBe(false);
    expect(rest).not.toHaveBeenCalled();
    expect(store.isDevicePending(lamp.alias)).toBe(false);
    expect(store.byAlias[lamp.alias]).toEqual(lamp);
  });

  it('falls back to REST executor when WS is unavailable', async () => {
    const store = useDevicesStore();
    store.applySnapshot({ 'room_a.outlet': makeSwitch({ on: false }) });
    store.setActionSender(() => null);

    const restSpy = vi.fn(async () => ({
      ok: false,
      alias: 'room_a.outlet',
      action: 'turn_on',
      error: 'ha_unavailable' as const,
      message: 'down',
      context_id: null,
      superseded: false,
    }));
    store.setRestActionExecutor(restSpy);

    await store.dispatchAction('room_a.outlet', 'toggle');
    expect(restSpy).toHaveBeenCalledWith('room_a.outlet', 'turn_on', {});
    expect((store.byAlias['room_a.outlet'] as SwitchDevice).on).toBe(false);
    expect(useUiStore().toasts[0]?.title).toBe('插座：智能家居中枢未连接');
  });

  it('toggleDevicePower switches climate off and restores remembered mode', async () => {
    const store = useDevicesStore();
    const sent: Array<{ alias: string; action: string; params: Record<string, unknown> }> = [];
    store.setActionSender((alias, action, params) => {
      sent.push({ alias, action, params });
      return `c-${sent.length}`;
    });

    store.applySnapshot({
      'room_a.ac': makeClimate({ mode: 'heat', hvac_action: 'heating' }),
    });

    await store.toggleDevicePower('room_a.ac');
    expect(sent[0]).toEqual({ alias: 'room_a.ac', action: 'set_mode', params: { mode: 'off' } });
    store.applyDeviceUpdate('room_a.ac', makeClimate({ mode: 'off', hvac_action: 'off' }));
    store.handleActionResult({
      type: 'action_result',
      request_id: 'c-1',
      ok: true,
      error: null,
      message: null,
    });

    await store.toggleDevicePower('room_a.ac');
    expect(sent[1]).toEqual({ alias: 'room_a.ac', action: 'set_mode', params: { mode: 'heat' } });
  });

  it('keeps optimistic patches and local slider previews out of the offline cache', async () => {
    const store = useDevicesStore();
    const light = makeLight({ on: true, brightness: 34 });
    const alias = light.alias;
    store.applySnapshot({ [alias]: light });
    store.setActionSender(() => 'set');
    store.beginDrag(alias);
    store.previewDragState(alias, { brightness: 88 });
    await store.dispatchAction(alias, 'turn_on', { brightness: 88 });
    expect(store.confirmedSnapshot()[alias]).toMatchObject({ brightness: 34 });
    store.applyDeviceUpdate(alias, { ...light, brightness: 61 });
    expect(store.confirmedSnapshot()[alias]).toMatchObject({ brightness: 61 });
    store.handleConnectionChange(false, true);
    store.endDrag(alias);
    expect(store.byAlias[alias]).toMatchObject({ brightness: 61 });
    expect(store.isDevicePending(alias)).toBe(false);
    store.applyDeviceRemoved(alias);
    expect(store.confirmedSnapshot()).toEqual({});
  });

  it('does not confirm a drag command with another panel’s earlier update', async () => {
    const store = useDevicesStore();
    const light = makeLight({ brightness: 22, on: true });
    const alias = light.alias;
    store.applySnapshot({ [alias]: light });
    store.setActionSender(() => 'last');
    store.beginDrag(alias);
    store.applyDeviceUpdate(alias, { ...light, brightness: 50 });
    await store.dispatchAction(alias, 'turn_on', { brightness: 75 });
    store.endDrag(alias);
    store.handleActionResult({ type: 'action_result', request_id: 'last', ok: true, error: null, message: null });
    expect(store.isDevicePending(alias)).toBe(true);
    vi.advanceTimersByTime(10000);
    expect(store.byAlias[alias]).toMatchObject({ brightness: 50 });
  });

  it('merges a delayed favorite reply without reverting a newer remote brightness', async () => {
    const store = useDevicesStore();
    const light = makeLight({ brightness: 22, on: true });
    store.applySnapshot({ [light.alias]: light });
    const favorite = vi.spyOn(api, 'setDeviceFavorite').mockResolvedValueOnce({ ...light, favorite: false });
    try {
      const request = store.setDeviceFavorite(light.alias, false);
      store.applyDeviceUpdate(light.alias, { ...light, brightness: 68 });
      await request;
      expect(store.byAlias[light.alias]).toMatchObject({ brightness: 68, favorite: false });
      expect(store.confirmedSnapshot()[light.alias]).toMatchObject({ brightness: 68, favorite: false });
    } finally {
      favorite.mockRestore();
    }
  });
});

describe('protected power', () => {
  beforeEach(() => { setActivePinia(createPinia()); });
  afterEach(() => {
    useDevicesStore().reset();
    vi.restoreAllMocks();
  });

  it('rejects duplicate taps and invalidates an in-flight confirmation across a disconnect', async () => {
    const store = useDevicesStore();
    const sw = makeSwitch({ protect_power: true, on: true });
    store.applySnapshot({ [sw.alias]: sw });
    let finish!: (result: { ticket: string }) => void;
    const prepare = vi.spyOn(api, 'preparePowerOff').mockImplementation(() =>
      new Promise(resolve => { finish = resolve; }),
    );
    const rest = vi.fn();
    store.setRestActionExecutor(rest);
    const first = store.toggleDevicePower(sw.alias);
    store.answerPowerReview(true);
    await Promise.resolve();
    expect(prepare).toHaveBeenCalledOnce();
    const duplicate = store.toggleDevicePower(sw.alias);
    expect(store.powerReview).toBeNull();
    expect((await duplicate).accepted).toBe(false);
    store.handleConnectionChange(false);
    store.handleConnectionChange(true);
    const fresh = store.toggleDevicePower(sw.alias);
    finish({ ticket: 'old' });
    expect((await first).accepted).toBe(false);
    expect(store.powerReview?.alias).toBe(sw.alias);
    store.answerPowerReview();
    expect((await fresh).accepted).toBe(false);
    expect(rest).not.toHaveBeenCalled();
  });

  it('cancels without sending and sends a single explicit turn_off only after approval', async () => {
    const store = useDevicesStore();
    const sw = makeSwitch({ protect_power: true, on: true });
    store.applySnapshot({ [sw.alias]: sw });
    const prepare = vi.spyOn(api, 'preparePowerOff').mockResolvedValue({ ticket: 'once' });
    const ws = vi.fn();
    const rest = vi.fn().mockResolvedValue({ ok: true });
    store.setActionSender(ws);
    store.setRestActionExecutor(rest);
    const cancelled = store.toggleDevicePower(sw.alias);
    expect(store.powerReview?.name).toBe(sw.name);
    store.answerPowerReview();
    expect((await cancelled).accepted).toBe(false);
    expect(prepare).not.toHaveBeenCalled();
    const approved = store.toggleDevicePower(sw.alias);
    store.answerPowerReview(true);
    store.answerPowerReview(true);
    expect((await approved).accepted).toBe(true);
    expect(ws).not.toHaveBeenCalled();
    expect(rest).toHaveBeenCalledExactlyOnceWith(sw.alias, 'turn_off', {}, 'once');
  });

  it('invalidates confirmation if the snapshot changes during the request', async () => {
    const store = useDevicesStore();
    const sw = makeSwitch({ protect_power: true, on: true });
    store.applySnapshot({ [sw.alias]: sw });
    vi.spyOn(api, 'preparePowerOff').mockImplementation(async () => {
      store.applySnapshot({ [sw.alias]: sw });
      return { ticket: 'expired' };
    });
    const rest = vi.fn();
    store.setRestActionExecutor(rest);
    const result = store.dispatchAction(sw.alias, 'turn_off');
    store.answerPowerReview(true);
    expect((await result).accepted).toBe(false);
    expect(rest).not.toHaveBeenCalled();
  });
});
