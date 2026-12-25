import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import {
  mdiAirPurifier,
  mdiAirPurifierOff,
  mdiCeilingLight,
  mdiCeilingLightOutline,
  mdiFan,
  mdiPowerPlug,
  mdiPowerPlugOffOutline,
  mdiRadiator,
  mdiRadiatorOff,
  mdiSpeaker,
  mdiSpeakerOff,
  mdiTelevision,
  mdiTelevisionOff,
  mdiToggleSwitch,
  mdiToggleSwitchOffOutline,
} from '@mdi/js';
import { clearToken, setToken } from '@/api/auth';
import type { DisplayAs, LightDevice, SwitchDevice } from '@/api/types';
import DeviceMetaBar from '@/components/controls/DeviceMetaBar.vue';
import LightDetailPanel from '@/components/details/LightDetailPanel.vue';
import SwitchDetailPanel from '@/components/details/SwitchDetailPanel.vue';
import DeviceTile from '@/components/tiles/DeviceTile.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { isAirPurifierDevice, resolveDeviceIcon } from '@/utils/deviceMeta';
import AppShell from '@/components/AppShell.vue';
import { router as appRouter } from '@/router';
import HomeView from '@/views/HomeView.vue';
import RoomView from '@/views/RoomView.vue';

function makeMoesLight(overrides: Partial<LightDevice> = {}): LightDevice {
  return {
    alias: 'gaming_room.moes_light_1',
    name: '风扇电源开关',
    default_name: 'Moes Light 1',
    name_overridden: false,
    room: 'gaming_room',
    default_room: 'gaming_room',
    room_overridden: false,
    type: 'light',
    display_as: null,
    default_display_as: null,
    display_overridden: false,
    favorite: false,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle'],
    available: true,
    last_changed: null,
    pending: false,
    on: true,
    brightness: null,
    color_temp_k: null,
    rgb: null,
    min_color_temp_k: null,
    max_color_temp_k: null,
    color_modes: [],
    ...overrides,
  };
}

function makeSwitch(overrides: Partial<SwitchDevice> = {}): SwitchDevice {
  return {
    alias: 'living_room.wall_switch',
    name: '客厅开关',
    default_name: 'Living Room Switch',
    name_overridden: false,
    room: 'living_room',
    default_room: 'living_room',
    room_overridden: false,
    type: 'switch',
    display_as: null,
    default_display_as: null,
    display_overridden: false,
    favorite: false,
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

function makeTestRouter(initialPath = '/room/bedroom') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: HomeView },
      { path: '/room/:id?', name: 'room', component: RoomView },
      { path: '/device/:alias', name: 'device', component: { template: '<div />' } },
      { path: '/scenes', name: 'scenes', component: { template: '<div />' } },
    ],
  });
  void router.push(initialPath);
  return router;
}

describe('v3.7 §13.9 per-device room & §13.10 display_as overrides', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    window.localStorage.clear();
  });

  afterEach(() => {
    clearToken();
    useDevicesStore().reset();
    vi.restoreAllMocks();
  });

  it('keeps More closed when a late toggle follows Escape', async () => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: appRouter.options.routes.map(route => ({ path: route.path, meta: route.meta, component: HomeView })),
    });
    await router.push('/');
    const shell = mount(AppShell, { global: { plugins: [router] } });
    const details = shell.get('details.mobile-more');
    await details.get('summary').trigger('click');
    expect(details.find('.mobile-more-menu').exists()).toBe(true);
    await details.trigger('keydown', { key: 'Escape' });
    expect(details.find('.mobile-more-menu').exists()).toBe(false);
    await details.trigger('toggle');
    expect(details.find('.mobile-more-menu').exists()).toBe(false);
    shell.unmount();
  });

  it.each(['/device/living_room.ceiling_light', '/discovery'])('hides only mobile navigation on %s', async path => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: appRouter.options.routes.map(route => ({ path: route.path, meta: route.meta, component: HomeView })),
    });
    await router.push(path);
    const shell = mount(AppShell, { global: { plugins: [router] } });
    expect(shell.classes()).toContain('hide-mobile-tabbar');
    expect(shell.find('.bottom-tabbar').exists()).toBe(true);
    shell.unmount();
  });

  it('separates PM2.5 from the room measurement in the accessible name', async () => {
    useRoomsStore().setRooms([{ id: 'bedroom', name: '卧室', icon: null }]);
    useConnectionStore().setWsStatus('connected');
    useConnectionStore().setHaConnected(true);
    useConnectionStore().markLiveSnapshot();
    const alias = 'bedroom.pm25';
    useDevicesStore().applySnapshot({
      [alias]: { alias, room: 'bedroom', name: 'PM2.5', type: 'sensor', device_class: 'pm25',
        value: 8, unit: 'μg/m³', available: true, options: {}, actions: [], favorite: false,
        icon: null, last_changed: null, pending: false },
    });
    const router = makeTestRouter();
    await router.isReady();
    const view = mount(RoomView, { global: { plugins: [router] } });
    expect(view.get('.room-metrics button').text()).toBe('PM2.5 8');
    expect(view.get('.room-metrics button').attributes('aria-label')).toBe('PM2.5 8 μg/m³，打开详情');
    view.unmount();
  });

  it('其他读数只在设备单独不可用时显示离线', async () => {
    useRoomsStore().setRooms([{ id: 'bedroom', name: '卧室', icon: null }]);
    const connection = useConnectionStore();
    connection.setWsStatus('connected');
    const devices = useDevicesStore();
    const sensor = { alias: 'bedroom.lux', room: 'bedroom', name: '照度', type: 'sensor' as const,
      device_class: 'illuminance', value: null, unit: 'lx', available: true, options: {}, actions: [],
      favorite: false, icon: null, last_changed: null, pending: false };
    devices.applySnapshot({ [sensor.alias]: sensor });
    const router = makeTestRouter();
    await router.isReady();
    const view = mount(RoomView, { global: { plugins: [router] } });
    const reading = () => view.get('.readings button span:last-child').text();
    expect(reading()).toBe('—');
    devices.applyDeviceUpdate(sensor.alias, { ...sensor, available: false, pending: true });
    await flushPromises();
    expect(reading()).toBe('—');
    devices.applyDeviceUpdate(sensor.alias, { ...sensor, available: false });
    await flushPromises();
    expect(reading()).toBe('离线');
    connection.setHaConnected(false);
    await flushPromises();
    expect(reading()).toBe('—');
    connection.setHaConnected(true);
    connection.setWsStatus('disconnected');
    await flushPromises();
    expect(reading()).toBe('—');
    view.unmount();
  });

  it('adds rooms to both text layers only for duplicate favorites', async () => {
    useRoomsStore().setRooms([
      { id: 'gaming_room', name: '游戏室', icon: null },
      { id: 'bedroom', name: '卧室', icon: null },
    ]);
    const first = makeMoesLight({ favorite: true, name: '灯' });
    const second = makeMoesLight({ favorite: true, name: '灯', room: 'bedroom', alias: 'bedroom.light' });
    const unique = makeSwitch({ favorite: true });
    const hidden = makeSwitch({ alias: 'bedroom.switch', name: unique.name, room: 'bedroom' });
    useDevicesStore().applySnapshot({ [first.alias]: first, [second.alias]: second, [unique.alias]: unique, [hidden.alias]: hidden });
    const router = makeTestRouter('/');
    await router.isReady();
    const view = mount(HomeView, { global: { plugins: [router], provide: { editFavorites: vi.fn() } } });
    for (const layer of ['.tile-name', '.fill-name']) {
      expect(view.get(`[data-alias="${first.alias}"] ${layer}`).text()).toBe('灯 游戏室');
      expect(view.get(`[data-alias="${second.alias}"] ${layer}`).text()).toBe('灯 卧室');
      expect(view.get(`[data-alias="${unique.alias}"] ${layer}`).text()).toBe(unique.name);
    }
    view.unmount();
  });

  it('groups rooms by device.room (never alias) across RoomView, HomeView, and WS device_update', async () => {
    const roomsStore = useRoomsStore();
    const devicesStore = useDevicesStore();
    const connection = useConnectionStore();

    roomsStore.setRooms([
      { id: 'gaming_room', name: '游戏室', icon: null },
      { id: 'bedroom', name: '卧室', icon: null },
    ]);
    connection.setHaConnected(true);
    connection.markLiveSnapshot();

    const movedDevice = makeMoesLight({
      alias: 'gaming_room.moes_light_1',
      name: '落地扇灯控',
      room: 'bedroom',
      default_room: 'gaming_room',
      room_overridden: true,
      on: true,
    });
    devicesStore.applySnapshot({ [movedDevice.alias]: movedDevice });

    const routerBedroom = makeTestRouter('/room/bedroom');
    await routerBedroom.isReady();
    const bedroomView = mount(RoomView, { global: { plugins: [routerBedroom] } });
    expect(bedroomView.text()).toContain('落地扇灯控');

    const routerGaming = makeTestRouter('/room/gaming_room');
    await routerGaming.isReady();
    const gamingView = mount(RoomView, { global: { plugins: [routerGaming] } });
    expect(gamingView.text()).not.toContain('落地扇灯控');

    // HomeView room summary counts active device under device.room (bedroom), not gaming_room
    const homeRouter = makeTestRouter('/');
    await homeRouter.isReady();
    const homeView = mount(HomeView, { global: { provide: { editFavorites: vi.fn() }, plugins: [homeRouter] } });
    await homeView.get('.lights-trigger').trigger('click');
    await vi.waitFor(() => expect(document.querySelector('.sheet h3')?.textContent).toContain('卧室'));
    expect(document.querySelector('.sheet')?.textContent).not.toContain('游戏室');
    expect(homeView.get('.lights-trigger').attributes('aria-label')).toContain('1 台设备正在运行');

    // WS device_update moving it back to gaming_room updates both views live
    devicesStore.applyDeviceUpdate(movedDevice.alias, {
      ...movedDevice,
      room: 'gaming_room',
      room_overridden: false,
    });
    await flushPromises();
    expect(bedroomView.text()).not.toContain('落地扇灯控');
    expect(gamingView.text()).toContain('落地扇灯控');
    expect(document.querySelector('.sheet h3')?.textContent).toContain('游戏室');
    homeView.unmount();
  });

  it('DeviceMetaBar calls room & display endpoints, renders restore buttons, and reverts on 422', async () => {
    setToken('dev-token');
    const roomsStore = useRoomsStore();
    const devicesStore = useDevicesStore();
    const ui = useUiStore();

    roomsStore.setRooms([
      { id: 'gaming_room', name: '游戏室', icon: null },
      { id: 'bedroom', name: '卧室', icon: null },
    ]);

    const base = makeMoesLight();
    devicesStore.applySnapshot({ [base.alias]: base });

    let nextFail = false;
    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (nextFail) {
        return new Response(JSON.stringify({ detail: 'invalid value' }), { status: 422 });
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        room?: string | null;
        display_as?: DisplayAs | null;
      };
      const cur = devicesStore.byAlias[base.alias]!;
      let next = { ...cur };
      if (url.endsWith('/room')) {
        next = {
          ...cur,
          room: parsed.room ?? cur.default_room ?? 'gaming_room',
          room_overridden: parsed.room !== null,
        };
      } else if (url.endsWith('/display')) {
        next = {
          ...cur,
          display_as: parsed.display_as ?? null,
          display_overridden: parsed.display_as !== null,
        };
      }
      return new Response(JSON.stringify(next), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const w = mount(DeviceMetaBar, {
      props: { device: devicesStore.byAlias[base.alias]! },
    });

    // Reactive wrapper synced to store so props.device reflects updates
    await w.setProps({ device: devicesStore.byAlias[base.alias]! });

    // Room change -> PUT /room & 恢复默认（游戏室）
    const roomSelect = w.get<HTMLSelectElement>('#device-room-select');
    roomSelect.element.value = 'bedroom';
    await roomSelect.trigger('change');
    await flushPromises();
    await w.setProps({ device: devicesStore.byAlias[base.alias]! });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/devices/gaming_room.moes_light_1/room',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ room: 'bedroom' }) }),
    );
    expect(devicesStore.byAlias[base.alias]?.room).toBe('bedroom');
    const roomResetBtn = w.find('.meta-control[data-meta="room"] button.meta-reset-btn');
    expect(roomResetBtn.exists()).toBe(true);
    expect(roomResetBtn.text()).toBe('恢复默认（游戏室）');

    // Click restore default room -> { room: null }
    await roomResetBtn.trigger('click');
    await flushPromises();
    await w.setProps({ device: devicesStore.byAlias[base.alias]! });
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/devices/gaming_room.moes_light_1/room',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ room: null }) }),
    );
    expect(devicesStore.byAlias[base.alias]?.room).toBe('gaming_room');
    expect(w.find('.meta-control[data-meta="room"] button.meta-reset-btn').exists()).toBe(false);

    // 422 failure on display_as change reverts select value and pushes error toast
    nextFail = true;
    const displaySelect = w.get<HTMLSelectElement>('#device-display-select');
    displaySelect.element.value = 'fan';
    await displaySelect.trigger('change');
    await flushPromises();
    expect(displaySelect.element.value).toBe('');
    expect(ui.toasts.some((t) => t.variant === 'error')).toBe(true);

    // Valid display_as change -> PUT /display & 恢复默认
    nextFail = false;
    displaySelect.element.value = 'fan';
    await displaySelect.trigger('change');
    await flushPromises();
    await w.setProps({ device: devicesStore.byAlias[base.alias]! });
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/devices/gaming_room.moes_light_1/display',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ display_as: 'fan' }) }),
    );
    const displayResetBtn = w.find('.meta-control[data-meta="display"] button.meta-reset-btn');
    expect(displayResetBtn.exists()).toBe(true);
    expect(displayResetBtn.text()).toBe('恢复默认');

    // Restore default display -> { display_as: null }
    await displayResetBtn.trigger('click');
    await flushPromises();
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/devices/gaming_room.moes_light_1/display',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ display_as: null }) }),
    );
    expect(devicesStore.byAlias[base.alias]?.display_as).toBeNull();
  });

  it('resolves icons across all 8 display_as values and honors display_as precedence over purifier heuristic', () => {
    const cases: Array<{ displayAs: DisplayAs; onIcon: string; offIcon: string }> = [
      { displayAs: 'light', onIcon: mdiCeilingLight, offIcon: mdiCeilingLightOutline },
      { displayAs: 'fan', onIcon: mdiFan, offIcon: mdiFan },
      { displayAs: 'plug', onIcon: mdiPowerPlug, offIcon: mdiPowerPlugOffOutline },
      { displayAs: 'switch', onIcon: mdiToggleSwitch, offIcon: mdiToggleSwitchOffOutline },
      { displayAs: 'purifier', onIcon: mdiAirPurifier, offIcon: mdiAirPurifierOff },
      { displayAs: 'heater', onIcon: mdiRadiator, offIcon: mdiRadiatorOff },
      { displayAs: 'tv', onIcon: mdiTelevision, offIcon: mdiTelevisionOff },
      { displayAs: 'speaker', onIcon: mdiSpeaker, offIcon: mdiSpeakerOff },
    ];

    for (const c of cases) {
      const devOn = makeSwitch({ name: '通用开关', icon: 'mdi:lightbulb', display_as: c.displayAs, on: true });
      const devOff = makeSwitch({ name: '通用开关', icon: 'mdi:lightbulb', display_as: c.displayAs, on: false });
      expect(resolveDeviceIcon(devOn)).toBe(c.onIcon);
      expect(resolveDeviceIcon(devOff)).toBe(c.offIcon);
    }

    const purifierNamedSwitch = makeSwitch({ name: '空气净化器', display_as: 'fan', on: true });
    expect(isAirPurifierDevice(purifierNamedSwitch)).toBe(false);
    expect(resolveDeviceIcon(purifierNamedSwitch)).toBe(mdiFan);
  });

  it('renders visuals by display_as while keeping controls strictly driven by device.type and capabilities', async () => {
    const devicesStore = useDevicesStore();
    const sender = vi.fn(() => 'req-moes');
    devicesStore.setActionSender(sender);

    // 1. Switch-only MOES light displayed as fan
    const moesFanLight = makeMoesLight({
      display_as: 'fan',
      display_overridden: true,
      on: true,
    });
    devicesStore.applySnapshot({ [moesFanLight.alias]: moesFanLight });

    const tile = mount(DeviceTile, { props: { device: moesFanLight } });
    expect(tile.get('article.tile').attributes('data-type')).toBe('fan');
    expect(tile.get('article.tile').attributes('data-lamp')).toBeUndefined();
    expect(tile.get('.tile-icon path').attributes('d')).toBe(mdiFan);

    const panel = mount(LightDetailPanel, {
      props: { device: moesFanLight, offline: false },
    });
    expect(panel.get('.big-switch path').attributes('d')).toBe(mdiFan);
    expect(panel.get('.big-switch path').attributes('d')).not.toBe(mdiCeilingLight);
    expect(panel.find('input[aria-label=风速档位]').exists()).toBe(false);
    expect(panel.find('input[aria-label=亮度调节]').exists()).toBe(false);
    await panel.get('.big-switch').trigger('click');
    expect(sender).toHaveBeenCalledWith(moesFanLight.alias, 'turn_off', {});

    const dimFanLight = makeMoesLight({
      alias: 'bedroom.dim_fan_light',
      name: '调光风扇开关',
      display_as: 'fan',
      actions: ['toggle', 'turn_on', 'turn_off', 'set_brightness'],
      brightness: 60,
    });
    const dimPanel = mount(LightDetailPanel, {
      props: { device: dimFanLight, offline: false },
    });
    expect(dimPanel.get('.value-icon path').attributes('d')).toBe(mdiFan);
    expect(dimPanel.get('input[aria-label="亮度调节"]').attributes('aria-valuetext')).toBe('60%');
    expect(dimPanel.find('[aria-label="风速档位"]').exists()).toBe(false);
    expect(dimPanel.find('input[aria-label=风速档位]').exists()).toBe(false);

    const switchAsLight = makeSwitch({
      alias: 'study.switch_light',
      name: '灯具开关',
      display_as: 'light',
      on: false,
    });
    const swLightPanel = mount(SwitchDetailPanel, {
      props: { device: switchAsLight, offline: false },
    });
    expect(swLightPanel.get('.big-switch path').attributes('d')).toBe(mdiCeilingLightOutline);
    expect(swLightPanel.get('[role=switch]').attributes('aria-checked')).toBe('false');
    expect(swLightPanel.find('input[aria-label=亮度调节]').exists()).toBe(false);

    const switchAsHeater = makeSwitch({
      alias: 'bath.heater',
      name: '暖风机开关',
      display_as: 'heater',
      on: true,
    });
    const swHeaterPanel = mount(SwitchDetailPanel, {
      props: { device: switchAsHeater, offline: false },
    });
    expect(swHeaterPanel.get('.big-switch path').attributes('d')).toBe(mdiRadiator);
    expect(swHeaterPanel.text()).toContain('开');
    expect(swHeaterPanel.get('[role=switch]').attributes('aria-checked')).toBe('true');
  });
});
