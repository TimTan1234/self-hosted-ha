import { readFileSync } from 'node:fs';
import { lampColor, lampContrast } from '@/components/tiles/tileState';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { clearToken, setToken } from '@/api/auth';
import { ApiHttpError } from '@/api/http';
import type {
  Device,
  EVChargerDevice,
  KioskLayout,
  LightDevice,
  Room,
  SensorDevice,
  WallpaperItem,
  WeeklySchedule,
} from '@/api/types';
import KioskOverlay from '@/components/KioskOverlay.vue';
import KioskRoomView from '@/components/kiosk/KioskRoomView.vue';
import { useConnectionStore } from '@/stores/connection';
import { useDevicesStore } from '@/stores/devices';
import { useKioskStore } from '@/stores/kiosk';
import { useRoomsStore } from '@/stores/rooms';
import { useSchedulesStore } from '@/stores/schedules';
import { useUiStore } from '@/stores/ui';
import {
  cloneKioskDraft,
  draftAddReading,
  draftAddScene,
  draftAddTile,
  draftRemoveTile,
  draftReorderTiles,
  draftToggleWallpaper,
  formatWallpaperUploadError,
  parseKiosk422Errors,
  defaultVehicleTiles,
  selectNextKioskSchedule,
  validateWallpaperFile,
} from '@/utils/kiosk';

function makeLight(alias = 'living_room.ceiling_light', room = 'living_room'): LightDevice {
  return {
    alias,
    name: '吸顶灯',
    room,
    type: 'light',
    favorite: true,
    icon: null,
    options: {},
    actions: ['turn_on', 'turn_off', 'toggle', 'set_brightness'],
    available: true,
    last_changed: null,
    pending: false,
    on: true,
    brightness: 60,
    color_temp_k: 3000,
    rgb: null,
    min_color_temp_k: 2000,
    max_color_temp_k: 6500,
    color_modes: ['color_temp'],
  };
}

function makeTemp(alias = 'living_room.temp', room = 'living_room', value = 25.4): SensorDevice {
  return {
    alias,
    name: '室内温度',
    room,
    type: 'sensor',
    favorite: false,
    icon: null,
    options: { precision: 1 },
    actions: [],
    available: true,
    last_changed: null,
    pending: false,
    value,
    unit: '°C',
    device_class: 'temperature',
  };
}

function makeCharger(): EVChargerDevice {
  return {
    alias: 'garage.charger',
    name: '充电桩',
    room: 'living_room',
    type: 'ev_charger',
    favorite: false,
    icon: null,
    options: {},
    actions: ['start', 'stop', 'set_current'],
    available: true,
    last_changed: null,
    pending: false,
    status: 'charging',
    power_kw: 3.5,
    current_a: 16,
    current_limit_a: 32,
    session_energy_kwh: 1.2,
    charge_duration_s: 600,
    duration_limit_hours: null,
    schedule: { active: false, start_at: null, source: null },
    faults: [],
  };
}

describe('§13.12 Kiosk v2 utils, store, and components', () => {
  it('chooses contrasting status text even on saturated light colours', () => {
    const tokens = readFileSync('src/styles/tokens.css', 'utf8');
    expect(tokens).toContain('--lamp-ink: #14100a;');
    expect(tokens).toContain('--lamp-highlight: #fff;');
    const lamp = makeLight();
    lamp.rgb = [255, 0, 0];
    expect(lampContrast(lampColor(lamp)).ink).toBe('var(--lamp-ink)');
    lamp.rgb = [0, 0, 255];
    expect(lampContrast(lampColor(lamp)).ink).toBe('var(--lamp-highlight)');
    lamp.rgb = null;
    expect(lampContrast(lampColor(lamp)).ink).toBe('var(--lamp-ink)');
  });

  it('uses the WCAG .19 threshold and reserves pale for near white', () => {
    expect(lampContrast({ r: 120, g: 120, b: 120 }).ink).toBe('var(--lamp-highlight)');
    expect(lampContrast({ r: 121, g: 121, b: 121 }).ink).toBe('var(--lamp-ink)');
    expect(lampContrast({ r: 255, g: 255, b: 255 }).pale).toBe(true);
  });

  it('adds a missing vehicle beside the charger only for default layouts', () => {
    const charger = makeCharger();
    const car = { ...charger, type: 'vehicle' as const, alias: 'car' };
    const list = [charger.alias, 'lamp'];
    expect(defaultVehicleTiles(list, [charger, car], false)).toEqual([charger.alias, 'car', 'lamp']);
    expect(defaultVehicleTiles(list, [charger, car], true)).toEqual([charger.alias, 'lamp']);
    const full = [...Array.from({ length: 11 }, (_, i) => 'lamp' + i), charger.alias];
    expect(defaultVehicleTiles(full, [charger, car], false)).toEqual([...full.slice(0, 10), charger.alias, 'car']);
    expect(defaultVehicleTiles(['car'], [car], false)).toEqual(['car']);
  });

  beforeEach(() => {
    setActivePinia(createPinia());
    clearToken();
    setToken('dev-token');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearToken();
    document.body.innerHTML = '';
  });

  it('executes layout edit state machine immutably with dedupe and limits', () => {
    const initial: KioskLayout = {
      room: 'living_room',
      tiles: ['a.light', 'b.fan'],
      readings: [{ device: 'outdoor.temp', attr: null }],
      scenes: ['sleep'],
      screensaver: {
        mode: 'clock',
        wallpapers: [],
        interval_s: 60,
        night_dim: true,
        idle_s: 120,
      },
      customized: false,
    };

    const devMap: Record<string, Device> = {
      'outdoor.temp': makeTemp('outdoor.temp', 'outdoor'),
      'living_room.light': makeLight('living_room.light', 'living_room'),
    };

    let draft = cloneKioskDraft(initial);
    draft = draftAddTile(draft, 'c.switch');
    draft = draftAddTile(draft, 'a.light'); // duplicate ignored
    expect(draft.tiles).toEqual(['a.light', 'b.fan', 'c.switch']);

    draft = draftReorderTiles(draft, 2, 0);
    expect(draft.tiles).toEqual(['c.switch', 'a.light', 'b.fan']);

    draft = draftRemoveTile(draft, 'b.fan');
    expect(draft.tiles).toEqual(['c.switch', 'a.light']);

    // Reading dedupe normalizes primary attr (value) so duplicate is ignored
    draft = draftAddReading(draft, { device: 'outdoor.temp', attr: 'value' }, devMap);
    expect(draft.readings).toHaveLength(1);
    draft = draftAddReading(draft, { device: 'living_room.light', attr: 'brightness' }, devMap);
    expect(draft.readings).toHaveLength(2);

    draft = draftAddScene(draft, 'movie');
    draft = draftAddScene(draft, 'sleep'); // duplicate ignored
    expect(draft.scenes).toEqual(['sleep', 'movie']);

    draft = draftToggleWallpaper(draft, 'wp1');
    draft = draftToggleWallpaper(draft, 'wp2');
    draft = draftToggleWallpaper(draft, 'wp1');
    expect(draft.screensaver.wallpapers).toEqual(['wp2']);

    expect(
      parseKiosk422Errors('tiles[0]: unknown device; screensaver.idle_s: must be 30-3600'),
    ).toEqual(['tiles[0]: unknown device', 'screensaver.idle_s: must be 30-3600']);
  });

  it('pre-validates wallpaper uploads and uploads raw binary without multipart', async () => {
    expect(validateWallpaperFile({ type: 'image/gif', size: 1024, name: 'a.gif' })).toContain('JPG');
    expect(validateWallpaperFile({ type: 'image/png', size: 0, name: 'a.png' })).toContain('空');
    expect(
      validateWallpaperFile({ type: 'image/jpeg', size: 10 * 1024 * 1024 + 1, name: 'big.jpg' }),
    ).toContain('10 MB');
    expect(
      validateWallpaperFile({ type: 'image/webp', size: 2048, name: 'ok.webp' }),
    ).toBeNull();
    expect(formatWallpaperUploadError(new ApiHttpError(413, 'too big'))).toContain('10 MB');
    expect(formatWallpaperUploadError(new ApiHttpError(415, 'bad magic'))).toContain('格式');
    expect(formatWallpaperUploadError(new ApiHttpError(409, 'limit'))).toContain('50');

    const fakeResponse: WallpaperItem = {
      id: 'wp1234',
      name: 'sunset.png',
      content_type: 'image/png',
      size: 120,
      width: 1920,
      height: 1080,
      created_at: '2026-12-03T10:00:00Z',
      url: '/api/wallpapers/wp1234?exp=9999999999&sig=abc',
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(fakeResponse), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);

    const kioskStore = useKioskStore();
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'sunset.png', {
      type: 'image/png',
    });
    const uploaded = await kioskStore.uploadWallpaperFile(file);

    expect(uploaded.id).toBe('wp1234');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/wallpapers?name=sunset.png',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'image/png',
          Authorization: 'Bearer dev-token',
        }),
        body: file,
      }),
    );
  });

  it('selects earliest enabled relevant weekly schedule referencing room scenes or tiles', () => {
    const t2000 = new Date(2026, 11, 3, 20, 0, 0).toISOString();
    const t2030 = new Date(2026, 11, 3, 20, 30, 0).toISOString();
    const t2300 = new Date(2026, 11, 3, 23, 0, 0).toISOString();
    const t2330 = new Date(2026, 11, 3, 23, 30, 0).toISOString();

    const schedules: WeeklySchedule[] = [
      {
        id: 'disabled_earlier',
        name: '已禁用',
        enabled: false,
        days: [1],
        at: '20:00',
        then: { scene: 'sleep' },
        until: null,
        next_run: t2000,
        last_run: null,
        last_result: null,
        last_error: null,
      },
      {
        id: 'other_room',
        name: '其他房间',
        enabled: true,
        days: [1],
        at: '20:30',
        then: { device: 'kitchen.light', action: 'turn_off', params: {} },
        until: null,
        next_run: t2030,
        last_run: null,
        last_result: null,
        last_error: null,
      },
      {
        id: 'tile_until_match',
        name: '主卧熄灯',
        enabled: true,
        days: [1],
        at: '21:00',
        then: { device: 'other.dev', action: 'turn_on', params: {} },
        until: { at: '23:30', then: { device: 'bedroom.bed_light', action: 'turn_off', params: {} } },
        next_run: t2330,
        last_run: null,
        last_result: null,
        last_error: null,
      },
      {
        id: 'scene_earlier',
        name: '睡觉',
        enabled: true,
        days: [1],
        at: '23:00',
        then: { scene: 'sleep' },
        until: null,
        next_run: t2300,
        last_run: null,
        last_result: null,
        last_error: null,
      },
    ];

    const picked = selectNextKioskSchedule(schedules, {
      tiles: ['bedroom.bed_light'],
      scenes: ['sleep'],
    });
    expect(picked).not.toBeNull();
    expect(picked?.schedule.id).toBe('scene_earlier');
    expect(picked?.text).toBe('23:00 自动运行“睡觉”');
  });

  it('KioskOverlay plays wallpaper slideshow with signed urls, refreshes on 401/error, and obeys night_dim', async () => {
    vi.useFakeTimers();
    const ui = useUiStore();
    const roomsStore = useRoomsStore();
    const devicesStore = useDevicesStore();
    const kioskStore = useKioskStore();

    ui.setNightPreview(false);
    roomsStore.setRooms([{ id: 'living_room', name: '客厅', icon: null }]);
    devicesStore.applySnapshot({ 'living_room.temp': makeTemp() });
    ui.setKiosk(true, 'living_room');

    kioskStore.applySnapshotLayouts({
      living_room: {
        room: 'living_room',
        tiles: [],
        readings: [{ device: 'living_room.temp', attr: null }],
        scenes: [],
        screensaver: {
          mode: 'wallpaper',
          wallpapers: ['w1', 'w2'],
          interval_s: 15,
          night_dim: true,
          idle_s: 30,
        },
        customized: true,
      },
    });

    const refreshedWallpapers: WallpaperItem[] = [
      {
        id: 'w1',
        name: 'bg1',
        content_type: 'image/jpeg',
        size: 100,
        width: 1280,
        height: 800,
        created_at: '2026-12-03T00:00:00Z',
        url: '/api/wallpapers/w1?exp=999&sig=sig1',
      },
      {
        id: 'w2',
        name: 'bg2',
        content_type: 'image/jpeg',
        size: 100,
        width: 1280,
        height: 800,
        created_at: '2026-12-03T00:00:00Z',
        url: '/api/wallpapers/w2?exp=999&sig=sig2',
      },
    ];
    const fetchMock = vi
      .fn()
      .mockImplementation(async () => new Response(JSON.stringify(refreshedWallpapers), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const w = mount(KioskOverlay);
    await flushPromises();

    // Fetched wallpaper list once because wallpapers weren't loaded yet
    expect(fetchMock).toHaveBeenCalledWith('/api/wallpapers', expect.anything());

    // Enters wallpaper screensaver after idle_s = 30s (30_000ms)
    await vi.advanceTimersByTimeAsync(30_000);
    await flushPromises();
    expect(ui.screensaverActive).toBe(true);

    const img = document.body.querySelector('img.wallpaper-img') as HTMLImageElement | null;
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('/api/wallpapers/w1?exp=999&sig=sig1');
    expect(img?.getAttribute('src')).not.toContain('token=');
    expect(kioskStore.layoutForRoom('living_room')?.screensaver.wallpapers).toEqual(['w1', 'w2']);
    expect(document.body.querySelector('.screensaver-stage')?.textContent).toContain('25.4°C');

    // Advances to slide 2 after 15s interval_s
    await vi.advanceTimersByTimeAsync(15_000);
    await flushPromises();
    const img2 = document.body.querySelector('img.wallpaper-img') as HTMLImageElement | null;
    expect(img2?.getAttribute('src')).toBe('/api/wallpapers/w2?exp=999&sig=sig2');

    // Error on img triggers wallpaper list refresh (for expired signed url recovery)
    const callsBeforeErr = fetchMock.mock.calls.length;
    img2?.dispatchEvent(new Event('error'));
    await flushPromises();
    expect(fetchMock.mock.calls.length).toBe(callsBeforeErr + 1);

    // Night dim switches to warm night clock without wallpaper photo
    ui.setNightPreview(true);
    await flushPromises();
    expect(document.body.querySelector('img.wallpaper-img')).toBeNull();
    expect(document.body.querySelector('.kiosk-screensaver')?.getAttribute('data-night')).toBe('true');

    w.unmount();
  });

  it('KioskRoomView hides chrome labels when healthy, skips ev_charger on 全关, and syncs schedules', async () => {
    const connection = useConnectionStore();
    const roomsStore = useRoomsStore();
    const devicesStore = useDevicesStore();
    const kioskStore = useKioskStore();
    const schedulesStore = useSchedulesStore();

    connection.setWsStatus('connected');
    connection.setHaConnected(true);
    connection.markLiveSnapshot();

    const rooms: Room[] = [{ id: 'living_room', name: '客厅', icon: null }];
    roomsStore.setRooms(rooms);
    const light = makeLight();
    const charger = makeCharger();
    const temp = makeTemp();
    const filter = { ...makeTemp('living_room.purifier_filter', 'living_room', 0), device_class: null, name: '滤芯剩余', unit: '%', filter_level: 0, options: {} };
    const missing = { ...makeTemp('living_room.humidity'), device_class: 'humidity', name: '湿度', value: null };
    const pm = { ...makeTemp('living_room.pm25', 'living_room', 8), name: 'PM2.5', device_class: 'pm25', unit: 'μg/m³' };
    devicesStore.applySnapshot({
      [light.alias]: light,
      [charger.alias]: charger,
      [temp.alias]: temp,
      [pm.alias]: pm,
      [filter.alias]: filter,
      [missing.alias]: missing,
    });
    schedulesStore.applySchedules([
      {
        id: 'evening_light',
        name: '傍晚开灯',
        enabled: true,
        days: [1, 2, 3, 4, 5],
        at: '18:30',
        then: { device: light.alias, action: 'turn_on', params: {} },
        until: null,
        next_run: new Date(2026, 11, 3, 18, 30, 0).toISOString(),
        last_run: null,
        last_result: null,
        last_error: null,
      },
    ]);
    kioskStore.applySnapshotLayouts({
      living_room: {
        room: 'living_room',
        tiles: [light.alias, charger.alias],
        readings: [temp, pm, filter, missing].map(device => ({ device: device.alias, attr: null })),
        scenes: [],
        screensaver: { mode: 'clock', wallpapers: [], interval_s: 60, night_dim: true, idle_s: 120 },
        customized: true,
      },
    });

    const dispatched: Array<{ alias: string; action: string }> = [];
    devicesStore.setActionSender((alias, action) => {
      dispatched.push({ alias, action });
      return 'req-1';
    });

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/room/:id', name: 'room', component: KioskRoomView },
        { path: '/device/:alias', name: 'device', component: { template: '<div />' } },
      ],
    });
    await router.push('/room/living_room?kiosk=1');
    await router.isReady();

    const w = mount(KioskRoomView, {
      props: { roomId: 'living_room' },
      global: { plugins: [router] },
    });
    await flushPromises();

    expect(w.findAll('.reading-cell').map(cell => cell.text())).toEqual(['25.4°', 'PM2.5 8', '滤芯 0%']);
    const reading = w.get('.reading-cell[aria-label^="PM2.5"]');
    expect(reading.text()).toBe('PM2.5 8');
    expect(reading.attributes('aria-label')).toBe('PM2.5 8 μg/m³，优，打开详情');

    // Top bar omits 墙面终端 and 已连接 when healthy
    expect(w.get('.kiosk-v2').attributes('aria-label')).toContain('客厅');
    expect(w.text()).not.toContain('墙面终端');
    expect(w.text()).not.toContain('已连接');
    expect(w.text()).toContain('18:30 傍晚开灯');

    // 本房间全关 turns off active light but NEVER turns off ev_charger
    await w.get('.scene-all-off').trigger('click');
    await flushPromises();
    expect(dispatched).toEqual([{ alias: light.alias, action: 'turn_off' }]);
    vi.useFakeTimers();
    try {
      const clock = w.get('.ambient-clock').element;
      clock.dispatchEvent(new MouseEvent('pointerdown', { button: 0 }));
      vi.advanceTimersByTime(650);
      await w.vm.$nextTick();
      expect(w.get('.kiosk-editbar').isVisible()).toBe(true);
      expect(w.findAll('.is-edit-tile')).toHaveLength(2);
      expect(w.get('[aria-label="移除读数 湿度"]').isVisible()).toBe(true);
      const end = new Event('touchend', { cancelable: true });
      clock.dispatchEvent(end);
      expect(end.defaultPrevented).toBe(true);
    } finally {
      vi.useRealTimers();
      w.unmount();
    }
  });
});
