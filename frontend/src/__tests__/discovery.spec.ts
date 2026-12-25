import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiHttpError } from '@/api/http';
import { handleWsMessage } from '@/api/session';
import type { DiscoveryCandidate, LightDevice, SwitchDevice } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { useDiscoveryStore } from '@/stores/discovery';
import {
  countPrimaryCandidates,
  defaultSelectedEntityIds,
  formatDiscoveryState,
  formatRemoveConflictMessage,
  groupCandidatesByDevice,
  groupCandidatesByParent,
  isCandidateDefaultSelected,
  isPrimaryCandidateType,
} from '@/utils/discovery';

vi.mock('@/api/http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/http')>();
  return {
    ...actual,
    getDiscovery: vi.fn(),
  };
});

import * as httpApi from '@/api/http';

it('uses the same state labels for contacts and switches', () => {
  expect(['open', 'on', 'closed', 'off'].map(formatDiscoveryState)).toEqual(['开', '开', '关', '关']);
});

function makeCandidate(overrides: Partial<DiscoveryCandidate> = {}): DiscoveryCandidate {
  return {
    entity_id: 'switch.desk_plug',
    type: 'switch',
    alias: 'study.desk_plug',
    name: '书桌插座',
    room: 'study',
    area: '书房',
    device_id: 'dev-plug-1',
    device_name: '米家智能插座 3',
    manufacturer: 'Xiaomi',
    model: 'ZNCZ05CM',
    first_seen: '2026-12-07T08:00:00Z',
    state: 'on',
    primary: true,
    parent_alias: null,
    ...overrides,
  };
}

function makeLight(alias = 'living.new_lamp', available = true): LightDevice {
  return {
    alias,
    name: '落地灯',
    room: 'living',
    type: 'light',
    favorite: false,
    discovered: true,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle'],
    available,
    last_changed: null,
    pending: false,
    on: available,
    brightness: available ? 80 : null,
    color_temp_k: available ? 4000 : null,
    rgb: null,
    min_color_temp_k: 2700,
    max_color_temp_k: 6500,
    color_modes: ['color_temp'],
  };
}

describe('discovery utils', () => {
  it('groups new devices by device_id into primary vs extra and separates parent_alias siblings', () => {
    const fanPrimary = makeCandidate({
      entity_id: 'fan.tower_fan',
      type: 'fan',
      alias: 'living.tower_fan',
      name: '米家塔扇',
      device_id: 'dev-fan-1',
      device_name: '米家直流变频塔扇',
      manufacturer: 'Xiaomi',
      model: 'BPTS01DM',
      area: '客厅',
      primary: true,
      parent_alias: null,
    });
    const fanBeep = makeCandidate({
      entity_id: 'switch.tower_fan_beep',
      type: 'switch',
      alias: 'living.tower_fan_beep',
      name: '塔扇提示音',
      device_id: 'dev-fan-1',
      device_name: '米家直流变频塔扇',
      manufacturer: 'Xiaomi',
      model: 'BPTS01DM',
      area: '客厅',
      primary: false,
      parent_alias: null,
    });
    const lampSibling = makeCandidate({
      entity_id: 'switch.screen_bar_delay',
      type: 'switch',
      alias: 'study.screen_bar_delay',
      name: '挂灯延时关',
      device_id: 'dev-lamp-existing',
      device_name: '米家屏幕挂灯',
      primary: false,
      parent_alias: 'study.monitor_bar',
    });
    const standalone = makeCandidate({
      entity_id: 'light.standalone',
      type: 'light',
      alias: 'living.standalone',
      name: '独立灯带',
      device_id: null,
      device_name: null,
      manufacturer: null,
      model: null,
      area: '客厅',
      primary: true,
      parent_alias: null,
    });

    const all = [fanPrimary, fanBeep, lampSibling, standalone];
    const groups = groupCandidatesByDevice(all);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.title).toBe('米家直流变频塔扇');
    expect(groups[0]?.subtitle).toBe('Xiaomi BPTS01DM · 客厅');
    expect(groups[0]?.primaryCandidates.map((c) => c.entity_id)).toEqual(['fan.tower_fan']);
    expect(groups[0]?.extraCandidates.map((c) => c.entity_id)).toEqual(['switch.tower_fan_beep']);
    expect(groups[1]?.title).toBe('独立灯带');
    expect(groups[1]?.extraCandidates).toHaveLength(0);

    const parentGroups = groupCandidatesByParent(all);
    expect(parentGroups).toHaveLength(1);
    expect(parentGroups[0]?.parentAlias).toBe('study.monitor_bar');
    expect(parentGroups[0]?.candidates.map((c) => c.entity_id)).toEqual([
      'switch.screen_bar_delay',
    ]);

    expect(countPrimaryCandidates(all)).toBe(2);
  });

  it('defaults only primary controllable entities checked; never checks non-primary, siblings, or sensors', () => {
    expect(isPrimaryCandidateType('light')).toBe(true);
    expect(isPrimaryCandidateType('switch')).toBe(true);
    expect(isPrimaryCandidateType('climate')).toBe(true);
    expect(isPrimaryCandidateType('cover')).toBe(true);
    expect(isPrimaryCandidateType('fan')).toBe(true);
    expect(isPrimaryCandidateType('sensor')).toBe(false);
    expect(isPrimaryCandidateType('binary_sensor')).toBe(false);

    const list = [
      makeCandidate({ entity_id: 'fan.a', type: 'fan', primary: true, parent_alias: null }),
      makeCandidate({ entity_id: 'switch.a_beep', type: 'switch', primary: false, parent_alias: null }),
      makeCandidate({ entity_id: 'switch.b_lock', type: 'switch', primary: false, parent_alias: 'study.bar' }),
      makeCandidate({ entity_id: 'sensor.a_power', type: 'sensor', primary: true, parent_alias: null }),
      makeCandidate({ entity_id: 'light.c', type: 'light', primary: true, parent_alias: null }),
    ];
    expect(isCandidateDefaultSelected(list[1]!)).toBe(false);
    expect(isCandidateDefaultSelected(list[2]!)).toBe(false);
    expect(defaultSelectedEntityIds(list)).toEqual(['fan.a', 'light.c']);
  });

  it('formats 409 removal conflict detail with scenes, schedules, and kiosk rooms', () => {
    const msg = formatRemoveConflictMessage(
      {
        message: "device 'living.new_lamp' is still used",
        scenes: ['movie', 'night'],
        schedules: ['sched_1'],
        kiosk: ['living'],
      },
      {
        sceneName: (id) => ({ movie: '影院模式', night: '晚安' }[id] ?? id),
        scheduleName: (id) => ({ sched_1: '工作日开灯' }[id] ?? id),
        roomName: (id) => ({ living: '客厅' }[id] ?? id),
      },
    );

    expect(msg).toContain('场景（影院模式、晚安）');
    expect(msg).toContain('定时（工作日开灯）');
    expect(msg).toContain('平板布局（客厅）');
    expect(msg).toContain('先从以下场景 / 定时 / 平板布局中移除');
  });
});

describe('discovery and device lifecycle WS store updates', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it('tracks primary count vs total from WS and REST, and hides for non-admin', async () => {
    const discovery = useDiscoveryStore();
    const primaryCand = makeCandidate({ entity_id: 'fan.tower', type: 'fan', primary: true });
    const extraCand = makeCandidate({
      entity_id: 'switch.tower_beep',
      type: 'switch',
      primary: false,
    });
    const siblingCand = makeCandidate({
      entity_id: 'switch.bar_lock',
      type: 'switch',
      primary: false,
      parent_alias: 'study.monitor_bar',
    });

    handleWsMessage({
      type: 'snapshot',
      devices: {},
      rooms: [],
      ha_connected: true,
      scenes: [],
      schedules: [],
      discovery: { count: 1, total: 3, candidates: [primaryCand, extraCand, siblingCand] },
    });

    expect(discovery.isAdmin).toBe(true);
    expect(discovery.count).toBe(1);
    expect(discovery.total).toBe(3);

    vi.mocked(httpApi.getDiscovery).mockResolvedValueOnce({
      candidates: [primaryCand, extraCand, siblingCand],
      ignored: [],
      last_scan_at: '2026-12-07T09:00:00Z',
      scan_mode: 'event',
      scan_error: null,
    });
    await discovery.fetchDiscovery();
    expect(discovery.count).toBe(1);
    expect(discovery.total).toBe(3);

    handleWsMessage({
      type: 'discovery',
      count: 0,
      total: 1,
      candidates: [siblingCand],
    });
    expect(discovery.count).toBe(0);
    expect(discovery.total).toBe(1);

    // Non-admin snapshot omits discovery field
    handleWsMessage({
      type: 'snapshot',
      devices: {},
      rooms: [],
      ha_connected: true,
      scenes: [],
      schedules: [],
    });
    expect(discovery.isAdmin).toBe(false);
    expect(discovery.count).toBe(0);
    expect(discovery.total).toBe(0);
  });

  it('handles device_added, device_removed, ignores unknown device_update, and never overwrites WS state with stale HTTP add', () => {
    const devices = useDevicesStore();
    const onlineLamp = makeLight('living.new_lamp', true);
    const staleOfflineLamp = makeLight('living.new_lamp', false);
    const plug: SwitchDevice = {
      alias: 'study.plug',
      name: '书房插座',
      room: 'study',
      type: 'switch',
      favorite: false,
      discovered: true,
      icon: null,
      options: {},
      actions: ['turn_on', 'turn_off', 'toggle'],
      available: true,
      last_changed: null,
      pending: false,
      on: false,
    };

    // Unknown alias device_update before device_added must be ignored without error
    handleWsMessage({ type: 'device_update', alias: 'living.new_lamp', state: onlineLamp });
    expect(devices.byAlias['living.new_lamp']).toBeUndefined();

    // WS device_added arrives first with online state
    handleWsMessage({ type: 'device_added', alias: onlineLamp.alias, state: onlineLamp });
    expect(devices.byAlias['living.new_lamp']?.available).toBe(true);

    // Stale HTTP 201 response arrives after WS: ifAbsent keeps fresher WS state
    devices.applyDeviceAdded(staleOfflineLamp.alias, staleOfflineLamp, { ifAbsent: true });
    expect(devices.byAlias['living.new_lamp']?.available).toBe(true);
    expect((devices.byAlias['living.new_lamp'] as LightDevice).on).toBe(true);

    // If HTTP arrives before WS, ifAbsent still populates the device
    devices.applyDeviceAdded(plug.alias, plug, { ifAbsent: true });
    expect(devices.byAlias['study.plug']?.name).toBe('书房插座');

    handleWsMessage({ type: 'device_removed', alias: 'living.new_lamp' });
    expect(devices.byAlias['living.new_lamp']).toBeUndefined();
    expect(devices.lastRemovedEvent?.alias).toBe('living.new_lamp');
    expect(devices.lastRemovedEvent?.local).toBe(false);
    expect(devices.byAlias['study.plug']).toBeDefined();
  });

  it('marks discovery disabled on 503 discovery_disabled', async () => {
    vi.mocked(httpApi.getDiscovery).mockRejectedValueOnce(
      new ApiHttpError(503, 'disabled', 'discovery_disabled'),
    );
    const discovery = useDiscoveryStore();
    const res = await discovery.fetchDiscovery();

    expect(res).toBeNull();
    expect(discovery.disabled).toBe(true);
    expect(discovery.count).toBe(0);
    expect(discovery.total).toBe(0);
  });
});

it('assigns one room to the device and retries only the failed entity', async () => {
  setActivePinia(createPinia());
  Element.prototype.getAnimations ??= () => [];
  const { mount, flushPromises } = await import('@vue/test-utils');
  const { createMemoryHistory, createRouter } = await import('vue-router');
  const { useRoomsStore } = await import('@/stores/rooms');
  const { default: DiscoveryView } = await import('@/views/DiscoveryView.vue');
  const router = createRouter({history:createMemoryHistory(), routes:[{path:'/',component:DiscoveryView}]});
  await router.push('/');
  const store = useDiscoveryStore();
  store.isAdmin = store.loaded = true;
  store.candidates = [makeCandidate(),makeCandidate({entity_id:'switch.second',alias:'study.second'})];
  useRoomsStore().setRooms([{id:'study',name:'书房',icon:null},{id:'living',name:'客厅',icon:null}]);
  vi.spyOn(httpApi,'getMe').mockResolvedValue({admin:true,name:'测试',person:null});
  vi.spyOn(store,'fetchDiscovery').mockResolvedValue(null);
  const add = vi.spyOn(store,'addCandidate').mockResolvedValueOnce(makeLight())
    .mockRejectedValueOnce(new Error('稍后重试')).mockResolvedValueOnce(makeLight('living.second'));
  const wrapper = mount(DiscoveryView,{global:{plugins:[router]}});
  try {
    await flushPromises();
    await wrapper.get('.add').trigger('click');
    await flushPromises();
    const select = document.querySelector<HTMLSelectElement>('.sheet select[aria-label=房间]')!;
    select.value = 'living';
    select.dispatchEvent(new Event('change'));
    const submit = document.querySelector<HTMLButtonElement>('.sheet-footer button')!;
    submit.click();
    await flushPromises();
    expect(add.mock.calls.map(([,d])=>d?.room)).toEqual(['living','living']);
    expect(document.body.textContent).toContain('稍后重试');
    expect(document.querySelectorAll('.draft-row')).toHaveLength(1);
    submit.click();
    await flushPromises();
    expect(add.mock.calls.map(([id])=>id)).toEqual(['switch.desk_plug','switch.second','switch.second']);
  } finally {
    wrapper.unmount();
    vi.restoreAllMocks();
  }
});
