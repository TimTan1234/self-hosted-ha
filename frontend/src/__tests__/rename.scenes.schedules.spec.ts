import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { clearToken, setToken } from '@/api/auth';
import { ApiHttpError, deleteScene } from '@/api/http';
import type {
  EVChargerDevice,
  LightDevice,
  Scene,
  SwitchDevice,
  WeeklySchedule,
} from '@/api/types';
import DeviceRenameDialog from '@/components/controls/DeviceRenameDialog.vue';
import SceneEditorSheet from '@/components/controls/SceneEditorSheet.vue';
import ScheduleEditorDialog from '@/components/controls/ScheduleEditorDialog.vue';
import WeeklyScheduleCard from '@/components/controls/WeeklyScheduleCard.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useScenesStore } from '@/stores/scenes';
import { useSchedulesStore } from '@/stores/schedules';
import {
  allowedActionsForDevice,
  validateActionDraft,
  validateDeviceName,
  validateSceneDraft,
  validateScheduleDraft,
} from '@/utils/actionSchema';
import HomeView from '@/views/HomeView.vue';
import ScenesView from '@/views/ScenesView.vue';

function makeLight(overrides: Partial<LightDevice> = {}): LightDevice {
  return {
    alias: 'living_room.ceiling_light',
    name: '吸顶灯',
    default_name: 'Ceiling Light',
    name_overridden: false,
    room: 'living_room',
    type: 'light',
    favorite: true,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle', 'set_brightness', 'set_color_temp'],
    available: true,
    last_changed: null,
    pending: false,
    on: true,
    brightness: 70,
    color_temp_k: 4000,
    rgb: null,
    min_color_temp_k: 2000,
    max_color_temp_k: 6500,
    color_modes: ['color_temp', 'hs'],
    ...overrides,
  };
}

function makeCharger(overrides: Partial<EVChargerDevice> = {}): EVChargerDevice {
  return {
    alias: 'garage.charger',
    name: '充电桩',
    default_name: '充电桩',
    name_overridden: false,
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
    current_limit_a: 32,
    session_energy_kwh: 0,
    charge_duration_s: 0,
    duration_limit_hours: null,
    schedule: { active: false, start_at: null, source: null },
    faults: [],
    ...overrides,
  };
}

function makeSwitch(overrides: Partial<SwitchDevice> = {}): SwitchDevice {
  return {
    alias: 'living_room.purifier',
    name: '空气净化器',
    default_name: 'Xiaomi Smart Air Purifier 4',
    name_overridden: false,
    room: 'living_room',
    type: 'switch',
    favorite: true,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle'],
    available: true,
    last_changed: null,
    pending: false,
    on: false,
    ...overrides,
  };
}

function makeSchedule(overrides: Partial<WeeklySchedule> = {}): WeeklySchedule {
  return {
    id: 'morning_light',
    name: '早起开灯',
    enabled: true,
    days: [1, 2, 3, 4, 5],
    at: '07:30',
    then: { device: 'living_room.ceiling_light', action: 'turn_on', params: { brightness: 60 } },
    until: { at: '22:30', then: { device: 'living_room.ceiling_light', action: 'turn_off', params: {} } },
    next_run: '2026-12-03T07:30:00+08:00',
    last_run: null,
    last_result: null,
    last_error: null,
    ...overrides,
  };
}

describe('v3.6 device rename, scenes CRUD/reorder & weekly schedules', () => {
  beforeEach(() => {
    if (typeof Element !== 'undefined' && !Element.prototype.getAnimations) {
      Element.prototype.getAnimations = () => [];
    }
    setActivePinia(createPinia());
    clearToken();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearToken();
  });

  it('actionSchema filters forbidden EV actions and validates name, scene & schedule drafts', () => {
    const light = makeLight();
    const charger = makeCharger();
    const devicesMap = {
      [light.alias]: light,
      [charger.alias]: charger,
    };

    // EV charger start / stop / schedule must be filtered out and rejected
    const allowedCharger = allowedActionsForDevice(charger);
    expect(allowedCharger).not.toContain('start');
    expect(allowedCharger).not.toContain('stop');
    expect(allowedCharger).not.toContain('schedule');
    expect(allowedCharger).toContain('set_current');
    expect(validateActionDraft(charger, 'start', {})).toContain('安全');
    expect(validateActionDraft(charger, 'stop', {})).toContain('安全');
    expect(validateActionDraft(charger, 'schedule', { delay_minutes: 30 })).toContain('安全');

    // Device rename length validation
    expect(validateDeviceName('   ')).toBeTruthy();
    expect(validateDeviceName('a'.repeat(64))).toBeNull();
    expect(validateDeviceName('a'.repeat(65))).toBeTruthy();

    // Scene draft validation
    expect(
      validateSceneDraft(
        { name: '   ', actions: [{ device: light.alias, action: 'turn_on', params: {} }] },
        devicesMap,
      ),
    ).toBeTruthy();
    expect(
      validateSceneDraft(
        { name: 'x'.repeat(41), actions: [{ device: light.alias, action: 'turn_on', params: {} }] },
        devicesMap,
      ),
    ).toBeTruthy();
    expect(validateSceneDraft({ name: '空场景', actions: [] }, devicesMap)).toBeTruthy();
    expect(
      validateSceneDraft(
        {
          name: '超限',
          actions: Array.from({ length: 51 }, () => ({
            device: light.alias,
            action: 'turn_on',
            params: {},
          })),
        },
        devicesMap,
      ),
    ).toBeTruthy();
    expect(
      validateSceneDraft(
        {
          name: '不支持',
          actions: [
            { device: makeSwitch().alias, action: 'set_brightness', params: { brightness: 50 } },
          ],
        },
        { ...devicesMap, 'living_room.purifier': makeSwitch() },
      ),
    ).toBeTruthy();

    // Schedule draft validation
    const sceneMap: Record<string, Scene> = {
      night: { id: 'night', name: '睡眠', icon: null, actions: [] },
    };
    expect(
      validateScheduleDraft(
        {
          name: '工作日早灯',
          days: [],
          at: '08:00',
          then: { scene: 'night' },
          until: null,
        },
        devicesMap,
        sceneMap,
      ),
    ).toBeTruthy();
    expect(
      validateScheduleDraft(
        {
          name: '坏时间',
          days: [1],
          at: '25:00',
          then: { scene: 'night' },
          until: null,
        },
        devicesMap,
        sceneMap,
      ),
    ).toBeTruthy();
    expect(
      validateScheduleDraft(
        {
          name: '同起止',
          days: [1],
          at: '08:00',
          then: { scene: 'night' },
          until: { at: '08:00', then: { scene: 'night' } },
        },
        devicesMap,
        sceneMap,
      ),
    ).toBeTruthy();
    expect(
      validateScheduleDraft(
        {
          name: '跨午夜定时',
          days: [1, 5],
          at: '22:00',
          then: { device: light.alias, action: 'turn_on', params: {} },
          until: { at: '06:00', then: { device: light.alias, action: 'turn_off', params: {} } },
        },
        devicesMap,
        sceneMap,
      ),
    ).toBeNull();
    expect(
      validateScheduleDraft(
        {
          name: '不存在场景',
          days: [1],
          at: '08:00',
          then: { scene: 'missing_scene' },
          until: null,
        },
        devicesMap,
        sceneMap,
      ),
    ).toBeTruthy();
  });

  it('ApiHttpError preserves 409 conflict detail object without "[object Object]"', async () => {
    setToken('dev-token');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            detail: {
              message: "scene 'movie' is used by schedules",
              schedules: ['evening_cinema'],
            },
          }),
          { status: 409 },
        ),
      ),
    );

    let caught: unknown;
    try {
      await deleteScene('movie');
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(ApiHttpError);
    const apiErr = caught as ApiHttpError;
    expect(apiErr.status).toBe(409);
    expect(apiErr.message).toBe("scene 'movie' is used by schedules");
    expect(apiErr.message).not.toContain('[object Object]');
    expect((apiErr.detail as { schedules: string[] }).schedules).toEqual(['evening_cinema']);
  });

  it('DeviceRenameDialog validates blanks & >64 chars, trims saved names, and supports 恢复默认', async () => {
    setToken('dev-token');
    const devicesStore = useDevicesStore();
    const renamed = makeSwitch({
      name: '客厅净化器',
      default_name: 'Xiaomi Smart Air Purifier 4',
      name_overridden: true,
    });
    devicesStore.applySnapshot({ [renamed.alias]: renamed });

    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { name: string | null };
      const resp =
        parsed.name === null
          ? makeSwitch({
              name: 'Xiaomi Smart Air Purifier 4',
              default_name: 'Xiaomi Smart Air Purifier 4',
              name_overridden: false,
            })
          : makeSwitch({
              name: parsed.name,
              default_name: 'Xiaomi Smart Air Purifier 4',
              name_overridden: true,
            });
      return new Response(JSON.stringify(resp), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const w = mount(DeviceRenameDialog, {
      props: { device: renamed, open: true },
      global: { stubs: { Dialog: false } },
    });
    await flushPromises();

    // Renders 恢复默认(<default_name>) when overridden
    const restoreBtn = document.body.querySelector('button.restore-btn') as HTMLButtonElement | null;
    expect(restoreBtn?.textContent).toContain('恢复默认（Xiaomi Smart Air Purifier 4）');

    const input = document.body.querySelector('#device-rename-input') as HTMLInputElement;
    const form = document.body.querySelector('form.rename-form') as HTMLFormElement;

    // Rejects blank without calling API
    input.value = '   ';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(form.querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(true);
    expect(document.body.querySelector('#device-rename-error')).toBeNull();

    // Rejects 65-char name without calling API
    input.value = '测'.repeat(65);
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.body.querySelector('#device-rename-error')?.textContent).toContain('64');

    fetchMock.mockRejectedValueOnce(new Error('保存失败'));
    input.value = '待重试';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();
    expect(document.querySelector('#device-rename-error')?.textContent).toBeTruthy();
    expect(input.value).toBe('待重试');
    expect(w.emitted('update:open')).toBeUndefined();

    // Accepts trimmed valid name
    input.value = '  新净化器  ';
    input.dispatchEvent(new Event('input'));
    await flushPromises();
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/devices/living_room.purifier/name',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ name: '新净化器' }),
      }),
    );
    expect(devicesStore.byAlias[renamed.alias]?.name).toBe('新净化器');
    expect(w.emitted('update:open')?.some((args) => args[0] === false)).toBe(true);
    w.unmount();

    // Clicking 恢复默认 sends { name: null }
    const w2 = mount(DeviceRenameDialog, {
      props: { open: true, device: devicesStore.byAlias[renamed.alias]! },
      global: { stubs: { Dialog: false } },
    });
    await flushPromises();
    (document.body.querySelector('button.restore-btn') as HTMLButtonElement).click();
    await flushPromises();
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/devices/living_room.purifier/name',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ name: null }),
      }),
    );
    expect(devicesStore.byAlias[renamed.alias]?.name).toBe('Xiaomi Smart Air Purifier 4');
    w2.unmount();
  });

  it('SceneEditorSheet excludes EV forbidden actions and surfaces backend 422 detail verbatim', async () => {
    setToken('dev-token');
    const devicesStore = useDevicesStore();
    const charger = makeCharger();
    const sw = makeSwitch();
    devicesStore.applySnapshot({ [charger.alias]: charger, [sw.alias]: sw });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: 'actions[0]: custom backend error' }), {
          status: 422,
        }),
      ),
    );

    const w = mount(SceneEditorSheet, {
      props: { open: true },
      global: { stubs: { Dialog: false } },
    });
    await flushPromises();

    document.querySelector<HTMLButtonElement>(".editor-form .summary")!.click();
    await flushPromises();
    const devSelect = document.body.querySelector('#scene-act-0-device') as HTMLSelectElement;
    devSelect.value = charger.alias;
    devSelect.dispatchEvent(new Event('change'));
    await flushPromises();

    const actSelect = document.body.querySelector('#scene-act-0-action') as HTMLSelectElement;
    const optionValues = [...actSelect.options].map((o) => o.value);
    expect(optionValues).not.toContain('start');
    expect(optionValues).not.toContain('stop');
    expect(optionValues).not.toContain('schedule');
    expect(optionValues).toContain('set_current');

    // Switch back to simple switch & submit to verify backend 422 detail surfaces verbatim
    devSelect.value = sw.alias;
    devSelect.dispatchEvent(new Event('change'));
    await flushPromises();

    const nameInput = document.body.querySelector('#scene-name-input') as HTMLInputElement;
    nameInput.value = '测试场景';
    nameInput.dispatchEvent(new Event('input'));
    await flushPromises();

    const form = document.body.querySelector('form.editor-form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await flushPromises();

    expect(document.body.querySelector('.editor-form [role=alert]')?.textContent).toContain(
      'actions[0]: custom backend error',
    );
    w.unmount();
  });

  it('ScenesView displays referencing schedules cleanly on 409 delete conflict', async () => {
    setToken('dev-token');
    const scenesStore = useScenesStore();
    const schedulesStore = useSchedulesStore();
    scenesStore.applyScenes([
      { id: 'movie', name: '观影', icon: 'mdi:movie', actions: [] },
    ]);
    schedulesStore.applySchedules([
      makeSchedule({ id: 'friday_cinema', name: '周五观影', then: { scene: 'movie' } }),
    ]);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            detail: { message: "scene 'movie' is used by schedules", schedules: ['friday_cinema'] },
          }),
          { status: 409 },
        ),
      ),
    );

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/scenes', component: ScenesView },
        { path: '/automations', component: { template: '<div />' } },
      ],
    });
    await router.push('/scenes');
    await router.isReady();

    const w = mount(ScenesView, {
      global: { plugins: [router], stubs: { Dialog: false } },
    });
    await flushPromises();

    await w.get('button[aria-label="观影，打开详情"]').trigger('click');
    await flushPromises();
    document.querySelector<HTMLButtonElement>('[aria-label="编辑场景"]')!.click();
    await flushPromises();
    document.querySelector<HTMLButtonElement>('#scene-form button.list-error')!.click();
    await flushPromises();

    const confirmBtn = document.body.querySelector(
      '.review-dialog button[data-agent-confirm]',
    ) as HTMLButtonElement | null;
    expect(confirmBtn).toBeTruthy();
    confirmBtn!.click();
    await flushPromises();

    const conflictBox = document.body.querySelector('.conflict-box');
    expect(conflictBox?.textContent).toContain('周五观影');
    expect(conflictBox?.textContent).toContain('每周定时');
    w.unmount();
  });

  it('ScheduleEditorDialog enforces cross-midnight & same-time checks, WeeklyScheduleCard confirms run and syncs WS schedules', async () => {
    setToken('dev-token');
    const devicesStore = useDevicesStore();
    const schedulesStore = useSchedulesStore();
    const light = makeLight();
    devicesStore.applySnapshot({ [light.alias]: light });
    useRoomsStore().setRooms([{ id: 'living_room', name: '客厅', icon: null }]);
    const initialSchedule = makeSchedule({ version: 'v1', next_phases: { at: '2099-01-01T07:30:00+08:00' } });
    schedulesStore.applySchedules([initialSchedule]);

    const editor = mount(ScheduleEditorDialog, {
      props: { open: true, defaultDeviceAlias: light.alias },
      global: { stubs: { Dialog: false } },
    });
    await flushPromises();

    // Enable until toggle via clicking its switch
    document.querySelector<HTMLButtonElement>('[aria-label="设置结束时间与动作"]')!.click();
    await flushPromises();

    const atInput = document.body.querySelector('#schedule-at-input') as HTMLInputElement;
    const untilInput = document.body.querySelector('#schedule-until-input') as HTMLInputElement;

    // Cross-midnight (22:00 -> 06:00) displays 次日 hint
    atInput.value = '22:00';
    atInput.dispatchEvent(new Event('input'));
    untilInput.value = '06:00';
    untilInput.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(document.body.textContent).toContain('次日结束');
    expect(untilInput.value).toBe('06:00');

    // Equal at & until shows error and blocks submit
    untilInput.value = '22:00';
    untilInput.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(document.body.textContent).toContain('结束时间不能和开始时间相同');
    const create = vi.spyOn(schedulesStore, 'createSchedule').mockResolvedValue(makeSchedule());
    const submit = document.querySelector<HTMLButtonElement>('[form=schedule-form]')!;
    submit.click();
    expect(create).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(untilInput);
    untilInput.value = '06:00';
    untilInput.dispatchEvent(new Event('input'));
    for (const day of document.querySelectorAll<HTMLButtonElement>('.days button')) day.click();
    await flushPromises();
    expect(document.body.textContent).toContain('至少选一天');
    submit.click();
    expect(create).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.querySelector('.days button'));
    document.querySelector<HTMLButtonElement>('.days button')!.click();
    await flushPromises();
    submit.click();
    await flushPromises();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: '吸顶灯 打开', enabled: true }));
    editor.unmount();

    // WeeklyScheduleCard requires confirmation before POST /api/schedules/{id}/run
    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/schedules/morning_light/run' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ ok: true, schedule: 'morning_light', phase: 'at', error: null }),
          { status: 200 },
        );
      }
      return new Response('[]', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const card = mount(WeeklyScheduleCard, {
      props: { deviceAlias: light.alias },
      global: { stubs: { Dialog: false } },
    });
    await flushPromises();

    expect(card.text()).not.toContain('模拟');
    expect(card.text()).toContain('尚未执行');

    await card.get('.schedule-item .edit').trigger('click');
    await flushPromises();
    const actions = Array.from(document.querySelectorAll<HTMLButtonElement>('.item-actions button'));
    expect(actions.map(btn => btn.textContent)).toEqual(['立即执行', expect.stringMatching(/^跳过下一次.*07:30/), '删除']);
    const name = document.querySelector<HTMLInputElement>('#schedule-name-input')!;
    name.value = '修改';
    name.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(actions.every(btn => btn.disabled)).toBe(true);
    name.value = initialSchedule.name;
    name.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(actions.every(btn => !btn.disabled)).toBe(true);
    actions[0]!.click();
    await flushPromises();
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/schedules/morning_light/run',
      expect.anything(),
    );

    expect(document.querySelector('.review-dialog p')?.textContent).toBe('客厅的吸顶灯 打开 60%。原来的定时不变。');
    const runConfirm = document.body.querySelector(
      '.review-dialog button.positive',
    ) as HTMLButtonElement | null;
    runConfirm!.click();
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/schedules/morning_light/run',
      expect.objectContaining({ method: 'POST' }),
    );

    // WS schedules update refreshes last_run display
    schedulesStore.applySchedules([
      makeSchedule({ last_run: '2026-12-03T07:30:05+08:00', last_result: 'ok' }),
    ]);
    await flushPromises();
    expect(card.text()).toContain('成功');
    expect(card.text()).not.toContain('尚未执行');
    card.unmount();
  });

  it('shows overnight, skip, failure, power protection and countdown review states', async () => {
    const store = useSchedulesStore();
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const light = makeLight();
    useDevicesStore().applySnapshot({ [light.alias]: light });
    store.applySchedules([
      makeSchedule({ at: '23:00', skip: { at: tomorrow + 'T23:00:00Z' } }),
      makeSchedule({ id: 'failed', last_result: 'error', last_error: 'timeout' }),
      makeSchedule({ id: 'blocked', blocked_by_power: true }),
    ]);
    const timer = { id: 'timer', device: light.alias, source: '家人', due: '2099-01-01T21:45:00+08:00', reason: '请核对设备' };
    store.applyCountdowns([{ ...timer, status: 'sending' }]);
    const card = mount(WeeklyScheduleCard, { props: { deviceAlias: light.alias } });
    expect(card.text()).toContain('正在核对关闭结果');
    expect(card.text()).not.toContain('未来 24 小时');
    const rows = card.findAll('.schedule-item');
    expect(rows[0]!.text()).toContain('23:00–22:30 次日');
    expect(rows[0]!.text()).toContain('工作日　打开 60%');
    expect(rows[0]!.text()).toContain('已跳过 明天 23:00');
    expect(rows[1]!.get('.list-error').text()).toContain('等待响应超时');
    expect(rows[2]!.text()).toContain('断电保护已拦截');
    expect(rows[2]!.get('[role=switch]').attributes('disabled')).toBeDefined();
    store.applyCountdowns([{ ...timer, status: 'review' }]);
    await flushPromises();
    expect(card.text()).toContain('请核对设备');
    expect(card.text()).toContain('已核对');
    card.unmount();
  });

  it('keeps failed saves by the footer and stale draft recovery at the top', async () => {
    const light = makeLight();
    useDevicesStore().applySnapshot({ [light.alias]: light });
    const store = useSchedulesStore();
    vi.spyOn(store, 'updateSchedule').mockRejectedValueOnce(new Error('保存失败'))
      .mockRejectedValueOnce(new ApiHttpError(412, '冲突'));
    vi.spyOn(store, 'fetchSchedules').mockResolvedValue([makeSchedule({ name: '新名称' })]);
    const editor = mount(ScheduleEditorDialog, { props: { open: true, schedule: makeSchedule() } });
    try {
      await flushPromises();
      const submit = document.querySelector<HTMLButtonElement>('[form=schedule-form]')!;
      submit.click();
      await flushPromises();
      expect(document.querySelector('.sheet-footer [role=alert]')?.textContent).toBe('保存失败');
      submit.click();
      await flushPromises();
      expect(document.querySelector('.sheet-body > :first-child')?.textContent).toContain('草稿已保留');
      expect(submit.disabled).toBe(true);
      document.querySelector<HTMLButtonElement>('.sheet-body [role=alert] button')!.click();
      await flushPromises();
      expect(document.querySelector<HTMLInputElement>('#schedule-name-input')!.value).toBe('新名称');
      expect(submit.disabled).toBe(false);
    } finally { editor.unmount(); }
  });

  it('keeps an automatic name linked to the selected action', async () => {
    const light = makeLight();
    useDevicesStore().applySnapshot({ [light.alias]: light });
    const update = vi.spyOn(useSchedulesStore(), 'updateSchedule').mockResolvedValue(makeSchedule());
    const editor = mount(ScheduleEditorDialog, {
      props: { open: true, schedule: makeSchedule({ name: '吸顶灯 打开 60%', enabled: false }) },
    });
    await flushPromises();
    const input = document.querySelector<HTMLInputElement>('#schedule-name-input')!;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('吸顶灯 打开 60%');
    const action = document.querySelector<HTMLSelectElement>('#sched-then-action')!;
    action.value = 'turn_off';
    action.dispatchEvent(new Event('change'));
    await flushPromises();
    expect(input.placeholder).toBe('吸顶灯 关闭');
    document.querySelector<HTMLButtonElement>('[form=schedule-form]')!.click();
    await flushPromises();
    expect(update).toHaveBeenCalledWith('morning_light', expect.objectContaining({ name: '吸顶灯 关闭', enabled: false }), undefined);
    editor.unmount();
  });

  it('HomeView renders running device overview cleanly without mock energy card or 后端待扩 tags', async () => {
    const connection = useConnectionStore();
    const roomsStore = useRoomsStore();
    const devicesStore = useDevicesStore();

    connection.setWsStatus('connected');
    connection.setHaConnected(true);
    connection.markLiveSnapshot();
    roomsStore.setRooms([{ id: 'living_room', name: '客厅', icon: null }]);
    devicesStore.applySnapshot({ 'living_room.ceiling_light': makeLight() });

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', component: HomeView },
        { path: '/scenes', component: { template: '<div />' } },
        { path: '/room/:id', name: 'room', component: { template: '<div />' } },
      ],
    });
    await router.push('/');
    await router.isReady();

    const w = mount(HomeView, {
      global: { provide: { editFavorites: vi.fn() }, plugins: [router] },
    });
    await flushPromises();

    await w.get('.lights-trigger').trigger('click');
    await vi.waitFor(() => expect(document.querySelector('.sheet-head h2')?.textContent).toBe('正在运行'));
    expect(document.querySelector('.sheet-body')?.textContent).toContain('客厅');
    expect(w.text()).not.toContain('后端待扩');
    expect(w.text()).not.toContain('模拟数据');
    expect(w.text()).not.toContain('本周全屋能耗');
    expect(w.find('.energy-card').exists()).toBe(false);
    w.unmount();
  });
});
