import { nextTick } from 'vue';
import { panCurve, panDirection, roomPan } from '@/spatial/pan';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flight } from '@/utils/flight';
import { getActor, leaveRoom, lend, makeActor, overlay, rest, takeoff } from '@/spatial/actors';
import * as model from '@/spatial/room';
import type { Layout } from '@/utils/room3d';

const source = { url: 'room.bin', layout: {} as Layout };
const light = () => ({} as ReturnType<typeof import('@/utils/room3d').lighting>);
const host = document.createElement('div');
const make = (id: string, wall = false) => makeActor(id, source, host, wall, light);

beforeEach(() => {
  setActivePinia(createPinia());
  document.body.append(host);
  vi.spyOn(model, 'loadRoom').mockResolvedValue({} as never);
  vi.spyOn(model, 'room').mockImplementation(() => ({
    prepare: vi.fn(async () => {}), set: vi.fn(), bind: vi.fn(), cover: vi.fn(),
    coarse: vi.fn(), hold: vi.fn(), isHeld: vi.fn(() => false), pose: vi.fn(), neutral: vi.fn(), redraw: vi.fn(), update: vi.fn(), dispose: vi.fn(),
  } as unknown as ReturnType<typeof model.room>));
});
afterEach(() => {
  host.remove();
  host.replaceChildren();
  vi.restoreAllMocks();
});

it('shares the pending build and keeps the wall renderer separate', async () => {
  const first = make('shared');
  expect(make('shared')).toBe(first);
  const actor = await first;
  expect(await make('shared')).toBe(actor);
  expect(model.loadRoom).toHaveBeenCalledTimes(1);
  expect(model.room).toHaveBeenCalledTimes(1);
  expect(actor.stage.prepare).toHaveBeenCalledTimes(1);
  expect(await make('shared', true)).not.toBe(actor);
});

it('drops a failed compilation and retries with a fresh canvas', async () => {
  vi.mocked(model.room).mockReturnValueOnce({
    set: vi.fn(), cover: vi.fn(), dispose: vi.fn(), prepare: vi.fn().mockRejectedValue(new Error('compile')),
  } as unknown as ReturnType<typeof model.room>);
  await expect(make('retry')).rejects.toThrow('compile');
  expect(host.childElementCount).toBe(0);
  expect(getActor('retry')).toBeUndefined();
  expect((await make('retry')).canvas.parentElement).toBe(host);
});

it('moves the same node, parks at 1×1 and ignores a parked context loss', async () => {
  const actor = await make('park');
  const slot = actor.slot = document.createElement('div');
  host.append(slot);
  const failed = vi.fn();
  actor.home = { light, failed };
  rest(actor);
  expect(actor.canvas.parentElement).toBe(slot);
  lend(actor, host, () => new DOMRect(), vi.fn(), { light, failed });
  expect(actor.canvas.parentElement).toBe(host);
  rest(actor);
  expect(actor.canvas.parentElement).toBe(slot);
  actor.slot = undefined;
  rest(actor);
  expect(actor.canvas.isConnected).toBe(false);
  expect([actor.canvas.width, actor.canvas.height]).toEqual([1, 1]);
  actor.canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(getActor('park')).toBeUndefined();
  expect(failed).not.toHaveBeenCalled();
  const fresh = await make('park');
  fresh.home = { light, failed };
  vi.spyOn(fresh.canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
  fresh.canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(failed).not.toHaveBeenCalled();
  fresh.canvas.dispatchEvent(new Event('webglcontextrestored'));
  fresh.canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(failed).toHaveBeenCalledWith(true);
});

it('preserves progress and velocity when reversing twice', () => {
  let p = 0, v = 0;
  for (const goal of [1, 0, 1] as const) {
    const curve = model.travelSpring(p, v, goal);
    expect(goal + curve.position(0)).toBeCloseTo(p, 12);
    expect(curve.velocity(0)).toBeCloseTo(v, 12);
    p = goal + curve.position(140);
    v = curve.velocity(140);
    expect(Math.sign(v)).toBe(goal ? 1 : -1);
  }
});

it('reuses the landing rect on reversal and settles the old room before lifting another', async () => {
  const first = await make('first');
  const second = await make('second');
  const bounds = new DOMRect(10, 20, 120, 90);
  for (const actor of [first, second]) {
    actor.slot = document.createElement('div');
    host.append(actor.slot);
    actor.canvas.dataset.frames = '2';
    vi.spyOn(actor.canvas, 'getBoundingClientRect').mockReturnValue(bounds);
    vi.spyOn(actor.slot, 'getBoundingClientRect').mockReturnValue(bounds);
    rest(actor);
  }
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  flight.pair = true;
  flight.to = 'home';
  try {
    flight.lift!('first');
    expect(first.canvas.parentElement).toBe(overlay);
    expect(takeoff(first)).toBe(bounds);
    lend(first, host, () => bounds, vi.fn(), { light, failed: vi.fn() });
    first.stage.travel = vi.fn();
    leaveRoom(first, bounds);
    expect(flight.land!()).toBe(true);
    expect(first.stage.travel).toHaveBeenCalledWith(bounds, 0, expect.any(Function));
    flight.lift!('first');
    expect(takeoff(first)).toBe(bounds);
    leaveRoom(first, bounds);
    flight.land!();
    flight.lift!('second');
    expect(first.canvas.parentElement).toBe(first.slot);
    expect(second.canvas.parentElement).toBe(overlay);
    flight.cancel!();
    expect(overlay.childElementCount).toBe(0);
    expect(second.canvas.parentElement).toBe(second.slot);
  } finally {
    flight.cancel?.();
    flight.pair = false;
    flight.room = flight.to = '';
    flight.area = undefined;
    vi.unstubAllGlobals();
  }
});

it('uses whole-house area rect and angle for enter pose and return travel', async () => {
  const room = await make('area-room');
  const slot = room.slot = document.createElement('div');
  host.append(slot);
  room.canvas.dataset.frames = '2';
  const tileRect = new DOMRect(10, 20, 120, 90);
  const areaRect = new DOMRect(200, 150, 90, 70);
  const angle = { turn: -24, tilt: 18 };
  vi.spyOn(room.canvas, 'getBoundingClientRect').mockReturnValue(tileRect);
  vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue(tileRect);
  rest(room);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  flight.pair = true;
  flight.to = 'home';
  flight.area = (id) => id === 'area-room' ? { rect: areaRect, angle } : undefined;
  try {
    flight.lift!('area-room');
    expect(room.stage.pose).toHaveBeenCalledWith(-24, 18);
    expect(takeoff(room)).toBe(areaRect);
    lend(room, host, () => tileRect, vi.fn(), { light, failed: vi.fn() });
    room.stage.travel = vi.fn();
    leaveRoom(room, tileRect);
    expect(flight.land!()).toBe(true);
    expect(room.stage.travel).toHaveBeenCalledWith(areaRect, 0, expect.any(Function), expect.any(Function), angle);
  } finally {
    flight.cancel?.();
    flight.pair = false;
    flight.room = flight.to = '';
    flight.area = undefined;
    vi.unstubAllGlobals();
  }
});

it('resumes the enter fade-in from computed opacity after lift, takeoff, and lend', async () => {
  const room = await make('fade-room');
  const slot = room.slot = document.createElement('div');
  host.append(slot);
  room.canvas.dataset.frames = '2';
  const tileRect = new DOMRect(10, 20, 120, 90);
  const areaRect = new DOMRect(200, 150, 90, 70);
  const angle = { turn: -24, tilt: 18 };
  vi.spyOn(room.canvas, 'getBoundingClientRect').mockReturnValue(tileRect);
  vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue(tileRect);
  rest(room);

  let currentOpacity = '0.35';
  const cancel = vi.fn(() => {
    currentOpacity = '1';
  });
  const animate = vi.fn(() => ({ cancel } as unknown as Animation));
  room.canvas.animate = animate;
  room.canvas.getAnimations = () => [{ cancel } as unknown as Animation];
  vi.spyOn(globalThis, 'getComputedStyle').mockImplementation(
    () => ({ opacity: currentOpacity } as CSSStyleDeclaration),
  );
  flight.area = (id) => id === 'fade-room' ? { rect: areaRect, angle } : undefined;
  try {
    flight.lift!('fade-room');
    expect(animate).toHaveBeenCalledWith([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
    animate.mockClear();

    expect(takeoff(room)).toBe(areaRect);
    lend(room, host, () => tileRect, vi.fn(), { light, failed: vi.fn() });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate).toHaveBeenCalledWith(
      [{ opacity: 0.35 }, { opacity: 1 }],
      { duration: expect.closeTo(140 * 0.65, 5), easing: 'ease-out' },
    );

    rest(room);
    currentOpacity = '1';
    animate.mockClear();
    lend(room, host, () => tileRect, vi.fn(), { light, failed: vi.fn() });
    expect(animate).not.toHaveBeenCalled();
  } finally {
    flight.cancel?.();
    flight.area = undefined;
  }
});

it('pans left towards later rooms in home order', () => {
  const rooms = [{ id: 'z' }, { id: 'a' }, { id: 'b' }];
  expect(panDirection(rooms, 'z', 'b')).toBe(1);
  expect(panDirection(rooms, 'a', 'z')).toBe(-1);
});

it('retains position and velocity across repeated pan reversals', () => {
  let state = { x: 0, velocity: 0 };
  for (const goal of [-390, 0, 390, 0]) {
    const at = panCurve(state.x, state.velocity, goal);
    expect(at(0).x).toBeCloseTo(state.x, 10);
    expect(at(0).velocity).toBeCloseTo(state.velocity, 10);
    state = at(135);
    expect(Math.abs(state.velocity)).toBeGreaterThan(0);
    expect(at(560)).toEqual({ x: goal, velocity: 0 });
  }
});

it('releases a pre-tick outgoing room when another switch or unmount interrupts pan', async () => {
  const first = await make('pan-a');
  const second = await make('pan-b');
  const third = await make('pan-c');
  for (const actor of [first, second, third]) {
    actor.stage.angles = vi.fn(() => ({ turn: 0, goal: 0, tilt: 0, minTurn: -28, maxTurn: 50, minTilt: -24, maxTilt: 28 }));
    actor.stage.swing = vi.fn();
    actor.canvas.animate = vi.fn(() => ({ currentTime: 0, cancel: vi.fn(), onfinish: null } as unknown as Animation));
    lend(actor, host, () => new DOMRect(0, 0, 390, 844), vi.fn(), { light, failed: vi.fn() });
  }
  const motion = roomPan();
  let ticket = 1;
  const firstPan = motion.pan(first, second, 1, () => ticket !== 1, vi.fn());
  ticket = 2;
  const secondPan = motion.pan(second, third, 1, () => ticket !== 2, vi.fn());
  await nextTick();
  await Promise.all([firstPan, secondPan]);
  expect(first.lent).toBe(false);
  expect(first.canvas.isConnected).toBe(false);

  // Interrupt before nextTick via clear (unmount).
  lend(first, host, () => new DOMRect(0, 0, 390, 844), vi.fn(), { light, failed: vi.fn() });
  ticket = 3;
  const aborted = motion.pan(third, first, -1, () => ticket !== 3, vi.fn());
  ticket = 4;
  motion.clear(first);
  await nextTick();
  await aborted;
  expect(third.lent).toBe(false);
  expect(third.canvas.isConnected).toBe(false);
});
