import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { Slider } from '@ui-sdk/vue/slider';
import { clearToken, setToken } from '@/api/auth';
import { mdiAirPurifier, mdiAirPurifierOff } from '@mdi/js';
import type {
  ClimateDevice,
  CoverDevice,
  FanDevice,
  LightDevice,
  SensorDevice,
  SwitchDevice,
} from '@/api/types';
import TickSlider from '@/components/controls/TickSlider.vue';
import ClimateDetailPanel from '@/components/details/ClimateDetailPanel.vue';
import CoverDetailPanel from '@/components/details/CoverDetailPanel.vue';
import FanDetailPanel from '@/components/details/FanDetailPanel.vue';
import LightDetailPanel from '@/components/details/LightDetailPanel.vue';
import SensorDetailPanel from '@/components/details/SensorDetailPanel.vue';
import SwitchDetailPanel from '@/components/details/SwitchDetailPanel.vue';
import { useDevicesStore } from '@/stores/devices';
import { isAirPurifierDevice, resolveDeviceIcon } from '@/utils/deviceMeta';

describe('Detail panels capability rendering', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    useDevicesStore().reset();
    vi.restoreAllMocks();
  });

  it('LightDetailPanel hides color temp controls when color_temp not supported', () => {
    const dimOnlyLight: LightDevice = {
      alias: 'l.dim',
      name: '灯带',
      room: 'r1',
      type: 'light',
      favorite: false,
      icon: null,
      options: { fixture: 'bedside' },
      actions: ['turn_on', 'turn_off', 'set_brightness'],
      available: true,
      last_changed: null,
      pending: false,
      on: true,
      brightness: 45,
      color_temp_k: null,
      rgb: null,
      min_color_temp_k: null,
      max_color_temp_k: null,
      color_modes: ['brightness'],
    };

    const w = mount(LightDetailPanel, {
      props: { device: dimOnlyLight, offline: false },
    });
    expect(w.text()).toContain('亮度调节');
    expect(w.text()).not.toContain('色温');
    expect(w.text()).toContain('45%');
  });

  it('shows a reported 4016K colour temperature without sending a command on mount', async () => {
    const device: LightDevice = {
      alias: 'r.ct', name: '灯', room: 'r', type: 'light', favorite: false,
      icon: null, options: {}, actions: ['turn_on', 'turn_off', 'set_brightness', 'set_color_temp'],
      available: true, last_changed: null, pending: false, on: true, brightness: 70,
      color_temp_k: 4016, rgb: null, min_color_temp_k: 2500, max_color_temp_k: 9000,
      color_modes: ['color_temp'],
    };
    const send = vi.spyOn(useDevicesStore(), 'dispatchAction');
    const w = mount(LightDetailPanel, { props: { device, offline: false } });
    await flushPromises();
    expect(w.findAll('.slider-val').map(n => n.text())).toContain('4016K');
    expect(w.text()).toContain('色温 4016K');
    expect(send).not.toHaveBeenCalled();
    w.unmount();
  });

  it('discards unconfirmed RGB on disconnect or a change of lamp', async () => {
    const device: LightDevice = {
      alias: 'r.strip', name: '灯带', room: 'r', type: 'light', favorite: false,
      icon: null, options: {}, actions: ['turn_on', 'turn_off'], available: true,
      last_changed: null, pending: false, on: true, brightness: 65,
      color_temp_k: null, rgb: [21, 22, 23], min_color_temp_k: null,
      max_color_temp_k: null, color_modes: ['rgb'],
    };
    const send = vi.spyOn(useDevicesStore(), 'dispatchAction');
    const w = mount(LightDetailPanel, { props: { device, offline: false } });
    const picker = w.get('input[type=color]');
    await picker.setValue('#ff0000');
    expect(w.text()).toContain('颜色预览');
    await w.setProps({ offline: true });
    expect(w.find('.draft-actions').exists()).toBe(false);
    await w.setProps({ offline: false });
    await picker.setValue('#00ff00');
    expect(w.text()).toContain('颜色预览');
    await w.setProps({ device: { ...device, alias: 'r.other' } });
    expect(w.find('.draft-actions').exists()).toBe(false);
    expect(send).not.toHaveBeenCalled();
    w.unmount();
  });

  it('keeps energy history opt-out and hides an offline meter reading', () => {
    const device: SensorDevice = {
      alias: 'r.energy', name: '用电', room: 'r', type: 'sensor', favorite: false,
      icon: null, options: { history: false }, actions: [], available: false,
      last_changed: null, pending: false, unit: 'kWh', value: 42, device_class: 'energy',
    };
    const w = mount(SensorDetailPanel, { props: { device, offline: true } });
    expect(w.text()).toContain('暂无实时读数');
    expect(w.text()).not.toContain('42');
    expect(w.findComponent({ name: 'AsyncComponentWrapper' }).exists()).toBe(false);
    w.unmount();
  });

  it('fine tuning respects the lamp limits and never sends while disabled', async () => {
    const w = mount(TickSlider, { props: {
      label: '色温', min: 2200, max: 6535, modelValue: 6500, displayValue: '6500K', fineStep: 100,
    } });
    const plus = w.get('[aria-label="提高色温"]');
    const minus = w.get('[aria-label="降低色温"]');
    await plus.trigger('click');
    await w.setProps({ modelValue: 6535 });
    expect(plus.attributes('disabled')).toBeDefined();
    await w.setProps({ modelValue: 2250 });
    await minus.trigger('click');
    await w.setProps({ disabled: true });
    await plus.trigger('click');
    expect(w.emitted('send')).toEqual([[6535], [2200]]);
    w.unmount();
  });

  it('CoverDetailPanel hides position slider when position is null or set_position unsupported', () => {
    const basicCover: CoverDevice = {
      alias: 'c.basic',
      name: '卷帘',
      room: 'r1',
      type: 'cover',
      favorite: false,
      icon: null,
      options: {},
      actions: ['open', 'close', 'stop'],
      available: true,
      last_changed: null,
      pending: false,
      position: null,
      moving: false,
      state: 'open',
    };

    const w = mount(CoverDetailPanel, {
      props: { device: basicCover, offline: false },
    });
    expect(w.text()).not.toContain('开合度调节');
    expect(w.findAll('.cover-btn').map((b) => b.text())).toEqual(['打开', '停止', '关闭']);
  });

  it('ClimateDetailPanel uses heat_cool dual-thumb slider and custom options.temp_range', () => {
    const hcClimate: ClimateDevice = {
      alias: 'ac.hc',
      name: '新风空调',
      room: 'r1',
      type: 'climate',
      favorite: true,
      icon: null,
      options: { temp_range: [18, 28] },
      actions: ['set_mode', 'set_target_temp_range', 'set_fan_mode'],
      available: true,
      last_changed: null,
      pending: false,
      mode: 'heat_cool',
      current_temp: 22.5,
      target_temp: null,
      target_temp_low: 20,
      target_temp_high: 24,
      fan_mode: 'auto',
      hvac_action: 'idle',
      modes: ['off', 'heat_cool', 'cool'],
      fan_modes: ['auto', 'low'],
      min_temp: 16,
      max_temp: 30,
    };

    const w = mount(ClimateDetailPanel, {
      props: { device: hcClimate, offline: false },
    });
    expect(w.text()).toContain('20–24°');
    expect(w.text()).toContain('舒适温度区间');
    expect(w.findAll('[data-slot="slider-thumb"]')).toHaveLength(2);
    expect(w.text()).toContain('冷暖');
  });

  it('FanDetailPanel only mounts controls listed in actions', () => {
    const fan: FanDevice = {
      alias: 'f.main',
      name: '电扇',
      room: 'r1',
      type: 'fan',
      favorite: false,
      icon: null,
      options: {},
      actions: ['toggle', 'set_percentage', 'oscillate'],
      available: true,
      last_changed: null,
      pending: false,
      on: true,
      percentage: 66,
      percentage_step: 33,
      preset_mode: null,
      preset_modes: [],
      oscillating: false,
      direction: null,
    };

    const w = mount(FanDetailPanel, {
      props: { device: fan, offline: false },
    });
    expect(w.text()).toContain('风速档位');
    expect(w.text()).toContain('左右摇头');
    expect(w.text()).not.toContain('送风方向');
  });

  it('SensorDetailPanel shows explicit failure UI with retry when history API fails', async () => {
    setToken('test-token');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('502')));
    const sensor: SensorDevice = {
      alias: 's.temp',
      name: '室外温度',
      room: 'r1',
      type: 'sensor',
      favorite: false,
      icon: null,
      options: { precision: 1, history: true },
      actions: [],
      available: true,
      last_changed: '2026-12-02T04:00:00Z',
      pending: false,
      value: 15.6,
      unit: '°C',
      device_class: 'temperature',
    };

    const w = mount(SensorDetailPanel, {
      props: { device: sensor },
    });
    await flushPromises();
    await vi.waitFor(
      () => {
        expect(w.text()).toContain('加载历史趋势失败');
        expect(w.text()).toContain('重新加载');
      },
      { timeout: 2000 },
    );
    expect(w.text()).toContain('15.6°C');
    clearToken();
  });

  it('SensorDetailPanel shows 暂无历史数据 when history API returns empty 200 JSON', async () => {
    setToken('test-token');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('[]', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const sensor: SensorDevice = {
      alias: 's.temp_empty',
      name: '客厅温度',
      room: 'r1',
      type: 'sensor',
      favorite: false,
      icon: null,
      options: { precision: 1, history: true },
      actions: [],
      available: true,
      last_changed: '2026-12-02T04:00:00Z',
      pending: false,
      value: 22.4,
      unit: '°C',
      device_class: 'temperature',
    };

    const w = mount(SensorDetailPanel, {
      props: { device: sensor },
    });
    await flushPromises();
    await vi.waitFor(
      () => {
        expect(w.text()).toContain('暂无历史数据');
      },
      { timeout: 2000 },
    );
    expect(w.text()).toContain('22.4°C');
    clearToken();
  });

  it('TickSlider always emits dragEnd on return-to-start pointerup, window blur, and unmount', async () => {
    const onDragStart = vi.fn();
    const onDragEnd = vi.fn();
    const onSend = vi.fn();

    const Host = defineComponent({
      components: { TickSlider },
      setup() {
        return { onDragStart, onDragEnd, onSend };
      },
      template:
        '<TickSlider :model-value="50" label="亮度" display-value="50%" :min="0" :max="100" @drag-start="onDragStart" @drag-end="onDragEnd" @send="onSend" />',
    });

    const w = mount(Host);
    const slider = w.findComponent(Slider);

    // (a) Return-to-start drag ended by pointerup without value-commit
    slider.vm.$emit('valueChange', 70);
    slider.vm.$emit('valueChange', 50);
    window.dispatchEvent(new Event('pointerup'));
    await flushPromises();
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(onDragEnd).toHaveBeenCalledTimes(1);

    // (b) Window blur aborts active drag cleanly without committing
    onSend.mockClear();
    slider.vm.$emit('valueChange', 65);
    window.dispatchEvent(new Event('blur'));
    await flushPromises();
    expect(onDragStart).toHaveBeenCalledTimes(2);
    expect(onDragEnd).toHaveBeenCalledTimes(2);
    expect(onSend).not.toHaveBeenCalled();

    // (c) Unmounting mid-drag finishes drag cleanly
    slider.vm.$emit('valueChange', 80);
    expect(onDragStart).toHaveBeenCalledTimes(3);
    w.unmount();
    expect(onDragEnd).toHaveBeenCalledTimes(3);
  });

  it('detects air purifier switches & fans, resolves icons, and mounts AirPurifierStage', () => {
    const purifierSwitch: SwitchDevice = {
      alias: 'living_room.purifier_sw',
      name: 'Xiaomi Smart Air Purifier 4 Compact Air Purifier Switch Status',
      room: 'living_room',
      type: 'switch',
      favorite: false,
      icon: null,
      options: {},
      actions: ['toggle'],
      available: true,
      last_changed: null,
      pending: false,
      on: false,
    };

    const normalSwitch: SwitchDevice = {
      ...purifierSwitch,
      alias: 'living_room.plug',
      name: '客厅插座',
    };

    const purifierFan: FanDevice = {
      alias: 'bedroom.purifier_fan',
      name: '空气净化器',
      room: 'bedroom',
      type: 'fan',
      favorite: false,
      icon: null,
      options: {},
      actions: ['toggle', 'set_percentage', 'set_preset_mode'],
      available: true,
      last_changed: null,
      pending: false,
      on: true,
      percentage: 60,
      percentage_step: 10,
      preset_mode: 'Auto',
      preset_modes: ['Auto', 'Silent'],
      oscillating: null,
      direction: null,
    };

    expect(isAirPurifierDevice(purifierSwitch)).toBe(true);
    expect(isAirPurifierDevice(purifierFan)).toBe(true);
    expect(isAirPurifierDevice(normalSwitch)).toBe(false);
    expect(isAirPurifierDevice({ ...normalSwitch, options: { fixture: 'air_purifier' } })).toBe(
      true,
    );

    expect(resolveDeviceIcon(purifierSwitch)).toBe(mdiAirPurifierOff);
    expect(resolveDeviceIcon({ ...purifierSwitch, on: true })).toBe(mdiAirPurifier);
    expect(resolveDeviceIcon(purifierFan)).toBe(mdiAirPurifier);

    const swPurifierPanel = mount(SwitchDetailPanel, {
      props: { device: purifierSwitch, offline: true },
    });
    expect(swPurifierPanel.find('.hw-stage-purifier').exists()).toBe(true);
    expect(swPurifierPanel.text()).toContain('空气净化器 · 离线');
    expect(swPurifierPanel.text()).toContain('开启净化器');

    const swNormalPanel = mount(SwitchDetailPanel, {
      props: { device: normalSwitch, offline: false },
    });
    expect(swNormalPanel.find('.hw-stage-purifier').exists()).toBe(false);
    expect(swNormalPanel.find('.switch-stage').exists()).toBe(true);

    const fanPurifierPanel = mount(FanDetailPanel, {
      props: { device: purifierFan, offline: false },
    });
    expect(fanPurifierPanel.find('.hw-stage-purifier').exists()).toBe(true);
    expect(fanPurifierPanel.find('.hw-stage-fan').exists()).toBe(false);
    expect(fanPurifierPanel.text()).toContain('空气净化器 · 净化中 · 60%');
  });

  it('FanDetailPanel maps 3-speed percentage_step (100/3) to integer step index and reaches 100%', () => {
    const devicesStore = useDevicesStore();
    const fan3: FanDevice = {
      alias: 'living_room.standing_fan',
      name: 'Mi Smart Standing Fan 2 Lite Fan',
      room: 'living_room',
      type: 'fan',
      favorite: true,
      icon: null,
      options: {},
      actions: ['toggle', 'set_percentage'],
      available: true,
      last_changed: null,
      pending: false,
      on: true,
      percentage: 100,
      percentage_step: 100 / 3,
      preset_mode: null,
      preset_modes: [],
      oscillating: null,
      direction: null,
    };
    devicesStore.applySnapshot({ [fan3.alias]: fan3 });
    const sender = vi.fn(() => 'req-fan3');
    devicesStore.setActionSender(sender);

    const w = mount(FanDetailPanel, {
      props: { device: fan3, offline: false },
    });
    const tickSlider = w.findComponent(TickSlider);
    expect(tickSlider.props('min')).toBe(0);
    expect(tickSlider.props('max')).toBe(3);
    expect(tickSlider.props('step')).toBe(1);
    expect(tickSlider.props('modelValue')).toBe(3);
    expect(w.text()).toContain('100%');

    tickSlider.vm.$emit('send', 2);
    expect(sender).toHaveBeenCalledWith(fan3.alias, 'set_percentage', { percentage: 66 });
    tickSlider.vm.$emit('send', 3);
    expect(sender).toHaveBeenLastCalledWith(fan3.alias, 'set_percentage', { percentage: 100 });
  });
});
