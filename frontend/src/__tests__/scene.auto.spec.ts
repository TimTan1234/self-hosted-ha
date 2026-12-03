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
import SceneEditorSheet from '@/components/controls/SceneEditorSheet.vue';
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
      '[aria-label="启用自动触发"]',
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

    // Explicitly clicking 清除自动触发配置 sends auto: null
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

  it('renders 自动 badge, natural Chinese summary, and last auto_status on ScenesView', async () => {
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

    expect(w.find('.scene-auto-badge').text()).toBe('自动');
    expect(w.find('.scene-auto-summary').text()).toContain('游戏室存在传感器无人 10 分钟');
    expect(w.find('.scene-auto-status').text()).toContain('ha_unavailable');
    w.unmount();
  });
});
