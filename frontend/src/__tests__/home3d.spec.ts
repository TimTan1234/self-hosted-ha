import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, expect, it, vi } from 'vitest';
import type { LightDevice } from '@/api/types';
import HomeRooms from '@/components/HomeRooms.vue';
import RoomModel from '@/components/RoomModel.vue';
import { getActor, rest } from '@/spatial/actors';
import * as roomModel from '@/spatial/room';
import { ghostOpacity, type Header } from '@/spatial/roomFile';
import { useConnectionStore } from '@/stores/connection';
import { airChange, pillTint, roomLayout } from '@/utils/room3d';
import { pickInitialFocus, planStage, swapSlot, type StageRoom } from '@/utils/homePlan';

const red = { type: 'light', available: true, on: true, brightness: 25, rgb: [240, 0, 0] } as LightDevice;
it('胶囊仅混合在线亮灯，按亮度加权', () => {
  expect(pillTint([])).toBeUndefined();
  expect(pillTint([{ ...red, available: false }])).toBeUndefined();
  expect(pillTint([{ ...red, on: false }])).toBeUndefined();
  expect(pillTint([red])).toEqual({ r: 240, g: 0, b: 0 });
  expect(pillTint([red, { ...red, brightness: 75, rgb: [0, 0, 240] }])).toEqual({ r: 60, g: 0, b: 180 });
});

it.each([
  [0, 1, 1], [1, 1, 0], [2, 0, 2 / 65535], [32768, 0, 32768 / 65535], [65535, 0, 1],
])('半透明部件条件 %i', (code, off, on) => {
  expect(ghostOpacity(code, false)).toBe(off);
  expect(ghostOpacity(code, true)).toBe(on);
});

it.each([
  ['off', 'cool', 'cool'], ['off', 'dry', 'cool'], ['off', 'heat', 'warm'],
  ['cool', 'dry', 'cool'], ['dry', 'heat', 'warm'], ['heat', 'cool', 'cool'],
  ['heat', 'off', undefined], ['cool', 'fan_only', undefined], ['heat', 'auto', undefined],
  ['cool', 'cool', undefined],
])('确认模式 %s 到 %s', (mode, next, expected) => {
  expect(airChange({ mode: mode!, target: 20 }, { mode: next!, target: 20 })).toBe(expected);
});

it('首次、待定、恢复原值不播放，同模式确认温度变化才播放', () => {
  const state = { mode: 'heat', target: 21 };
  expect(airChange(undefined, state)).toBeUndefined();
  expect(airChange(state, undefined)).toBeUndefined();
  expect(airChange(state, { ...state })).toBeUndefined();
  expect(airChange(state, { ...state, target: 22 })).toBe('warm');
});

const primaryRoom: StageRoom = {
  id: 'room_a',
  size: [4.5, 2.5, 2.2],
  phone: { azimuth: 50, elevation: 32 },
};

function makeRooms(smallCount: number): StageRoom[] {
  const samples: StageRoom[] = [
    { id: 'room_b', size: [3.6, 2.5, 4.8], phone: { azimuth: 45, elevation: 36 } },
    { id: 'room_c', size: [3.4, 2.6, 3.0], phone: { azimuth: 40, elevation: 35 } },
    { id: 'room_d', size: [3.2, 2.8, 4.0], phone: { azimuth: 52, elevation: 34 } },
    { id: 'room_e', size: [4.2, 2.8, 5.8], phone: { azimuth: 36, elevation: 34 } },
  ];
  return [
    primaryRoom,
    ...Array.from({ length: smallCount }, (_, i) => ({
      ...samples[i % samples.length]!,
      id: `small_${i}`,
    })),
  ];
}

it('按有人、开启最多、第一个的顺序选择初始大房间', () => {
  expect(pickInitialFocus([])).toBeUndefined();
  expect(pickInitialFocus([
    { id: 'a', occupied: false, activeCount: 3 },
    { id: 'b', occupied: true, activeCount: 0 },
    { id: 'c', occupied: true, activeCount: 5 },
  ])).toBe('b');
  expect(pickInitialFocus([
    { id: 'a', occupied: false, activeCount: 1 },
    { id: 'b', occupied: false, activeCount: 4 },
    { id: 'c', occupied: false, activeCount: 4 },
  ])).toBe('b');
  expect(pickInitialFocus([
    { id: 'a', occupied: false, activeCount: 0 },
    { id: 'b', occupied: false, activeCount: 0 },
  ])).toBe('a');
});

it('互换只交换大房间和被点的小房间，其余顺序不变', () => {
  const start = ['a', 'b', 'c', 'd', 'e'];
  expect(swapSlot(start, 'd')).toEqual(['d', 'b', 'c', 'a', 'e']);
  expect(start).toEqual(['a', 'b', 'c', 'd', 'e']);
  expect(swapSlot(start, 'a')).toEqual(start);
  expect(swapSlot(start, 'missing')).toEqual(start);
});

it('宽屏 W=614 / 高 800 和手机 W=358 / 高 844 满足目标尺寸', () => {
  const wide = planStage(makeRooms(4), 614, 800, true);
  expect(wide.stageW).toBeCloseTo(614 - 614 * 0.33 - 18, 2);
  expect(wide.stageW).toBeGreaterThanOrEqual(330);
  expect(wide.stageH).toBe(400);
  expect(wide.height).toBe(400);
  expect(wide.places[0]!.pic[2]).toBeGreaterThanOrEqual(330);
  for (const small of wide.places.slice(1)) {
    const [, , tw, th] = small.tile;
    const [px, py, pw, ph] = small.pic;
    expect(th).toBeCloseTo(92.5, 2);
    expect(px).toBeGreaterThanOrEqual(0);
    expect(px + pw).toBeLessThanOrEqual(tw * 0.42 + 0.01);
    expect(py).toBeGreaterThanOrEqual(0);
    expect(py + ph).toBeLessThanOrEqual(th + 0.01);
  }

  const phone = planStage(makeRooms(4), 358, 844, false);
  expect(phone.stageW).toBe(358);
  expect(phone.stageH).toBe(304);
  expect(phone.places[0]!.pic[2]).toBeGreaterThanOrEqual(250);
  expect(phone.tiles[0]![2]).toBeCloseTo(83.5, 2);
  expect(phone.tiles[0]![3]).toBeCloseTo(113.5, 2);
  expect(phone.height).toBeCloseTo(304 + 12 + 113.5, 2);
  for (const small of phone.places.slice(1)) {
    const [, , tw, th] = small.tile;
    const [px, py, pw, ph] = small.pic;
    expect(px).toBeGreaterThanOrEqual(0);
    expect(px + pw).toBeLessThanOrEqual(tw + 0.01);
    expect(py).toBeGreaterThanOrEqual(0);
    expect(py + ph).toBeLessThanOrEqual(th - 30 + 0.01);
  }
});

it.each([0, 1, 4, 5, 7])('小房间数量 %i 在宽屏与手机上布局合理且不越界', (smallCount) => {
  const rooms = makeRooms(smallCount);

  const wide = planStage(rooms, 614, 800, true);
  expect(wide.places).toHaveLength(smallCount + 1);
  expect(wide.tiles).toHaveLength(smallCount);
  if (smallCount === 0) {
    expect(wide.stageW).toBe(614);
    expect(wide.places[0]!.tile[2]).toBe(614);
  } else {
    expect(wide.tiles.every((t) => t[3] >= 72 - 1e-6)).toBe(true);
    if (smallCount === 5) {
      expect(wide.stageH).toBe(400);
      expect(wide.tiles[0]![3]).toBe(72);
    } else if (smallCount > 5) {
      expect(wide.stageH).toBeGreaterThan(400);
    }
    const lastTile = wide.tiles.at(-1)!;
    expect(lastTile[1] + lastTile[3]).toBeCloseTo(wide.height, 4);
  }

  const phone = planStage(rooms, 358, 844, false);
  expect(phone.places).toHaveLength(smallCount + 1);
  expect(phone.tiles).toHaveLength(smallCount);
  if (smallCount === 0) {
    expect(phone.height).toBe(phone.stageH);
  } else if (smallCount <= 4) {
    const rowYs = new Set(phone.tiles.map((t) => t[1]));
    expect(rowYs.size).toBe(1);
  } else {
    const rowYs = new Set(phone.tiles.map((t) => t[1]));
    expect(rowYs.size).toBe(2);
    expect(phone.tiles[4]![0]).toBe(0);
    expect(phone.tiles[4]![1]).toBeGreaterThan(phone.tiles[0]![1] + phone.tiles[0]![3]);
    expect(phone.height).toBeCloseTo(phone.tiles.at(-1)![1] + phone.tiles.at(-1)![3], 4);
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('连接断开时互换房间，各房间保持自己的灯光且不调用 stage.update', async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  const connection = useConnectionStore();
  connection.setHaConnected(true);

  const fakeHeader: Header = {
    version: 2,
    size: [4, 2.6, 3],
    wall: 0.1,
    width: 4,
    L: 4,
    lay: { lamp: 3, pendant: 3 },
    max: Array(12).fill(1),
    lo: [0, 0, 0],
    span: 1,
    planes: [],
  } as unknown as Header;

  vi.spyOn(roomModel, 'loadRoom').mockResolvedValue({ S: fakeHeader } as never);
  vi.spyOn(roomModel, 'room').mockImplementation(() => {
    const stage = {
      prepare: vi.fn(async () => {}),
      set: vi.fn(),
      bind: vi.fn(),
      cover: vi.fn(),
      coarse: vi.fn(),
      hold: vi.fn(),
      isHeld: vi.fn(() => false),
      neutral: vi.fn(),
      redraw: vi.fn(),
      update: vi.fn(),
      dispose: vi.fn(),
    } as unknown as ReturnType<typeof roomModel.room>;
    return stage;
  });

  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('innerWidth', 1280);
  const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 614 });

  const main = document.createElement('main');
  document.body.append(main);

  const devices: LightDevice[] = [
    {
      alias: 'bedroom.bed_light',
      name: '床头灯',
      room: 'bedroom',
      available: true,
      pending: false,
      favorite: true,
      type: 'light',
      actions: ['toggle'],
      options: {},
      on: true,
      brightness: 90,
      color_modes: ['rgb'],
      rgb: [255, 100, 40],
      color_temp_k: null,
      min_color_temp_k: null,
      max_color_temp_k: null,
      icon: null,
      last_changed: null,
      protect_power: false,
    },
    {
      alias: 'living_room.ceiling_light',
      name: '吸顶灯',
      room: 'living_room',
      available: true,
      pending: false,
      favorite: true,
      type: 'light',
      actions: ['toggle'],
      options: {},
      on: false,
      brightness: null,
      color_modes: ['brightness'],
      rgb: null,
      color_temp_k: null,
      min_color_temp_k: null,
      max_color_temp_k: null,
      icon: null,
      last_changed: null,
      protect_power: false,
    },
  ];
  const rooms = [
    { id: 'bedroom', name: '主卧' },
    { id: 'living_room', name: '客厅' },
  ];
  const roomPortals = [
    {
      id: 'bedroom', name: '主卧', icon: null, activeCount: 1, occupied: false, totalControls: 1,
      temp: null, pm25: null, tint: null, hudDot: null, hudTint: null, hudStatus: '1 开启',
      has3d: true, isGarage: false,
    },
    {
      id: 'living_room', name: '客厅', icon: null, activeCount: 0, occupied: false, totalControls: 1,
      temp: null, pm25: null, tint: null, hudDot: null, hudTint: null, hudStatus: null,
      has3d: true, isGarage: false,
    },
  ];

  const wrapper = mount(HomeRooms, {
    attachTo: main,
    props: { rooms, roomPortals, devices, confirmed: (d) => d.available },
    global: {
      plugins: [pinia],
      stubs: {
        RouterLink: {
          template: '<a :aria-label="$attrs[\'aria-label\']"><slot /></a>',
        },
      },
    },
  });

  try {
    await flushPromises();
    await flushPromises();
    const actorA = getActor('bedroom');
    const actorB = getActor('living_room');
    expect(actorA).toBeDefined();
    expect(actorB).toBeDefined();

    const beforeLightA = JSON.parse(JSON.stringify(actorA!.home!.light()));
    const beforeLightB = JSON.parse(JSON.stringify(actorB!.home!.light()));
    expect(beforeLightA).not.toEqual(beforeLightB);

    const stageA = actorA!.stage;
    const stageB = actorB!.stage;
    vi.mocked(stageA.update).mockClear();
    vi.mocked(stageB.update).mockClear();

    connection.setHaConnected(false);
    await flushPromises();

    await wrapper.get('button[aria-label="放大客厅"]').trigger('click');
    await flushPromises();
    await flushPromises();

    expect(stageA.update).not.toHaveBeenCalled();
    expect(stageB.update).not.toHaveBeenCalled();
    expect(actorA!.home!.light()).toEqual(beforeLightA);
    expect(actorB!.home!.light()).toEqual(beforeLightB);
  } finally {
    wrapper.unmount();
    for (const id of ['bedroom', 'living_room']) {
      const actor = getActor(id);
      if (actor) {
        actor.slot = undefined;
        rest(actor);
        actor.canvas.dispatchEvent(new Event('webglcontextlost'));
      }
    }
    main.remove();
    if (origOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetWidth);
    else delete (HTMLElement.prototype as { offsetWidth?: unknown }).offsetWidth;
  }
});

it('stage.prepare() 尚未完成时灯状态变化，完成后 stage.update 收到新灯光', async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  const connection = useConnectionStore();
  connection.setHaConnected(true);

  const fakeHeader: Header = {
    version: 2,
    size: [4, 2.6, 3],
    wall: 0.1,
    width: 4,
    L: 4,
    lay: { lamp: 3 },
    max: Array(12).fill(1),
    lo: [0, 0, 0],
    span: 1,
    planes: [],
  } as unknown as Header;

  let resolvePrepare!: () => void;
  const preparePromise = new Promise<void>((resolve) => { resolvePrepare = resolve; });
  let initialLight: unknown;
  const stage = {
    prepare: vi.fn(() => preparePromise),
    set: vi.fn((_data: unknown, _layout: unknown, initial: unknown) => {
      initialLight = initial;
    }),
    bind: vi.fn(),
    cover: vi.fn(),
    coarse: vi.fn(),
    hold: vi.fn(),
    isHeld: vi.fn(() => false),
    neutral: vi.fn(),
    redraw: vi.fn(),
    update: vi.fn(),
    dispose: vi.fn(),
  } as unknown as ReturnType<typeof roomModel.room>;

  vi.spyOn(roomModel, 'loadRoom').mockResolvedValue({ S: fakeHeader } as never);
  vi.spyOn(roomModel, 'room').mockReturnValue(stage);

  const bedLightOn: LightDevice = {
    alias: 'bedroom.bed_light',
    name: '床头灯',
    room: 'bedroom',
    available: true,
    pending: false,
    favorite: true,
    type: 'light',
    actions: ['toggle'],
    options: {},
    on: true,
    brightness: 90,
    color_modes: ['rgb'],
    rgb: [255, 100, 40],
    color_temp_k: null,
    min_color_temp_k: null,
    max_color_temp_k: null,
    icon: null,
    last_changed: null,
    protect_power: false,
  };
  const source = roomLayout('bedroom', [bedLightOn])!;
  expect(source).toBeDefined();

  const wrapper = mount(RoomModel, {
    props: { id: 'bedroom', source, devices: [bedLightOn] },
    global: { plugins: [pinia] },
  });

  try {
    await flushPromises();
    expect(stage.set).toHaveBeenCalledTimes(1);
    expect(stage.update).not.toHaveBeenCalled();

    const bedLightOff: LightDevice = { ...bedLightOn, on: false, brightness: null, rgb: null };
    await wrapper.setProps({ devices: [bedLightOff] });
    await flushPromises();
    expect(stage.update).not.toHaveBeenCalled();

    resolvePrepare();
    await flushPromises();

    const expectedLight = getActor('bedroom')!.home!.light();
    expect(stage.update).toHaveBeenCalledTimes(1);
    expect(stage.update).toHaveBeenCalledWith(expectedLight, true);
    expect(expectedLight).not.toEqual(initialLight);
  } finally {
    wrapper.unmount();
    const actor = getActor('bedroom');
    if (actor) {
      actor.slot = undefined;
      rest(actor);
      actor.canvas.dispatchEvent(new Event('webglcontextlost'));
    }
  }
});
