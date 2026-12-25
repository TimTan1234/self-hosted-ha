import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { clearToken, setToken } from '@/api/auth';
import type {
  BinarySensorDevice,
  LightDevice,
  Scene,
  SensorDevice,
} from '@/api/types';
import DeviceActionPicker from '@/components/controls/DeviceActionPicker.vue';
import SceneChip from '@/components/tiles/SceneChip.vue';
import SceneDetailDialog from '@/components/tiles/SceneDetailDialog.vue';
import { automaticScheduleName } from '@/utils/actionSchema';
import SceneEditorSheet from '@/components/controls/SceneEditorSheet.vue';
import { useConnectionStore } from '@/stores/connection';
import * as http from '@/api/http';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { formatSceneAutoSummary } from '@/utils/sceneAuto';
import ScenesView from '@/views/ScenesView.vue';

function makePresenceSensor(overrides: Partial<BinarySensorDevice> = {}): BinarySensorDevice {
  return {
    alias: 'game_room.presence',
    name: '游戏室存在传感器',
    room: 'game_room',
    type: 'binary_sensor',
    favorite: false,
    icon: null,
    options: {},
    actions: [],
    available: true,
    last_changed: null,
    pending: false,
    active: true,
    device_class: 'presence',
    ...overrides,
  };
}

function makeTempSensor(overrides: Partial<SensorDevice> = {}): SensorDevice {
  return {
    alias: 'outdoor.temp',
    name: '室外温度',
    room: 'outdoor',
    type: 'sensor',
    favorite: false,
    icon: null,
    options: { precision: 1 },
    actions: [],
    available: true,
    last_changed: null,
    pending: false,
    value: 28.5,
    unit: '°C',
    device_class: 'temperature',
    ...overrides,
  };
}

function makeLight(overrides: Partial<LightDevice> = {}): LightDevice {
  return {
    alias: 'game_room.light',
    name: '游戏室主灯',
    room: 'game_room',
    type: 'light',
    favorite: true,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle', 'set_brightness'],
    available: true,
    last_changed: null,
    pending: false,
    on: true,
    brightness: 80,
    color_temp_k: 4000,
    rgb: null,
    min_color_temp_k: 2000,
    max_color_temp_k: 6500,
    color_modes: ['color_temp'],
    ...overrides,
  };
}

describe('§13.11 scene auto-trigger editor and scene list badges', () => {
  beforeEach(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
    setActivePinia(createPinia());
    clearToken();
    setToken('dev-token');
    const roomsStore = useRoomsStore();
    roomsStore.setRooms([
      { id: 'game_room', name: '游戏室', icon: null },
      { id: 'outdoor', name: '室外', icon: null },
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearToken();
    document.body.innerHTML = '';
  });

  it('keeps the complete action after a shortened, whitespace-normalized device name', () => {
    const light = makeLight({ name: 'Mijia Air Conditioner Pro Eco 1 HP  Air Conditioner' });
    const target = { device: light.alias, action: 'turn_off', params: {} };
    const name = () => automaticScheduleName(target, { [light.alias]: light }, {});
    expect(name()).toBe('Mijia Air Condition… 关闭');
    light.name = '书房  台灯';
    expect(name()).toBe('书房 台灯 关闭');
    light.name = '灯'.repeat(18) + '💡灯灯';
    expect(name()).toBe('灯'.repeat(18) + '💡… 关闭');
    light.name = '💡'.repeat(22);
    expect(name()).toBe('💡'.repeat(18) + '… 关闭');
    expect(name().length).toBe(40);
  });

  it.each([true, false])('suppresses the touch click only on a held scene (%s)', held => {
    vi.useFakeTimers();
    const scene = { id: 'a', name: '回家', icon: null, actions: [] };
    const chip = mount(SceneChip, { props: { scene } });
    try {
      const button = chip.get('button').element;
      button.dispatchEvent(new MouseEvent('pointerdown', { button: 0 }));
      vi.advanceTimersByTime(held ? 550 : 100);
      button.dispatchEvent(new MouseEvent('pointerup'));
      const end = new Event('touchend', { cancelable: true });
      button.dispatchEvent(end);
      expect(end.defaultPrevented).toBe(held);
    } finally {
      chip.unmount();
      vi.useRealTimers();
    }
  });

  it('uses live scene outcomes including replacements before saved failures', async () => {
    const light = makeLight();
    useDevicesStore().applySnapshot({ [light.alias]: light });
    const scene: Scene = { id: 'a', name: '回家', icon: null,
      actions: [{ device: light.alias, action: 'turn_on', params: {} }],
      last_run: { id: 1, at: '', ok: false, failures: [{ alias: light.alias, action: 'turn_on', error: 'timeout' }] } };
    const view = mount(SceneDetailDialog, { props: { scene, open: true, disabled: false, running: false },
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } } });
    await flushPromises();
    const error = () => document.querySelector('.sheet a .list-error')?.textContent;
    expect(error()).toContain('等待响应超时');
    const scenes = useScenesStore();
    scenes.lastResults.a = { scene: 'a', ok: false, results: [{ alias: light.alias, action: 'turn_on',
      ok: true, superseded: true, message: null, error: null, context_id: null }] };
    await flushPromises();
    expect(error()).toContain('已替代');
    scenes.lastResults.a = { scene: 'a', ok: true, results: [] };
    await flushPromises();
    expect(error()).toBeUndefined();
    view.unmount();
  });

  it('omits the optional fan preset through the same selector', async () => {
    const fan = { ...makeLight(), type: 'fan' as const, actions: ['turn_on', 'set_preset_mode'],
      percentage: null, percentage_step: null, preset_mode: null, preset_modes: ['Night'],
      oscillating: null, direction: null };
    const action = { device: fan.alias, action: 'turn_on', params: { preset_mode: 'Night' } };
    const picker = mount(DeviceActionPicker, { props: { devices: [fan], modelValue: action, idPrefix: 'a' } });
    expect(picker.findAll('select[aria-label="开启风扇预设模式"]')).toHaveLength(1);
    const select = picker.get('#a-fan-on-preset');
    expect(select.get('option').text()).toBe('不指定');
    await select.setValue('');
    expect(picker.emitted('update:modelValue')?.[0]).toEqual([{ ...action, params: {} }]);
    picker.unmount();
  });

  it('starts collapsed and moves the expanded action with the keyboard', async () => {
    const light = makeLight();
    useDevicesStore().applySnapshot({ [light.alias]: light });
    const scene = { id: 'a', name: '回家', icon: null,
      actions: ['turn_on', 'turn_off'].map(action => ({ device: light.alias, action, params: {} })) };
    const view = mount(SceneEditorSheet, { props: { scene, open: true } });
    try {
      await flushPromises();
      expect(document.querySelector('#scene-act-0-device')).toBeNull();
      document.querySelector<HTMLButtonElement>('.editor-form .summary')!.click();
      await flushPromises();
      expect(document.querySelector('#scene-act-0-device')).toBeTruthy();
      document.querySelector('.editor-form .handle')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));
      await flushPromises();
      expect(document.querySelector('.summary')?.textContent).toContain('关闭');
      expect(document.querySelector<HTMLSelectElement>('#scene-act-1-action')?.value).toBe('turn_on');
      expect(document.activeElement).toBe(document.querySelectorAll('.handle')[1]);
    } finally { view.unmount(); }
  });

  it('switches trigger fields between binary state and numeric thresholds and surfaces per-row 422 errors', async () => {
    const devicesStore = useDevicesStore();
    const presence = makePresenceSensor();
    const temp = makeTempSensor();
    const light = makeLight();
    devicesStore.applySnapshot({
      [presence.alias]: presence,
      [temp.alias]: temp,
      [light.alias]: light,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            detail:
              'auto.triggers[0]: custom trigger error; auto.conditions.between: from and to must differ',
          }),
          { status: 422 },
        ),
      ),
    );

    const w = mount(SceneEditorSheet, {
      props: { open: true },
      global: { stubs: { Dialog: false } },
    });
    await flushPromises();

    // Enable auto-trigger master switch
    const masterSwitch = document.body.querySelector(
      '[aria-label="启用自动执行"]',
    ) as HTMLButtonElement;
    masterSwitch.click();
    await flushPromises();

    // Binary presence sensor offers boolean Chinese options (无人/有人)
    const trigDevSel = document.body.querySelector('#scene-auto-trig-0-device') as HTMLSelectElement;
    expect(trigDevSel.value).toBe('game_room.presence');
    const toSelect = document.body.querySelector('#scene-auto-trig-0-to') as HTMLSelectElement;
    expect([...toSelect.options].map((o) => o.textContent?.trim())).toEqual(['无人', '有人']);

    // Switch trigger device to numeric temperature sensor -> above/below + number + °C
    trigDevSel.value = 'outdoor.temp';
    trigDevSel.dispatchEvent(new Event('change'));
    await flushPromises();
    expect(document.body.querySelector('#scene-auto-trig-0-to')).toBeNull();
    expect(document.body.querySelector('#scene-auto-trig-0-op')).not.toBeNull();
    expect(document.body.querySelector('#scene-auto-trig-0-value')).not.toBeNull();
    expect(document.body.textContent).toContain('°C');

    // Switch trigger device to light -> start with bool state, then switch attr to brightness (numeric)
    trigDevSel.value = 'game_room.light';
    trigDevSel.dispatchEvent(new Event('change'));
    await flushPromises();
    expect(document.body.querySelector('#scene-auto-trig-0-to')).not.toBeNull();

    const attrSel = document.body.querySelector('#scene-auto-trig-0-attr') as HTMLSelectElement;
    attrSel.value = 'brightness';
    attrSel.dispatchEvent(new Event('change'));
    await flushPromises();
    expect(document.body.querySelector('#scene-auto-trig-0-op')).not.toBeNull();
    expect(document.body.querySelector('#scene-auto-trig-0-value')).not.toBeNull();

    // Submit and verify backend 422 detail maps onto trigger row 0 and between section
    const nameInput = document.body.querySelector('#scene-name-input') as HTMLInputElement;
    nameInput.value = '自动开灯';
    nameInput.dispatchEvent(new Event('input'));
    await flushPromises();

    const form = document.body.querySelector('form.editor-form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();

    const rowErr = document.body.querySelector('.auto-leg .row-error');
    expect(rowErr?.textContent).toContain('custom trigger error');
    expect(document.body.querySelector('.auto-section .inline-field-error')?.textContent).toContain(
      'from and to must differ',
    );
    w.unmount();
  });

  it('omits auto key on PUT when only scene name is edited, and sends auto: null only when cleared', async () => {
    const devicesStore = useDevicesStore();
    const presence = makePresenceSensor();
    const light = makeLight();
    devicesStore.applySnapshot({
      [presence.alias]: presence,
      [light.alias]: light,
    });

    const existingScene: Scene = {
      id: 'leave_game',
      name: '离开游戏室',
      icon: 'mdi:home-export-outline',
      actions: [{ device: 'game_room.light', action: 'turn_off', params: {} }],
      auto: {
        enabled: true,
        triggers: [{ device: 'game_room.presence', kind: 'state', to: false, for_minutes: 10 }],
        conditions: {},
        cooldown_minutes: 5,
      },
    };

    const capturedBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        capturedBodies.push(body);
        return new Response(
          JSON.stringify({
            ...existingScene,
            name: String(body.name ?? existingScene.name),
            auto: 'auto' in body ? body.auto : existingScene.auto,
          }),
          { status: 200 },
        );
      }),
    );

    const w = mount(SceneEditorSheet, {
      props: { open: true, scene: existingScene },
      global: { stubs: { Dialog: false } },
    });
    await flushPromises();

    // Edit ONLY scene name -> auto must be omitted from PUT body
    const nameInput = document.body.querySelector('#scene-name-input') as HTMLInputElement;
    nameInput.value = '离开游戏室2';
    nameInput.dispatchEvent(new Event('input'));
    await flushPromises();

    const form = document.body.querySelector('form.editor-form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();

    expect(capturedBodies).toHaveLength(1);
    expect('auto' in capturedBodies[0]!).toBe(false);
    expect(capturedBodies[0]!.name).toBe('离开游戏室2');
    w.unmount();

    // Explicitly clicking 清除自动执行配置 sends auto: null
    const w2 = mount(SceneEditorSheet, {
      props: { open: true, scene: existingScene },
      global: { stubs: { Dialog: false } },
    });
    await flushPromises();

    const clearBtn = document.body.querySelector('.clear-auto-btn') as HTMLButtonElement;
    clearBtn.click();
    await flushPromises();

    const form2 = document.body.querySelector('form.editor-form') as HTMLFormElement;
    form2.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();

    expect(capturedBodies).toHaveLength(2);
    expect(capturedBodies[1]!.auto).toBeNull();
    w2.unmount();
  });

  it('shows a pending tile until the single execution returns', async () => {
    const connection = useConnectionStore();
    connection.setWsStatus('connected');
    connection.setHaConnected(true);
    connection.markLiveSnapshot();
    const scenes = useScenesStore();
    scenes.applyScenes([{ id: 'home', name: '回家', icon: null, actions: [] }]);
    let finish!: () => void;
    const run = vi.spyOn(http, 'runScene').mockImplementation(() => new Promise(resolve => {
      finish = () => resolve({ scene: 'home', ok: true, results: [] });
    }));
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/scenes', component: ScenesView }] });
    await router.push('/scenes');
    const view = mount(ScenesView, { global: { plugins: [router] } });
    const icon = view.get('[aria-label="执行 回家"]');
    await icon.trigger('click');
    expect(view.find('.tile[data-pending]').exists()).toBe(true);
    expect(icon.attributes('aria-disabled')).toBe('true');
    await icon.trigger('click');
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await flushPromises();
    expect(view.find('.tile[data-pending]').exists()).toBe(false);
    expect(icon.attributes('aria-disabled')).toBe('false');
    view.unmount();
  });

  it('excludes reviewed failures and saves keyboard moves only on drop', async () => {
    const scenes = useScenesStore();
    const scene: Scene = { id: 'first', name: '回家', icon: null, actions: [], last_run: {
      id: 12, at: '2026-12-01', ok: false, reviewed: ['a'],
      failures: ['a','b'].map(alias => ({ alias, action: 'turn_off', error: 'timeout' })),
    } };
    scenes.applyScenes([scene, { id: 'second', name: '离家', icon: null, actions: [] }]);
    const save = vi.spyOn(scenes, 'reorderScenes').mockResolvedValue([]);
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/scenes', component: ScenesView }] });
    await router.push('/scenes');
    const w = mount(ScenesView, { global: { plugins: [router] } });
    expect(w.get('#scene-first .list-error').text()).toBe('1 项未完成');
    await w.get('[aria-label=调整顺序]').trigger('click');
    const key = (key: string) => w.get('#scene-first button').trigger('keydown', { key });
    await key(' ');
    await key('ArrowRight');
    expect(w.findAll('.tile')[1].attributes('id')).toBe('scene-first');
    await key('Escape');
    expect(w.findAll('.tile')[0].attributes('id')).toBe('scene-first');
    expect(save).not.toHaveBeenCalled();
    await key(' ');
    await key('ArrowRight');
    await key(' ');
    expect(save).toHaveBeenCalledExactlyOnceWith(['second', 'first']);
    w.unmount();
  });

  it('renders automatic execution, the detail summary and last failure', async () => {
    const devicesStore = useDevicesStore();
    const scenesStore = useScenesStore();
    const presence = makePresenceSensor();
    const light = makeLight();
    devicesStore.applySnapshot({
      [presence.alias]: presence,
      [light.alias]: light,
    });

    const autoConfig = {
      enabled: true,
      triggers: [{ device: 'game_room.presence', kind: 'state' as const, to: false, for_minutes: 10 }],
      conditions: {},
      cooldown_minutes: 5,
    };
    expect(formatSceneAutoSummary(autoConfig, devicesStore.byAlias)).toContain(
      '游戏室存在传感器无人 10 分钟',
    );

    scenesStore.applyScenes([
      {
        id: 'leave_game',
        name: '离开游戏室',
        icon: 'mdi:home-export-outline',
        actions: [{ device: 'game_room.light', action: 'turn_off', params: {} }],
        auto: autoConfig,
        auto_status: {
          last_fired: '2026-12-03T10:15:00+08:00',
          last_result: 'error',
          last_error: 'ha_unavailable',
        },
      },
    ]);

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/scenes', component: ScenesView }],
    });
    await router.push('/scenes');
    await router.isReady();

    const w = mount(ScenesView, {
      global: { plugins: [router] },
    });
    await flushPromises();

    expect(w.get('.status .list-error').text()).toBe('自动执行失败');
    await w.get('.tile-open-btn').trigger('click');
    await flushPromises();
    expect(document.body.textContent).toContain('游戏室存在传感器无人 10 分钟');
    expect(w.get('.tile').text()).toContain('智能家居中枢未连接');
    w.unmount();
  });
});
