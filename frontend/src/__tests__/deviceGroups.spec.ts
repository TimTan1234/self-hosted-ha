import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { mdiBalcony } from '@mdi/js';
import { clearToken, setToken } from '@/api/auth';
import type { BinarySensorDevice, Device, FanDevice, SensorDevice } from '@/api/types';
import AttachedEntitiesCard from '@/components/controls/AttachedEntitiesCard.vue';
import { useDevicesStore } from '@/stores/devices';
import { resolveMdiName } from '@/utils/deviceMeta';
import {
  filterVisibleGridDevices,
  formatAttachedEntityValue,
  formatChildSummaryBadges,
  stripDeviceNamePrefix,
} from '@/utils/deviceGroups';

const mockPush = vi.fn();

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: mockPush }),
}));

function makePurifier(): FanDevice {
  return {
    alias: 'living.purifier',
    name: '空气净化器',
    room: 'living',
    type: 'fan',
    display_as: 'purifier',
    favorite: true,
    parent: null,
    icon: null,
    options: {},
    actions: ['toggle', 'set_percentage'],
    available: true,
    last_changed: null,
    pending: false,
    on: true,
    percentage: 60,
    percentage_step: 20,
    preset_mode: null,
    preset_modes: [],
    oscillating: null,
    direction: null,
  };
}

function makeSensor(
  alias: string,
  name: string,
  deviceClass: string,
  value: number | null,
  unit: string,
  parent: string | null,
): SensorDevice {
  return {
    alias,
    name,
    room: 'living',
    type: 'sensor',
    favorite: true,
    parent,
    icon: null,
    options: { precision: 0 },
    actions: [],
    available: true,
    last_changed: null,
    pending: false,
    value,
    unit,
    device_class: deviceClass,
  };
}

describe('§13.17 device grouping & attached entities', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    setToken('test-token');
    mockPush.mockReset();
  });

  afterEach(() => {
    useDevicesStore().reset();
    clearToken();
    vi.restoreAllMocks();
  });

  it('filters grouped children only when their parent exists in store', () => {
    const purifier = makePurifier();
    const pm25 = makeSensor('living.pm25', '空气净化器 PM2.5', 'pm25', 25, 'µg/m³', 'living.purifier');
    const orphan = makeSensor('living.orphan', '孤立传感器', 'temperature', 23, '°C', 'missing.parent');
    const byAlias: Record<string, Device> = {
      [purifier.alias]: purifier,
      [pm25.alias]: pm25,
      [orphan.alias]: orphan,
    };

    const visible = filterVisibleGridDevices([purifier, pm25, orphan], byAlias);
    expect(visible.map((d) => d.alias)).toEqual(['living.purifier', 'living.orphan']);
  });

  it('formats up to 2 prioritized child badges (pm25 > temperature > humidity > occupancy)', () => {
    const purifier = makePurifier();
    const hum = makeSensor('living.hum', '湿度', 'humidity', 77, '%', 'living.purifier');
    const temp = makeSensor('living.temp', '温度', 'temperature', 25, '°C', 'living.purifier');
    const pm25 = makeSensor('living.pm25', 'PM2.5', 'pm25', 25.4, 'µg/m³', 'living.purifier');
    const occ: BinarySensorDevice = {
      alias: 'living.occ',
      name: '人体存在',
      room: 'living',
      type: 'binary_sensor',
      favorite: false,
      parent: 'living.purifier',
      icon: null,
      options: {},
      actions: [],
      available: true,
      last_changed: null,
      pending: false,
      active: true,
      device_class: 'occupancy',
    };
    const byAlias: Record<string, Device> = {
      [purifier.alias]: purifier,
      [hum.alias]: hum,
      [temp.alias]: temp,
      [pm25.alias]: pm25,
      [occ.alias]: occ,
    };

    expect(formatChildSummaryBadges('living.purifier', byAlias)).toEqual(['PM2.5 25', '25°C']);
  });

  it('strips repeated parent name prefixes and formats read-only entity values', () => {
    expect(stripDeviceNamePrefix('领普人体存在传感器 * Factory Settings', '领普人体存在传感器')).toBe(
      'Factory Settings',
    );
    expect(stripDeviceNamePrefix('领普人体存在传感器', '领普人体存在传感器')).toBe(
      '领普人体存在传感器',
    );
    expect(formatAttachedEntityValue({ domain: 'switch', state: 'on', unit: null })).toBe('开');
    expect(formatAttachedEntityValue({ domain: 'binary_sensor', state: 'off', unit: null })).toBe('关');
    expect(formatAttachedEntityValue({ domain: 'sensor', state: 'unavailable', unit: 'lx' })).toBe('—');
    expect(formatAttachedEntityValue({ domain: 'sensor', state: '45', unit: 'lx' })).toBe('45 lx');
    expect(formatAttachedEntityValue({ domain: 'sensor', state: '77', unit: '%' })).toBe('77%');
  });

  it('AttachedEntitiesCard deduplicates hub children, collapses diagnostic and unavailable rows, and hides when empty', async () => {
    const purifier = makePurifier();
    const pm25 = makeSensor('living.pm25', '空气净化器 PM2.5', 'pm25', 25, 'µg/m³', 'living.purifier');
    const devicesStore = useDevicesStore();
    devicesStore.applySnapshot({
      [purifier.alias]: purifier,
      [pm25.alias]: pm25,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            alias: 'living.purifier',
            device_id: 'dev-1',
            entities: [
              {
                entity_id: 'sensor.purifier_pm25',
                domain: 'sensor',
                name: '空气净化器 PM2.5',
                state: '25',
                unit: 'µg/m³',
                device_class: 'pm25',
                entity_category: null,
                last_changed: null,
                alias: 'living.pm25', // duplicate of hub child
              },
              {
                entity_id: 'switch.purifier_child_lock',
                domain: 'switch',
                name: '空气净化器 童锁',
                state: 'on',
                unit: null,
                device_class: null,
                entity_category: 'config',
                last_changed: null,
                alias: null,
              },
              {
                entity_id: 'sensor.purifier_filter',
                domain: 'sensor',
                name: '空气净化器 滤芯剩余',
                state: '82',
                unit: '%',
                device_class: null,
                entity_category: null,
                last_changed: null,
                alias: null,
              },
              {
                entity_id: 'sensor.purifier_broken',
                domain: 'sensor',
                name: '空气净化器 故障码',
                state: 'unavailable',
                unit: null,
                device_class: null,
                entity_category: 'diagnostic',
                last_changed: null,
                alias: null,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    const wrapper = mount(AttachedEntitiesCard, { props: { device: purifier } });
    await flushPromises();

    // 1 hub child + 3 deduped HA entities = 4
    const toggle = wrapper.get('[aria-expanded="false"]');
    expect(toggle.text()).toBe('诊断');
    expect(toggle.find('.list-end svg').exists()).toBe(true);
    expect(wrapper.findAll('.list-name')).toHaveLength(2);
    expect(wrapper.text()).not.toContain('童锁');
    expect(wrapper.text()).not.toContain('故障码');
    await toggle.trigger('click');
    expect(wrapper.findAll('.list-name')).toHaveLength(4);
    expect(wrapper.text()).toContain('PM2.5');
    expect(wrapper.text()).toContain('滤芯剩余');
    expect(wrapper.text()).toContain('82%');
    expect(wrapper.text()).toContain('童锁开');
    expect(wrapper.text()).toContain('故障码—');
    // Strictly read-only: no checkbox or toggle input
    expect(wrapper.findAll('input')).toHaveLength(0);

    // Clicking hub child navigates to its detail page
    await wrapper.find('button.list-row').trigger('click');
    expect(mockPush).toHaveBeenCalledWith({
      name: 'device',
      params: { alias: 'living.pm25' },
      query: {},
    });

    wrapper.unmount();
  });

  it('AttachedEntitiesCard renders inline fallback on 502 and hides when entities empty', async () => {
    const purifier = makePurifier();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Bad Gateway', { status: 502 })));

    const w502 = mount(AttachedEntitiesCard, { props: { device: purifier } });
    await flushPromises();
    expect(w502.text()).toContain('附属数据读取失败');
    w502.unmount();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ alias: 'living.purifier', device_id: null, entities: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const wEmpty = mount(AttachedEntitiesCard, { props: { device: purifier } });
    await flushPromises();
    expect(wEmpty.find('.attached-card').exists()).toBe(false);
    wEmpty.unmount();
  });

  it('resolves mdi:balcony icon to mdiBalcony', () => {
    expect(resolveMdiName('mdi:balcony')).toBe(mdiBalcony);
  });
});
