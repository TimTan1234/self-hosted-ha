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
import { airChange, pillTint, roomLayout, wholeLayout, type Layout } from '@/utils/room3d';
import { matchLayout, matchWholeLayout } from '@/utils/roomLayouts';
import * as roomSource from '@/utils/roomSource';
import { areaOriginRect, pickInitialFocus, planStage, swapSlot, type StageRoom } from '@/utils/homePlan';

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
  } else if (smallCount <= 5) {
    const rowYs = new Set(phone.tiles.map((t) => t[1]));
    expect(rowYs.size).toBe(1);
    if (smallCount === 5) {
      expect(phone.stageH).toBe(32 + Math.min(290, 358 * 0.82));
    }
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

it('全屋布局按 rooms 字段识别，不误配同名房间，无全屋时保持原规则', () => {
  const lampA: LightDevice = {
    alias: 'room_a.lamp',
    name: '灯',
    room: 'room_a',
    available: true,
    pending: false,
    favorite: false,
    type: 'light',
    actions: ['toggle'],
    options: {},
    on: true,
    brightness: 80,
    color_modes: ['brightness'],
    rgb: null,
    color_temp_k: null,
    min_color_temp_k: null,
    max_color_temp_k: null,
    icon: null,
    last_changed: null,
    protect_power: false,
  };
  const wholeSample: Layout = {
    room: 'whole_a',
    size: [12, 2, 14],
    phone: { azimuth: 12, elevation: 56 },
    devices: [{ alias: 'room_a.lamp', at: [2, 1, 2] }],
    rooms: [{ id: 'room_a', area: [[0, 0], [4, 0], [4, 5], [0, 5]] }],
  };
  const roomSample: Layout = {
    room: 'room_a',
    size: [4, 3, 5],
    wall: { azimuth: 35, elevation: 32 },
    phone: { azimuth: 40, elevation: 36 },
    devices: [{ alias: 'room_a.lamp', at: [2, 1, 2] }],
  };
  const files = {
    layouts: {
      '../assets/rooms/local/whole_a.json': wholeSample,
      '../assets/rooms/room_a.json': roomSample,
    },
    models: {
      '../assets/rooms/local/whole_a.bin': '/whole_a.bin',
      '../assets/rooms/room_a.bin': '/room_a.bin',
    },
  };

  expect(matchWholeLayout([lampA], files)?.layout).toBe(wholeSample);
  expect(wholeLayout([lampA], files)).toEqual({ layout: wholeSample, url: '/whole_a.bin' });
  expect(matchLayout('whole_a', [lampA], files)).toBeUndefined();
  expect(roomLayout('whole_a', [lampA], files)).toBeUndefined();
  expect(matchLayout('room_a', [lampA], files)?.layout).toBe(roomSample);

  const withoutWhole = {
    layouts: { '../assets/rooms/room_a.json': roomSample },
    models: { '../assets/rooms/room_a.bin': '/room_a.bin' },
  };
  expect(matchWholeLayout([lampA], withoutWhole)).toBeUndefined();
  expect(wholeLayout([lampA], withoutWhole)).toBeUndefined();
  expect(matchLayout('room_a', [lampA], withoutWhole)?.layout).toBe(roomSample);

  expect(matchWholeLayout([{ ...lampA, alias: 'other.lamp' }], files)).toBeUndefined();
});

it('全屋排第一且不压小房间比例，手机 5 个小房间一行排布', () => {
  const whole: StageRoom = {
    id: 'whole_a',
    size: [12, 2, 14],
    phone: { azimuth: 12, elevation: 56 },
    whole: true,
  };
  const rooms = makeRooms(5);
  expect(pickInitialFocus([
    { id: 'room_a', occupied: true, activeCount: 5 },
    { id: 'whole_a', occupied: false, activeCount: 0, whole: true },
  ])).toBe('whole_a');

  const withoutWhole = planStage(rooms, 614, 800, true);
  const withWhole = planStage([whole, ...rooms.slice(0, 5)], 614, 800, true);
  // Small room scaling must ignore the much larger whole-house footprint (places[2] and withoutWhole.places[1] are both small_0).
  expect(withWhole.places[2]!.pic[2]).toBeCloseTo(withoutWhole.places[1]!.pic[2], 1);
  // Whole-house is vertically centered between the title line (38px) and stage bottom.
  const [, by, , bh] = withWhole.places[0]!.pic;
  expect(by).toBeCloseTo(38 + (withWhole.stageH - 38 - bh) / 2, 2);

  // Only whole-house model fills stage width.
  const solo = planStage([whole], 614, 800, true);
  expect(solo.stageW).toBe(614);
  expect(solo.places[0]!.tile[2]).toBe(614);

  // Swapped into a small tile, whole-house uses its own fit scale.
  const swapped = planStage([rooms[0]!, whole, ...rooms.slice(1, 5)], 614, 800, true);
  expect(swapped.places[1]!.pic[2]).toBeLessThanOrEqual(swapped.places[1]!.tile[2] * 0.42);
  expect(swapped.places[2]!.pic[2]).toBeCloseTo(withWhole.places[2]!.pic[2], 1);

  // Phone with 5 small rooms: 1 row of 5 tiles, stageH = 32 + min(290, 0.82 * W).
  const phone5 = planStage([whole, ...rooms.slice(0, 5)], 358, 844, false);
  const rowYs = new Set(phone5.tiles.map((t) => t[1]));
  expect(rowYs.size).toBe(1);
  expect(phone5.tiles).toHaveLength(5);
  expect(phone5.stageH).toBe(32 + Math.min(290, 358 * 0.82));
  const expectedTileW = (358 - 8 * 4) / 5;
  expect(phone5.tiles[0]![2]).toBeCloseTo(expectedTileW, 2);
  expect(phone5.tiles[0]![3]).toBeCloseTo(expectedTileW + 30, 2);
  expect(phone5.height).toBeCloseTo(phone5.stageH + 12 + expectedTileW + 30, 2);
  const [, py, , ph] = phone5.places[0]!.pic;
  expect(py).toBeCloseTo(32 + (phone5.stageH - 32 - ph) / 2, 2);
});

it('onPicture 投影落在画布内，areaOriginRect 正确计算起点矩形与角度差', () => {
  const home = { size: [12, 2, 14] as [number, number, number], phone: { azimuth: 12, elevation: 56 } };
  const area: [number, number][] = [[0, 0], [6, 0], [6, 4], [3, 4], [3, 6], [0, 6]];
  const points = roomModel.onPicture(
    { size: home.size, wall: 0.1 },
    home.phone,
    400,
    300,
    area.map(([x, z]) => [x, 0, z]),
  );
  expect(points).toHaveLength(area.length);
  for (const [x, y] of points) {
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThanOrEqual(400);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThanOrEqual(300);
  }

  const room = { size: [4, 3, 5] as [number, number, number], phone: { azimuth: 40, elevation: 36 } };
  const angle = { azimuth: 12, elevation: 56 };
  const box = new DOMRect(100, 80, 400, 300);
  const result = areaOriginRect(home, room, box, points, angle);
  expect(result).toBeDefined();
  expect(result!.angle).toEqual({ turn: -28, tilt: 20 });
  expect(result!.rect.width).toBeGreaterThan(0);
  expect(result!.rect.height).toBeGreaterThan(0);

  const withoutAngle = areaOriginRect(home, room, box, points);
  expect(withoutAngle?.angle).toBeUndefined();
});

it('travelPose 在进入、返回和中途反向时角度连续', () => {
  const start = { turn: -28, tilt: 20, zoom: 1 };
  const end = { turn: 0, tilt: 0 };
  expect(roomModel.travelPose(start, end, 0, 0, 1)).toEqual(start);
  expect(roomModel.travelPose(start, end, 1, 0, 1)).toEqual({ turn: 0, tilt: 0, zoom: 1 });

  const backTarget = { turn: -28, tilt: 20 };
  const midBack = roomModel.travelPose({ turn: 0, tilt: 0, zoom: 1.5 }, backTarget, 0.5, 1, 0);
  expect(midBack.turn).toBeCloseTo(-14, 10);
  expect(midBack.tilt).toBeCloseTo(10, 10);
  expect(midBack.zoom).toBeCloseTo(1.25, 10);

  const reverseStart = roomModel.travelPose(midBack, end, 0.5, 0.5, 1);
  expect(reverseStart.turn).toBeCloseTo(midBack.turn, 10);
  expect(reverseStart.tilt).toBeCloseTo(midBack.tilt, 10);
  expect(roomModel.travelPose(midBack, end, 1, 0.5, 1)).toEqual({ turn: 0, tilt: 0, zoom: 1 });
});

it('全屋加载失败时消失且不变胶囊，回退到有人房间', async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  const connection = useConnectionStore();
  connection.setHaConnected(true);
  connection.markLiveSnapshot();

  const wholeLayoutMock = {
    layout: {
      room: 'whole_a',
      size: [12, 2, 14] as [number, number, number],
      phone: { azimuth: 12, elevation: 56 },
      devices: [{ alias: 'living_room.ceiling_light', at: [2, 1, 2] }],
      rooms: [{ id: 'living_room', area: [[0, 0], [4, 0], [4, 5], [0, 5]] as [number, number][] }],
    },
    url: '/whole_a.bin',
  };
  vi.spyOn(roomSource, 'wholeLayout').mockReturnValue(wholeLayoutMock);

  const fakeHeader: Header = {
    version: 2,
    size: [4, 3, 5],
    wall: 0.1,
    width: 4,
    L: 4,
    lay: { lamp: 3, pendant: 3 },
    max: Array(12).fill(1),
    lo: [0, 0, 0],
    span: 1,
    planes: [],
  } as unknown as Header;

  vi.spyOn(roomModel, 'loadRoom').mockImplementation(async (url) => {
    if (url === '/whole_a.bin') throw new Error('whole load failed');
    return { S: fakeHeader } as never;
  });
  vi.spyOn(roomModel, 'room').mockImplementation(() => ({
    prepare: vi.fn(async () => {}),
    set: vi.fn(),
    bind: vi.fn(),
    cover: vi.fn(),
    coarse: vi.fn(),
    hold: vi.fn(),
    isHeld: vi.fn(() => false),
    pose: vi.fn(),
    neutral: vi.fn(),
    redraw: vi.fn(),
    update: vi.fn(),
    dispose: vi.fn(),
  } as unknown as ReturnType<typeof roomModel.room>));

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
      alias: 'living_room.ceiling_light', name: '吸顶灯', room: 'living_room',
      available: true, pending: false, favorite: true, type: 'light', actions: ['toggle'],
      options: {}, on: false, brightness: null, color_modes: ['brightness'], rgb: null,
      color_temp_k: null, min_color_temp_k: null, max_color_temp_k: null, icon: null,
      last_changed: null, protect_power: false,
    },
    {
      alias: 'bedroom.bed_light', name: '床头灯', room: 'bedroom',
      available: true, pending: false, favorite: true, type: 'light', actions: ['toggle'],
      options: {}, on: true, brightness: 80, color_modes: ['brightness'], rgb: null,
      color_temp_k: null, min_color_temp_k: null, max_color_temp_k: null, icon: null,
      last_changed: null, protect_power: false,
    },
  ];
  const rooms = [
    { id: 'living_room', name: '客厅' },
    { id: 'bedroom', name: '主卧' },
  ];
  const roomPortals = [
    {
      id: 'living_room', name: '客厅', icon: null, activeCount: 0, occupied: false, totalControls: 1,
      temp: null, pm25: null, tint: null, hudDot: null, hudTint: null, hudStatus: null,
      has3d: true, isGarage: false,
    },
    {
      id: 'bedroom', name: '主卧', icon: null, activeCount: 1, occupied: true, totalControls: 1,
      temp: null, pm25: null, tint: null, hudDot: null, hudTint: null, hudStatus: '有人',
      has3d: true, isGarage: false,
    },
  ];

  const wrapper = mount(HomeRooms, {
    attachTo: main,
    props: { rooms, roomPortals, devices, confirmed: (d) => d.available, running: 1 },
    global: {
      plugins: [pinia],
      stubs: {
        RouterLink: { template: '<a :aria-label="$attrs[\'aria-label\']"><slot /></a>' },
      },
    },
  });

  try {
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(wrapper.find('.pills').exists()).toBe(false);
    expect(wrapper.get('.big-slot .hud-title').text()).toBe('主卧');
  } finally {
    wrapper.unmount();
    for (const id of ['whole_a', 'living_room', 'bedroom']) {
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
