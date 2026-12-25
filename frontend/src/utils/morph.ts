import { nextTick } from 'vue';
import { flight } from './flight';

// A lit device's card grows out of its dot and goes back into it, on the room page and on the wall panel.
type Spot = { x: number; y: number; scale: number; opacity: number };
const small = .14;
const out = 'cubic-bezier(0.22, 1, 0.36, 1)';
// A critically damped spring as keyframes, because `linear()` easing needs Safari 17.2.
const spring = Array.from({ length: 31 }, (_, i) => {
  const x = i / 30 * 7.6;
  return i === 30 ? 1 : 1 - (1 + x) * Math.exp(-x);
});
const fade = { duration: 140, easing: 'ease-out', fill: 'forwards' } as const;
// What leaves the page finishes its movement as a copy, because the other view takes its place at once.
let ghost: HTMLElement | undefined;
let ghostTimer: ReturnType<typeof setTimeout> | undefined;
let shrinking = new Map<string, HTMLElement>();
let turn = 0;

function clear() {
  clearTimeout(ghostTimer);
  ghostTimer = undefined;
  ghost?.remove();
  ghost = undefined;
  shrinking = new Map();
}

/** Stops any in-flight card/3D morph and removes its ghost copies immediately. */
export function cancelMorph() {
  turn++;
  clear();
}

function haunt(copies: HTMLElement[], ms: number) {
  clear();
  const layer = ghost = document.createElement('div');
  layer.inert = true;
  layer.setAttribute('aria-hidden', 'true');
  layer.append(...copies);
  for (const part of layer.querySelectorAll('[id]')) part.removeAttribute('id');
  for (const part of layer.querySelectorAll('[data-alias]')) part.removeAttribute('data-alias');
  ghostTimer = setTimeout(() => { if (ghost === layer) clear(); }, ms);
  return layer;
}
const centre = (r: DOMRect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const onScreen = (r: DOMRect) => r.width > 0 && r.bottom > 0 && r.top < innerHeight;
const opacityOf = (el: HTMLElement) => {
  const value = getComputedStyle(el).opacity;
  return value === '' ? '1' : value;
};

function dots(page: HTMLElement) {
  const found = new Map<string, Spot>();
  for (const dot of page.querySelectorAll<HTMLElement>('.room-stage:not(.loading) .marker.active')) {
    const alias = dot.dataset.alias;
    const r = dot.getBoundingClientRect();
    if (alias && dot.style.visibility !== 'hidden' && onScreen(r) && r.right > 0 && r.left < innerWidth) {
      found.set(alias, { ...centre(r), scale: small, opacity: 0 });
    }
  }
  return found;
}

/** Calls `swap` to show the other view and moves the cards of `page` between their places and their dots. */
export async function morph(page: HTMLElement, spatial: boolean, swap: () => void) {
  const ticket = ++turn;
  // The room appears because of this tap, not because of the last page change.
  flight.instant = false;
  flight.from = '';
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    clear();
    return swap();
  }
  if (spatial) return shrink(page, swap, () => ticket !== turn || !page.isConnected);

  const start = dots(page);
  for (const [alias, tile] of shrinking) {
    const r = tile.getBoundingClientRect();
    const scale = tile.offsetWidth ? r.width / tile.offsetWidth : 0;
    if (scale > 0 && Number.isFinite(scale)) {
      start.set(alias, { ...centre(r), scale, opacity: Number(opacityOf(tile)) });
    }
  }
  const stage = page.querySelector<HTMLElement>('.room-stage:not(.loading)')?.cloneNode(true) as HTMLElement | undefined;
  stage?.querySelectorAll('canvas, .sheet').forEach(part => part.remove());
  const layer = stage ? haunt([stage], 160) : undefined;
  if (!layer) clear();
  swap();
  if (stage && layer) {
    // The room itself fades in the flight overlay, so its dots have to be above that and outside the page.
    stage.style.zIndex = '21';
    document.body.append(layer);
    stage.animate?.([{ opacity: 1 }, { opacity: 0 }], fade);
  }
  await nextTick();
  if (ticket !== turn || !page.isConnected) {
    if (layer && ghost === layer) clear();
    return;
  }
  const parts = [...page.querySelectorAll('.tile-grid, .devices-grid, .scene-strip, .readings')];
  parts.flatMap(part => part.getAnimations?.() ?? []).forEach(animation => animation.cancel());
  const cards = [...page.querySelectorAll<HTMLElement>('.tile[data-alias]')].map(tile => ({ tile, r: tile.getBoundingClientRect() }));
  cards.filter(({ r }) => onScreen(r)).forEach(({ tile, r }, i) => {
    const from = start.get(tile.dataset.alias!);
    if (!from) {
      tile.animate?.([{ opacity: 0, transform: 'translate(0, 10px)' }, { opacity: 1, transform: 'none' }],
        { duration: 300, delay: 120 + Math.min(i, 8) * 14, easing: out, fill: 'backwards' });
      return;
    }
    const { x, y } = centre(r);
    tile.style.zIndex = '1';
    const move = tile.animate?.(spring.map(p => ({
      transform: `translate(${(from.x - x) * (1 - p)}px, ${(from.y - y) * (1 - p)}px) scale(${from.scale + (1 - from.scale) * p})`,
    })), 480);
    if (move) move.onfinish = move.oncancel = () => { tile.style.zIndex = ''; };
    else tile.style.zIndex = '';
    tile.animate?.([{ opacity: from.opacity }, { opacity: 1 }], { duration: 120, easing: 'ease-out' });
  });
  for (const part of page.querySelectorAll('.scene-strip, .readings'))
    part.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 80, easing: 'ease-out', fill: 'backwards' });
}

async function shrink(page: HTMLElement, swap: () => void, stale: () => boolean) {
  const parts = [...page.querySelectorAll<HTMLElement>('.room-content > section, .devices-grid')];
  const tiles = parts.flatMap(part => [...part.querySelectorAll<HTMLElement>('.tile[data-alias]')]);
  const now = tiles.map(tile => {
    const style = getComputedStyle(tile);
    return { transform: style.transform || 'none', opacity: style.opacity === '' ? '1' : style.opacity };
  });
  const partOpacity = parts.map(opacityOf);
  [...parts, ...tiles].flatMap(part => part.getAnimations?.() ?? []).forEach(animation => animation.cancel());
  const areas = parts.map(part => part.getBoundingClientRect()), places = tiles.map(tile => centre(tile.getBoundingClientRect()));
  const clones = parts.map((part, i) => {
    const copy = part.cloneNode(true) as HTMLElement, { x, y, width, height } = areas[i];
    copy.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${width}px;height:${height}px;margin:0;animation:none;pointer-events:none`;
    return copy;
  });
  const copies = clones.flatMap(copy => [...copy.querySelectorAll<HTMLElement>('.tile[data-alias]')]);
  const layer = clones.length ? haunt(clones, 420) : undefined;
  if (layer) {
    layer.style.cssText = 'position:fixed;inset:0;z-index:2;pointer-events:none';
    copies.forEach((tile, i) => shrinking.set(tiles[i].dataset.alias!, tile));
  } else {
    clear();
  }
  swap();
  if (layer) page.append(layer);
  await nextTick();
  if (stale()) {
    if (layer && ghost === layer) clear();
    return;
  }
  const targets = dots(page);
  for (const part of page.querySelectorAll('.room-stage > .other, .room-stage > .room-dock'))
    part.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 110, easing: out, fill: 'backwards' });
  clones.forEach((part, i) => {
    if (!part.querySelector('.tile')) part.animate?.([{ opacity: partOpacity[i] }, { opacity: 0 }], fade);
  });
  copies.forEach((tile, i) => {
    const to = targets.get(tiles[i].dataset.alias!), { transform, opacity } = now[i];
    if (!to) {
      tile.animate?.([{ transform, opacity }, { transform, opacity: 0 }], fade);
      return;
    }
    tile.style.zIndex = '1';
    tile.animate?.([{ transform }, { transform: `translate(${to.x - places[i].x}px, ${to.y - places[i].y}px) scale(${small})` }],
      { duration: 340, easing: 'cubic-bezier(.45, 0, .25, 1)', fill: 'forwards' });
    tile.animate?.([{ opacity }, { opacity, offset: .7 }, { opacity: 0 }], { duration: 340, fill: 'forwards' });
  });
}
