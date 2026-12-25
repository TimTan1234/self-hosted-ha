import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { Slider } from '@ui-sdk/vue/slider';
import { clearToken, setToken } from '@/api/auth';
import { mdiAirPurifier, mdiAirPurifierOff, mdiFan } from '@mdi/js';
import type {
  ClimateDevice,
  CoverDevice,
  FanDevice,
  LightDevice,
  SensorDevice,
  SwitchDevice,
} from '@/api/types';
import ValueSlider from '@/components/controls/ValueSlider.vue';
import ClimateDetailPanel from '@/components/details/ClimateDetailPanel.vue';
import CoverDetailPanel from '@/components/details/CoverDetailPanel.vue';
import FanDetailPanel from '@/components/details/FanDetailPanel.vue';
import LightDetailPanel from '@/components/details/LightDetailPanel.vue';
import SensorDetailPanel from '@/components/details/SensorDetailPanel.vue';
import SwitchDetailPanel from '@/components/details/SwitchDetailPanel.vue';
import { useDevicesStore } from '@/stores/devices';
import { formatPresetMode, isAirPurifierDevice, resolveDeviceIcon } from '@/utils/deviceMeta';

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
    expect(w.get('input[aria-label="亮度调节"]').attributes('aria-valuetext')).toBe('45%');
    expect(w.find('[aria-label="色温"]').exists()).toBe(false);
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
    const temperature = w.get('input[aria-label="色温"]');
    expect(temperature.attributes('aria-valuetext')).toBe('4016K');
    expect((temperature.element as HTMLInputElement).value).toBe('4016');
    expect(send).not.toHaveBeenCalled();
    w.unmount();
  });

  it('previews dimming and temperature, then drops lamp colors when offline', async () => {
    const device: LightDevice = {
      alias: 'r.ceiling_light', name: '吸顶灯', room: 'r', type: 'light', favorite: true,
      icon: null, options: {}, actions: ['turn_on', 'turn_off', 'set_brightness', 'set_color_temp'],
      available: true, last_changed: null, pending: false, on: true, brightness: 72,
      color_temp_k: 3500, rgb: null, min_color_temp_k: 2500, max_color_temp_k: 6500,
      color_modes: ['color_temp', 'rgb'],
    };
    const send = vi.spyOn(useDevicesStore(), 'dispatchAction').mockResolvedValue({ accepted: true, requestId: 'test' });
    const w = mount(LightDetailPanel, { props: { device, offline: false } });
    const [brightness, temperature] = w.findAllComponents(Slider);
    brightness!.vm.$emit('valueChange', 38);
    await flushPromises();
    expect(w.get('.detail-value').text()).toBe('38%');
    brightness!.vm.$emit('valueCommit', 38);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith(device.alias, 'set_brightness', { brightness: 38 });
    temperature!.vm.$emit('valueChange', 4000);
    await flushPromises();
    expect(w.get('.detail-value').text()).toBe('4000K');
    temperature!.vm.$emit('valueCommit', 4000);
    await flushPromises();
    expect(w.get('.detail-value').text()).toBe('72%');
    expect(send).toHaveBeenCalledTimes(2);
    await w.get('input[type=color]').setValue('#ff0000');
    expect(w.text()).toContain('应用');
    expect(w.attributes('style')).toContain('rgb(255, 0, 0)');
    await w.setProps({ offline: true });
    expect(w.text()).not.toContain('应用');
    expect(w.attributes('style') ?? '').not.toContain('--c:');
    expect(w.findAll(':is(button,input):enabled')).toHaveLength(0);
    expect(send).toHaveBeenCalledTimes(2);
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
    const w = mount(LightDetailPanel, { attachTo: document.body, props: { device, offline: false } });
    const picker = w.get('input[type=color]');
    await picker.setValue('#112233');
    await w.get('.detail-pills button').trigger('click');
    expect(document.activeElement).toBe(picker.element);
    await picker.setValue('#ff0000');
    expect(w.text()).toContain('颜色预览');
    await w.setProps({ offline: true });
    expect(w.find('.detail-pills').exists()).toBe(false);
    await w.setProps({ offline: false });
    await picker.setValue('#00ff00');
    expect(w.text()).toContain('颜色预览');
    await w.setProps({ device: { ...device, alias: 'r.other' } });
    expect(w.find('.detail-pills').exists()).toBe(false);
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
    expect(w.text()).toContain('离线');
    expect(w.text()).not.toContain('42');
    expect(w.findComponent({ name: 'AsyncComponentWrapper' }).exists()).toBe(false);
    w.unmount();
  });

  it('fine tuning respects the lamp limits and never sends while disabled', async () => {
    const w = mount(ValueSlider, { props: {
      label: '色温', min: 2200, max: 6535, modelValue: 6500, unit: 'K', step: 5,
    } });
    const input = w.get('input[type=range]');
    await input.trigger('keydown', { key: 'End' });
    await input.trigger('keyup', { key: 'End' });
    await w.setProps({ modelValue: 6535 });
    expect(input.attributes('max')).toBe('6535');
    await input.trigger('keydown', { key: 'ArrowUp' });
    expect((input.element as HTMLInputElement).value).toBe('6535');
    await w.setProps({ modelValue: 2250 });
    await input.trigger('keydown', { key: 'Home' });
    await input.trigger('keyup', { key: 'Home' });
    await vi.waitFor(() => expect(w.emitted('send')).toHaveLength(2));
    await w.setProps({ disabled: true });
    await input.trigger('keydown', { key: 'ArrowUp' });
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
    expect(w.find('[role=slider]').exists()).toBe(false);
    expect(w.findAll('.detail-pills button').map((b) => b.text())).toEqual(['打开', '停止', '关闭']);
  });

  it('converts curtain edge displacement and commits once per drag or key sequence', async () => {
    const device: CoverDevice = {
      alias: 'c.main', name: '卷帘', room: 'r1', type: 'cover', favorite: false, icon: null,
      options: {}, actions: ['set_position'], available: true, last_changed: null,
      pending: false, position: 50, moving: false, state: 'open',
    };
    const send = vi.spyOn(useDevicesStore(), 'dispatchAction').mockResolvedValue({ accepted: true, requestId: 'test' });
    const w = mount(CoverDetailPanel, { props: { device, offline: false } });
    const slider = w.get('[role=slider]');
    slider.element.setPointerCapture = vi.fn();
    vi.spyOn(slider.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 352));
    await slider.trigger('pointerdown', { pointerId: 1, button: 0, clientX: 87 });
    await slider.trigger('pointermove', { pointerId: 1, clientX: 24 });
    expect(w.get('.detail-value').text()).toBe('100%');
    expect(send).not.toHaveBeenCalled();
    await slider.trigger('pointerup', { pointerId: 1, clientX: 24 });
    await slider.trigger('lostpointercapture');
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(device.alias, 'set_position', { position: 100 });
    await slider.trigger('keydown', { key: 'ArrowLeft' });
    await slider.trigger('keydown', { key: 'ArrowLeft' });
    expect(send).toHaveBeenCalledTimes(1);
    await slider.trigger('keyup', { key: 'ArrowLeft' });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(device.alias, 'set_position', { position: 40 });
  });

  it('translates known preset modes case insensitively and preserves unknown names', () => {
    expect(['AUTO', 'Silent', 'quiet', 'natural', 'Nature', 'Turbo', 'Eco', 'MyMode'].map(formatPresetMode))
      .toEqual(['自动', '静音', '静音', '自然风', '自然风', '强力', '节能', 'MyMode']);
  });

  it('ClimateDetailPanel uses heat_cool dual-thumb slider and custom options.temp_range', async () => {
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
    expect(w.text()).toContain('20 – 24°');
    expect(w.getComponent(ValueSlider).props('label')).toBe('舒适温度区间');
    expect(w.findAll('[data-slot="slider-thumb"]')).toHaveLength(2);
    expect(w.text()).toContain('冷暖');
    await w.setProps({ device: { ...hcClimate, mode: 'cool' } });
    expect(w.find('.cool').exists()).toBe(true);
    await w.setProps({ offline: true });
    expect(w.find('.cool, .warm').exists()).toBe(false);
    expect(w.find('button:enabled').exists()).toBe(false);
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
    expect(w.getComponent(ValueSlider).props('label')).toBe('风速档位');
    expect(w.get('[aria-label=摇头]').attributes('aria-pressed')).toBe('false');
    expect(w.find('[aria-label=反转]').exists()).toBe(false);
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
        expect(w.text()).toContain('历史数据加载失败');
        expect(w.text()).toContain('重试');
      },
      { timeout: 2000 },
    );
    expect(w.text()).toContain('15.6°');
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
    expect(w.text()).toContain('22.4°');
    clearToken();
  });

  it('ValueSlider always emits dragEnd on return-to-start pointerup, window blur, and unmount', async () => {
    const onDragStart = vi.fn();
    const onDragEnd = vi.fn();
    const onSend = vi.fn();

    const Host = defineComponent({
      components: { ValueSlider },
      setup() {
        return { onDragStart, onDragEnd, onSend };
      },
      template:
        '<ValueSlider :model-value="50" label="亮度" unit="%" :min="0" :max="100" @drag-start="onDragStart" @drag-end="onDragEnd" @send="onSend" />',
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

  it('detects air purifier switches & fans, resolves icons, and renders purifier icons', () => {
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
    expect(swPurifierPanel.get('path').attributes('d')).toBe(mdiAirPurifier);
    expect(swPurifierPanel.text()).toContain('离线');
    expect(swPurifierPanel.get('[role=switch]').attributes('aria-checked')).toBe('false');

    const swNormalPanel = mount(SwitchDetailPanel, {
      props: { device: normalSwitch, offline: false },
    });
    expect(swNormalPanel.get('path').attributes('d')).not.toBe(mdiAirPurifier);
    expect(swNormalPanel.find('.big-switch').exists()).toBe(true);

    const fanPurifierPanel = mount(FanDetailPanel, {
      props: { device: purifierFan, offline: false },
    });
    expect(fanPurifierPanel.get('path').attributes('d')).toBe(mdiAirPurifier);
    expect(fanPurifierPanel.get('path').attributes('d')).not.toBe(mdiFan);
    expect(fanPurifierPanel.text()).toContain('60%');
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
    const valueSlider = w.findComponent(ValueSlider);
    expect(valueSlider.props('min')).toBe(0);
    expect(valueSlider.props('max')).toBe(3);
    expect(valueSlider.props('step')).toBe(1);
    expect(valueSlider.props('modelValue')).toBe(3);
    expect(w.text()).toContain('100%');

    valueSlider.vm.$emit('send', 2);
    expect(sender).toHaveBeenCalledWith(fan3.alias, 'set_percentage', { percentage: 66 });
    valueSlider.vm.$emit('send', 3);
    expect(sender).toHaveBeenLastCalledWith(fan3.alias, 'set_percentage', { percentage: 100 });
  });
});
