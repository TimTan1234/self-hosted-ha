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
import LightTile from '@/components/tiles/LightTile.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useRoomsStore } from '@/stores/rooms';
import { useUiStore } from '@/stores/ui';
import { isAirPurifierDevice, resolveDeviceIcon } from '@/utils/deviceMeta';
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
    const homeView = mount(HomeView, { global: { plugins: [homeRouter] } });
    const roomCards = homeView.findAll('.room-card');
    const bedroomCard = roomCards.find((c) => c.text().includes('卧室'));
    const gamingCard = roomCards.find((c) => c.text().includes('游戏室'));
    expect(bedroomCard?.text()).toContain('1 盏灯亮着');
    expect(gamingCard?.text()).toContain('共 0 台设备');

    // WS device_update moving it back to gaming_room updates both views live
    devicesStore.applyDeviceUpdate(movedDevice.alias, {
      ...movedDevice,
      room: 'gaming_room',
      room_overridden: false,
    });
    await flushPromises();
    expect(bedroomView.text()).not.toContain('落地扇灯控');
    expect(gamingView.text()).toContain('落地扇灯控');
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

    const tile = mount(LightTile, { props: { device: moesFanLight } });
    expect(tile.get('article.tile').attributes('data-type')).toBe('fan');
    expect(tile.get('article.tile').attributes('style')).toBeUndefined();
    expect(tile.get('.tile-icon path').attributes('d')).toBe(mdiFan);

    const panel = mount(LightDetailPanel, {
      props: { device: moesFanLight, offline: false },
    });
    expect(panel.find('.hw-stage-fan').exists()).toBe(true);
    expect(panel.find('.hw-stage-light').exists()).toBe(false);
    expect(panel.find('button.hw-model-btn').exists()).toBe(false);
    expect(panel.text()).not.toContain('风速档位');
    expect(panel.text()).not.toContain('亮度调节');
    await panel.get('button.primary-toggle').trigger('click');
    expect(sender).toHaveBeenCalledWith(moesFanLight.alias, 'toggle', {});

    // 2. Dimmable light displayed as fan keeps capability brightness slider, hides light fixture selector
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
    expect(dimPanel.find('.hw-stage-fan').exists()).toBe(true);
    expect(dimPanel.find('button.hw-model-btn').exists()).toBe(false);
    expect(dimPanel.text()).toContain('亮度调节');
    expect(dimPanel.text()).not.toContain('风速档位');

    // 3. Switch displayed as light gets LightStage + fixture selector and only switch toggle (no brightness)
    const switchAsLight = makeSwitch({
      alias: 'study.switch_light',
      name: '灯具开关',
      display_as: 'light',
      on: false,
    });
    const swLightPanel = mount(SwitchDetailPanel, {
      props: { device: switchAsLight, offline: false },
    });
    expect(swLightPanel.find('.hw-stage-light').exists()).toBe(true);
    expect(swLightPanel.find('button.hw-model-btn').exists()).toBe(true);
    expect(swLightPanel.text()).toContain('开启灯光');
    expect(swLightPanel.text()).not.toContain('亮度调节');

    // 4. Switch displayed as heater gets Appliance Stage with data-display-as="heater"
    const switchAsHeater = makeSwitch({
      alias: 'bath.heater',
      name: '暖风机开关',
      display_as: 'heater',
      on: true,
    });
    const swHeaterPanel = mount(SwitchDetailPanel, {
      props: { device: switchAsHeater, offline: false },
    });
    expect(swHeaterPanel.find('.hw-stage-appliance[data-display-as="heater"]').exists()).toBe(true);
    expect(swHeaterPanel.text()).toContain('取暖器 · 加热中');
    expect(swHeaterPanel.text()).toContain('关闭取暖器');
  });
});
