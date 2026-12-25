import { nextTick } from 'vue';
import { rest, type Actor } from './actors';
import { solveSpring } from './motion';

const duration = 560;
export function panDirection(rooms: readonly { id: string }[], from: string, to: string) {
  const index = (id: string) => rooms.findIndex(room => room.id === id);
  return index(to) > index(from) ? 1 : -1;
}

export function panCurve(x: number, velocity: number, goal: number) {
  const spring = solveSpring(.46, 1, x - goal, velocity);
  return (ms: number) => ms >= duration ? { x: goal, velocity: 0 } :
    { x: goal + spring.position(ms), velocity: spring.velocity(ms) };
}

/** A straight fade between two moments, constant before and after. */
export function panFade(from: number, to: number, start: number, end: number) {
  return (ms: number) => from + (to - from) * Math.min(1, Math.max(0, (ms - start) / (end - start)));
}

type Move = { slide?: Animation; curve: ReturnType<typeof panCurve>; alpha: ReturnType<typeof panFade>; retiring?: boolean };

export function roomPan() {
  const moves = new Map<Actor, Move>();
  const parked = new Set<Actor>();
  let current: Actor | undefined;
  function stop(actor: Actor) {
    const move = moves.get(actor);
    if (!move) return;
    // While a task runs, `currentTime` stands still but the compositor keeps moving the picture.
    // Go on from the place where it will be when this task is painted.
    const now = performance.now();
    const ms = Number(move.slide?.currentTime ?? 0) + now - Number(document.timeline?.currentTime ?? now);
    moves.delete(actor);
    move.slide?.cancel();
    return { ...move.curve(ms), alpha: move.alpha(ms) };
  }
  function release(actor: Actor) {
    parked.delete(actor);
    stop(actor);
    rest(actor);
  }
  function run(actor: Actor, ms: number, curve: Move['curve'], alpha: Move['alpha'], done: () => void) {
    const steps = Math.ceil(ms / 8);
    const slide = actor.canvas.animate(Array.from({ length: steps + 1 }, (_, i) => {
      const at = i / steps * ms;
      return { translate: curve(at).x + 'px 0', opacity: alpha(at) };
    }), { duration: ms, fill: 'both' });
    const move: Move = { slide, curve, alpha };
    slide.onfinish = () => { if (moves.get(actor) === move) done(); };
    moves.set(actor, move);
    return move;
  }
  /** Fades out where the room is on its way, or where it stands. */
  function retire(actor: Actor, ms: number) {
    parked.delete(actor);
    if (moves.get(actor)?.retiring) return;
    const from = stop(actor) ?? { x: 0, velocity: 0, alpha: 1 };
    run(actor, ms, panCurve(from.x, from.velocity, from.x), panFade(from.alpha, 0, 0, ms), () => release(actor)).retiring = true;
  }
  async function pan(last: Actor, next: Actor, side: number, stale: () => boolean, sharpen: () => void) {
    const distance = side * Math.min(innerWidth, 860), wide = innerWidth > 960;
    current = next;
    if (!moves.has(last)) parked.add(last);
    last.stage.swing(last.stage.angles().turn, side * 12);
    next.stage.coarse(true);
    next.stage.swing(moves.has(next) ? next.stage.angles().turn : -side * 12);
    next.stage.redraw();
    // Rooms that are still moving keep going until the drawing and the page update are done.
    await nextTick();
    if (stale()) {
      if (parked.delete(last) && last !== current && !moves.has(last)) release(last);
      return;
    }
    parked.delete(last);
    parked.delete(next);
    for (const other of parked) retire(other, 120);
    for (const other of moves.keys()) if (other !== last && other !== next) retire(other, 120);
    const out = stop(last) ?? { x: 0, velocity: 0, alpha: 1 };
    const back = stop(next) ?? { x: distance, velocity: 0, alpha: wide ? 0 : 1 };
    run(last, duration, panCurve(out.x, out.velocity, -distance),
      panFade(out.alpha, wide ? 0 : out.alpha, 0, .4 * duration), () => release(last));
    run(next, duration, panCurve(back.x, back.velocity, 0),
      panFade(back.alpha, 1, .08 * duration, .5 * duration), () => { stop(next); sharpen(); });
  }
  function clear(keep?: Actor) {
    current = undefined;
    if (keep) {
      parked.delete(keep);
      stop(keep);
    }
    for (const other of parked) release(other);
    for (const other of moves.keys()) release(other);
  }
  return { stop, retire, pan, clear };
}
