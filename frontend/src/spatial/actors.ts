import { calm, flight } from '@/utils/flight';
import type { Layout, ProjectedMarker } from '@/utils/room3d';
import { monitorCanvas } from '@/composables/useSpatialCanvas';
import type { RoomData } from './roomFile';
import { loadRoom, room } from './room';

type Stage = ReturnType<typeof room>;
type Light = Parameters<Stage['update']>[0];
type Owner = { interrupt?: () => void; discarded?: () => void; light: () => Light; failed: (persist: boolean) => void };
export interface Actor {
  id: string;
  canvas: HTMLCanvasElement;
  stage: Stage;
  data: RoomData;
  slot?: HTMLElement;
  home?: Owner;
  guest?: Owner;
  lent: boolean;
  bounds: () => DOMRect;
  project?: (m: ProjectedMarker[]) => void;
  discarded?: boolean;
  cover: () => void;
}
const actors = new Map<string, Actor>();
const pending = new Map<string, Promise<Actor>>();
const key = (id: string, wall: boolean) => JSON.stringify([id, wall]);
export const overlay = document.createElement('div');
overlay.className = 'flight-overlay';
overlay.setAttribute('aria-hidden', 'true');
document.body.append(overlay);

export const getActor = (id: string, wall = false) => actors.get(key(id, wall));

export function makeActor(id: string, source: { url: string; layout: Layout }, host: HTMLElement, wall: boolean, light: (data: RoomData) => Light) {
  const name = key(id, wall);
  const existing = actors.get(name);
  if (existing) return Promise.resolve(existing);
  const loading = pending.get(name);
  if (loading) return loading;
  const task = create().finally(() => pending.delete(name));
  pending.set(name, task);
  return task;

  async function create() {
    const data = await loadRoom(source.url, new AbortController().signal);
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    const bounds = () => new DOMRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    const stage = room(canvas, wall, bounds);
    canvas.style.visibility = 'hidden';
    host.append(canvas);
    const actor: Actor = { id, canvas, stage, data, lent: false, bounds, cover: () => monitor.cover() };
    const owner = () => actor.lent ? actor.guest : actor.home;
    function discard() {
      if (actor.discarded) return;
      actors.delete(name);
      actor.discarded = true;
      if (moving === actor) clearFlight();
      canvas.remove();
      monitor.disconnect();
      actor.home?.discarded?.();
    }
    function fail(persist: boolean) {
      discard();
      owner()?.failed(persist);
    }
    function visible() {
      if (!canvas.isConnected || document.hidden) return false;
      const r = canvas.getBoundingClientRect();
      return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
    }
    async function restore() {
      if (!visible() || !owner()) return discard();
      try {
        actor.stage = room(canvas, wall, actor.bounds, actor.project);
        actor.stage.set(data, source.layout, owner()!.light());
        monitor.cover();
        await actor.stage.prepare();
      } catch {
        fail(false);
        actor.stage.dispose();
      }
    }
    function lost() {
      actor.stage.dispose();
      actor.guest?.interrupt?.();
      if (moving === actor && actor.lent) {
        clearFlight();
        actor.lent = false;
        actor.guest = undefined;
        actor.project = undefined;
        if (actor.slot) actor.slot.append(canvas);
        else canvas.remove();
        actor.bounds = bounds;
      }
    }
    const monitor = monitorCanvas(canvas, () => actor.stage, lost, restore, fail, visible, discard);
    try {
      stage.set(data, source.layout, light(data));
      monitor.cover();
      await stage.prepare();
      if (actor.discarded) throw new Error('Room canvas lost');
      canvas.style.visibility = '';
      actors.set(name, actor);
      return actor;
    } catch (error) {
      discard();
      stage.dispose();
      throw error;
    }
  }
}

export function moveSlot(actor: Actor, slot: HTMLElement, home: Owner) {
  actor.home = home;
  actor.slot = slot;
  if (actor.lent || actor.discarded) return;
  const { canvas, stage } = actor;
  canvas.getAnimations?.().forEach(animation => animation.cancel());
  canvas.style.cssText = '';
  stage.bind(actor.bounds = () => new DOMRect(0, 0, canvas.clientWidth, canvas.clientHeight));
  stage.neutral();
  stage.coarse(false);
  if (canvas.parentElement !== slot) slot.append(canvas);
  actor.cover();
}

export function lend(actor: Actor, host: HTMLElement, bounds: () => DOMRect, project: (m: ProjectedMarker[]) => void, guest: Owner) {
  actor.lent = true;
  actor.guest = guest;
  actor.stage.hold(false);
  // A room that turns back half way is still here. It keeps moving until the pan takes it over.
  if (actor.canvas.parentElement !== host) {
    const seen = Number(getComputedStyle(actor.canvas).opacity || 1);
    actor.canvas.getAnimations?.().forEach(animation => animation.cancel());
    actor.canvas.style.cssText = '';
    host.append(actor.canvas);
    if (seen < 1) {
      actor.canvas.animate?.([{ opacity: seen }, { opacity: 1 }], { duration: 140 * (1 - seen), easing: 'ease-out' });
    }
  }
  actor.stage.bind(actor.bounds = bounds, actor.project = project);
  actor.cover();
  actor.stage.update(guest.light(), true);
}

export function rest(actor: Actor) {
  actor.lent = false;
  actor.guest = undefined;
  actor.project = undefined;
  if (actor.discarded) return;
  const { canvas, stage, slot } = actor;
  stage.hold(false);
  canvas.getAnimations?.().forEach(animation => animation.cancel());
  canvas.style.cssText = '';
  stage.bind(actor.bounds = () => new DOMRect(0, 0, canvas.clientWidth, canvas.clientHeight));
  stage.neutral();
  stage.coarse(false);
  if (slot) slot.append(canvas);
  else canvas.remove();
  actor.cover();
  if (slot?.isConnected) {
    if (actor.home) stage.update(actor.home.light(), true);
    stage.redraw();
  } else {
    canvas.width = canvas.height = 1;
  }
}

// Keep the measured cell through a reversal. The overlay itself always fills the viewport.
let moving: Actor | undefined;
let departure: DOMRect | undefined;
function clearFlight() {
  moving = undefined;
  departure = undefined;
  flight.land = flight.cancel = undefined;
}
function track(actor: Actor) {
  moving = actor;
  flight.cancel = () => {
    clearFlight();
    rest(actor);
  };
}
flight.lift = id => {
  const actor = getActor(id);
  if (moving && actor !== moving) flight.cancel?.();
  if (!actor || moving === actor || !actor.canvas.dataset.frames || !actor.canvas.isConnected) return;
  actor.stage.hold(false);
  track(actor);
  const area = flight.area?.(id);
  const c = departure = area?.rect ?? actor.canvas.getBoundingClientRect();
  actor.slot?.closest('.pic')?.getAnimations?.().forEach(animation => animation.cancel());
  actor.slot?.closest<HTMLElement>('.cell')?.style.removeProperty('z-index');
  actor.slot?.closest<HTMLElement>('.big-slot, .small-slot')?.style.removeProperty('z-index');
  actor.canvas.style.cssText = `inset:auto;left:${c.left}px;top:${c.top}px;width:${c.width}px;height:${c.height}px`;
  overlay.append(actor.canvas);
  if (area?.angle) actor.stage.pose(area.angle.turn, area.angle.tilt);
  if (area) actor.canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
};

export function takeoff(actor: Actor) {
  if (moving !== actor) return;
  const rect = departure;
  clearFlight();
  return rect;
}

export function leaveRoom(actor: Actor, area: DOMRect) {
  if (actor.discarded || calm()) return rest(actor);
  const { canvas, stage } = actor;
  canvas.getAnimations?.().forEach(animation => animation.cancel());
  overlay.append(canvas);
  stage.bind(actor.bounds = () => area);
  actor.project = undefined;
  track(actor);
  const finish = () => {
    if (moving === actor) flight.cancel?.();
  };
  function fade(then?: () => void) {
    if (!canvas.animate) return finish();
    const anim = canvas.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-out', fill: 'forwards' });
    anim.onfinish = () => {
      if (moving !== actor) return;
      finish();
      if (actor.slot?.isConnected && !actor.lent && !actor.discarded) then?.();
    };
  }
  if (!flight.pair || flight.to !== 'home' || !actor.slot) return fade();
  flight.room = actor.id;
  flight.land = () => {
    flight.land = undefined;
    const area = actor.slot?.isConnected ? flight.area?.(actor.id) : undefined;
    const rect = area?.rect ?? (actor.slot?.isConnected ? actor.slot.getBoundingClientRect() : undefined);
    if (!rect?.width) {
      fade();
      return false;
    }
    departure = rect;
    if (actor.home) stage.update(actor.home.light(), true);
    if (area) {
      stage.travel(
        rect,
        0,
        () => {},
        () => fade(() => canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' })),
        area.angle,
      );
    } else {
      stage.travel(rect, 0, finish);
    }
    return true;
  };
}
