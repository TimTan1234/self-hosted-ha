import { createAgent } from '@ui-sdk/vue/agent';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaPlayerDevice, WsActionResultMessage } from '@/api/types';
import DeviceActionPicker from '@/components/controls/DeviceActionPicker.vue';
import MediaPlayerDetailPanel from '@/components/details/MediaPlayerDetailPanel.vue';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import { useDevicesStore } from '@/stores/devices';
import { useUiStore } from '@/stores/ui';
import { formatActionChinese, resolveDeviceIcon } from '@/utils/deviceMeta';
import { homeDeviceRows } from '@/utils/homeDevices';
import { offActionForKioskDevice } from '@/utils/kiosk';
import { mediaStatus, mediaVolume, playback } from '@/utils/media';
import { sceneImpact } from '@/utils/sceneImpact';

function sample(patch: Partial<MediaPlayerDevice> = {}): MediaPlayerDevice {
  return { type: 'media_player', alias: 'lounge.screen', name: '电视', room: 'lounge',
    icon: null, actions: ['play', 'pause', 'play_pause', 'set_volume'], options: {}, last_changed: null,
    available: true, pending: false, favorite: true, state: 'playing', playing: true,
    title: '雨声', volume: 28, ...patch };
}

describe('media controls', () => {
  const agent = createAgent();
  beforeEach(() => {
    setActivePinia(createPinia());
    Element.prototype.getAnimations ??= () => [];
  });
  afterEach(() => {
    useDevicesStore().reset();
    useUiStore().reset();
  });

  it('edits volume as a numeric percentage in the action picker', async () => {
    const player = sample();
    const action = { device: player.alias, action: 'set_volume', params: { volume: 35 } };
    const view = mount(DeviceActionPicker, { props: { devices: [player], idPrefix: 'media', modelValue: action } });
    expect(view.get('label[for=media-vol]').text()).toBe('音量 %');
    const input = view.get('#media-vol');
    expect(input.attributes('inputmode')).toBe('numeric');
    await input.setValue('42');
    expect(view.emitted('update:modelValue')?.at(-1)).toEqual([{ ...action, params: { volume: 42 } }]);
    view.unmount();
  });

  it('prefers explicit commands and never toggles a player that only supports the other direction', () => {
    expect(playback(sample())?.action).toBe('pause');
    expect(playback(sample({ state: 'paused' }))?.action).toBe('play');
    expect(playback(sample({ actions: ['play', 'play_pause'] }))).toBeNull();
    expect(playback(sample({ state: 'paused', actions: ['pause', 'play_pause'] }))).toBeNull();
    expect(playback(sample({ actions: ['play_pause'] }))?.action).toBe('play_pause');
    expect(playback(sample({ state: 'off' }))).toBeNull();
    expect(playback(sample({ state: null }))).toBeNull();
    expect(mediaStatus(sample({ state: 'unknown' }))).toContain('待确认');
    for (const volume of [null, NaN, -2, 101]) expect(mediaVolume(sample({ volume }))).toBeNull();
    expect(mediaVolume(sample({ volume: 0 }))).toBe(0);
  });

  it('keeps room-wide off and the home power shortcut separate from playback', () => {
    const player = sample();
    expect(resolveDeviceIcon(player)).not.toBe(resolveDeviceIcon(sample({ name: '音箱' })));
    const row = homeDeviceRows({ [player.alias]: player }, () => true)[0];
    expect(row.state).toBe('on');
    expect(offActionForKioskDevice(player)).toBeNull();
    const tile = mount(DeviceTile, { props: { device: player, forceOffline: false } });
    expect(tile.get('.tile-open-btn').attributes('aria-label')).toContain('播放中，音量 28%');
    expect(tile.get('.tile-icon').attributes('aria-label')).toBe('暂停电视');
    expect(formatActionChinese('set_volume', { volume: 0 })).toBe('音量 0%');
    expect(sceneImpact({ device: player.alias, action: 'play', params: {} }, player, true)).toBe('已符合');
    expect(sceneImpact({ device: player.alias, action: 'pause', params: {} }, player, true)).toBe('将改变');
  });

  it('shows playback state without a volume reading and hides all controls when off', async () => {
    const panel = mount(MediaPlayerDetailPanel, { props: { device: sample({ volume: null }), offline: false } });
    const states = { playing: '播放中', idle: '空闲', paused: '已暂停', buffering: '缓冲中',
      standby: '待机', on: '已开启', unknown: '--' };
    for (const [state, label] of Object.entries(states)) {
      await panel.setProps({ device: sample({ state, volume: null }) });
      expect(panel.get('.detail-value').text()).toBe(label);
      expect(panel.get('input').attributes('aria-label')).toBe('音量 %');
      expect(panel.get('button[type=submit]').attributes('aria-label')).toBe('设置音量');
    }
    for (const volume of [null, 28]) {
      await panel.setProps({ device: sample({ state: 'off', volume }) });
      expect(panel.text()).toBe('关');
      expect(panel.find('input, button').exists()).toBe(false);
    }
    panel.unmount();
  });

  it('does not render unsupported controls or stale media while offline', async () => {
    const device = sample({ actions: [] });
    useDevicesStore().applySnapshot({ [device.alias]: device });
    const tile = mount(DeviceTile, { props: { device } });
    const panel = mount(MediaPlayerDetailPanel, { props: { device, offline: false } });
    expect(tile.get('.tile-open-btn').attributes('aria-label')).toContain('只读');
    expect(tile.findAll('button')).toHaveLength(1);
    expect(panel.get('.detail-value').text()).toBe('28%');
    expect(panel.find('button').exists()).toBe(false);
    await panel.setProps({ device: sample(), offline: true });
    expect(panel.text()).not.toContain('雨声');
    expect(panel.get('button').attributes('disabled')).toBeDefined();
    expect(panel.get('input').attributes('disabled')).toBeDefined();
    tile.unmount();
    panel.unmount();
  });

  it('labels playback and volume, blocks repeated pauses, restores the confirmed volume on error', async () => {
    const device = sample();
    const store = useDevicesStore();
    store.applySnapshot({ [device.alias]: device });
    const sent: string[] = [];
    store.setActionSender((_, action, args) => {
      sent.push(action + JSON.stringify(args));
      return 'media-' + sent.length;
    });
    const panel = mount(MediaPlayerDetailPanel, { attachTo: document.body, props: { device, offline: false } });
    try {
      await flushPromises();
      expect(agent.snapshot().map(item => item.label)).toContain('暂停电视');
      expect(panel.get('input[type="range"]').attributes('aria-label')).toBe('音量');
      const button = panel.get('button[aria-label="暂停电视"]');
      await button.trigger('click');
      await button.trigger('click');
      expect(sent).toEqual(['pause{}']);
      store.handleActionResult({ type: 'action_result', request_id: 'media-1', ok: false, error: 'timeout', message: null });
      await panel.get('input[type=range]').trigger('keydown', { key: 'ArrowDown' });
      expect(sent[1]).toBe('set_volume{"volume":27}');
      expect(store.byAlias[device.alias]).toHaveProperty('volume', 27);
      store.handleActionResult({ type: 'action_result', request_id: 'media-2', ok: false, error: 'ha_error', message: null });
      expect(store.byAlias[device.alias]).toHaveProperty('volume', 28);
    } finally { panel.unmount(); }
  });
});

describe('media command results and scene impact', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    useDevicesStore().reset();
    useUiStore().reset();
  });

  function sendVolume(volume: number | null) {
    const device = sample({ volume });
    const store = useDevicesStore();
    store.applySnapshot({ [device.alias]: device });
    store.setActionSender(() => 'vol-1');
    return { store, device, ui: useUiStore() };
  }
  const result = (ok: boolean): WsActionResultMessage => ({
    type: 'action_result', request_id: 'vol-1', ok, error: ok ? null : 'ha_error', message: null,
  });

  it('ends a volume command on a player without a reading as sent, with no restore warning', async () => {
    const { store, device, ui } = sendVolume(null);
    await store.dispatchAction(device.alias, 'set_volume', { volume: 30 });
    store.handleActionResult(result(true));
    expect(store.isDevicePending(device.alias)).toBe(false);
    vi.advanceTimersByTime(2500);
    const titles = ui.toasts.map(toast => toast.title);
    expect(titles).toContain('已发送');
    expect(titles).not.toContain('未收到设备状态，已恢复上次读数');
  });

  it('still reports a failed volume command on a player without a reading', async () => {
    const { store, device, ui } = sendVolume(null);
    await store.dispatchAction(device.alias, 'set_volume', { volume: 30 });
    store.handleActionResult(result(false));
    expect(store.isDevicePending(device.alias)).toBe(false);
    expect(ui.toasts[0]?.variant).toBe('error');
    expect(ui.toasts.map(toast => toast.title)).not.toContain('已发送');
    expect((store.byAlias[device.alias] as MediaPlayerDevice).volume).toBeNull();
  });

  it('keeps the restore warning for a player with a reading and no device update', async () => {
    const { store, device, ui } = sendVolume(28);
    await store.dispatchAction(device.alias, 'set_volume', { volume: 30 });
    store.handleActionResult(result(true));
    expect(store.isDevicePending(device.alias)).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(store.isDevicePending(device.alias)).toBe(false);
    expect(ui.toasts[0]?.title).toBe('未收到设备状态，已恢复上次读数');
    expect((store.byAlias[device.alias] as MediaPlayerDevice).volume).toBe(28);
  });

  it('shows a scene change for play or pause only when the player is in the other direction', () => {
    const item = (action: string) => ({ device: 'lounge.screen', action, params: {} });
    expect(sceneImpact(item('pause'), sample({ state: 'idle', playing: false }), true)).toBe('已符合');
    expect(sceneImpact(item('pause'), sample({ state: 'off', playing: false }), true)).toBe('已符合');
    expect(sceneImpact(item('pause'), sample({ state: 'playing' }), true)).toBe('将改变');
    expect(sceneImpact(item('play'), sample({ state: 'buffering', playing: false }), true)).toBe('已符合');
  });
});
