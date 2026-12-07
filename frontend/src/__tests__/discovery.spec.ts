import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiHttpError } from '@/api/http';
import { handleWsMessage } from '@/api/session';
import type { DiscoveryCandidate, LightDevice, SwitchDevice } from '@/api/types';
import { useDevicesStore } from '@/stores/devices';
import { useDiscoveryStore } from '@/stores/discovery';
import {
  defaultSelectedEntityIds,
  formatRemoveConflictMessage,
  groupCandidatesByDevice,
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
    ...overrides,
  };
}

function makeLight(alias = 'living.new_lamp'): LightDevice {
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
    available: true,
    last_changed: null,
    pending: false,
    on: true,
    brightness: 80,
    color_temp_k: 4000,
    rgb: null,
    min_color_temp_k: 2700,
    max_color_temp_k: 6500,
    color_modes: ['color_temp'],
  };
}

describe('discovery utils', () => {
  it('groups candidates by device_id and keeps null device_id standalone', () => {
    const c1 = makeCandidate({
      entity_id: 'switch.desk_plug',
      type: 'switch',
      device_id: 'dev-plug-1',
      device_name: '米家智能插座 3',
      manufacturer: 'Xiaomi',
      model: 'ZNCZ05CM',
      area: '书房',
    });
    const c2 = makeCandidate({
      entity_id: 'sensor.desk_plug_power',
      type: 'sensor',
      alias: 'study.desk_plug_power',
      name: '书桌插座功率',
      device_id: 'dev-plug-1',
      device_name: '米家智能插座 3',
      manufacturer: 'Xiaomi',
      model: 'ZNCZ05CM',
      area: '书房',
      state: '18.5',
    });
    const c3 = makeCandidate({
      entity_id: 'light.standalone',
      type: 'light',
      alias: 'living.standalone',
      name: '独立灯带',
      device_id: null,
      device_name: null,
      manufacturer: null,
      model: null,
      area: '客厅',
    });

    const groups = groupCandidatesByDevice([c1, c2, c3]);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.title).toBe('米家智能插座 3');
    expect(groups[0]?.subtitle).toBe('Xiaomi ZNCZ05CM · 书房');
    expect(groups[0]?.candidates.map((c) => c.entity_id)).toEqual([
      'switch.desk_plug',
      'sensor.desk_plug_power',
    ]);
    expect(groups[1]?.title).toBe('独立灯带');
    expect(groups[1]?.subtitle).toBe('客厅');
    expect(groups[1]?.candidates).toHaveLength(1);
  });

  it('defaults primary controllable entities checked and sensors unchecked', () => {
    expect(isPrimaryCandidateType('light')).toBe(true);
    expect(isPrimaryCandidateType('switch')).toBe(true);
    expect(isPrimaryCandidateType('climate')).toBe(true);
    expect(isPrimaryCandidateType('cover')).toBe(true);
    expect(isPrimaryCandidateType('fan')).toBe(true);
    expect(isPrimaryCandidateType('media_player')).toBe(true);
    expect(isPrimaryCandidateType('sensor')).toBe(false);
    expect(isPrimaryCandidateType('binary_sensor')).toBe(false);

    const list = [
      makeCandidate({ entity_id: 'switch.a', type: 'switch' }),
      makeCandidate({ entity_id: 'sensor.a_power', type: 'sensor' }),
      makeCandidate({ entity_id: 'binary_sensor.a_motion', type: 'binary_sensor' }),
      makeCandidate({ entity_id: 'light.b', type: 'light' }),
    ];
    expect(defaultSelectedEntityIds(list)).toEqual(['switch.a', 'light.b']);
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

  it('updates discovery store from admin snapshot and discovery WS event, and hides for non-admin', () => {
    const discovery = useDiscoveryStore();
    const cand = makeCandidate();

    handleWsMessage({
      type: 'snapshot',
      devices: {},
      rooms: [],
      ha_connected: true,
      scenes: [],
      schedules: [],
      discovery: { count: 1, candidates: [cand] },
    });

    expect(discovery.isAdmin).toBe(true);
    expect(discovery.count).toBe(1);
    expect(discovery.candidates).toHaveLength(1);

    handleWsMessage({
      type: 'discovery',
      count: 0,
      candidates: [],
    });

    expect(discovery.count).toBe(0);
    expect(discovery.candidates).toHaveLength(0);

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
  });

  it('handles device_added and device_removed WS events on devices store', () => {
    const devices = useDevicesStore();
    const lamp = makeLight('living.new_lamp');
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

    handleWsMessage({ type: 'device_added', alias: lamp.alias, state: lamp });
    handleWsMessage({ type: 'device_added', alias: plug.alias, state: plug });

    expect(devices.byAlias['living.new_lamp']?.name).toBe('落地灯');
    expect(devices.byAlias['living.new_lamp']?.discovered).toBe(true);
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
  });
});
