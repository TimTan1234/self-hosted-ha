import { onUnmounted } from 'vue';
import { useRouter, type RouteLocationNormalized } from 'vue-router';
import { opensDeviceDrawer } from '@/router/deviceDrawer';
import { swipe } from '@/router/swipe';

export const flight = {
  room: '', spatial: false, pair: false, instant: false, from: '', to: '',
  lift: undefined as ((id: string) => void) | undefined,
  cancel: undefined as (() => void) | undefined,
  land: undefined as (() => boolean) | undefined,
  // The place of a room inside the picture of the whole home, while that is the large one.
  area: undefined as ((id: string) => { rect: DOMRect; angle?: { turn: number; tilt: number } } | undefined) | undefined,
};
export const calm = () => flight.instant || matchMedia('(prefers-reduced-motion: reduce)').matches;
const out = 'cubic-bezier(0.22, 1, 0.36, 1)';

export function usePageMotion(firstRoom: () => string, spatial: () => boolean, garage: () => string | undefined) {
  const parks = (route: RouteLocationNormalized) => route.name === 'room' && String(route.params.id || firstRoom()) === garage();
  const remove = useRouter().afterEach((to, from, failure) => {
    const instant = swipe.native;
    swipe.native = false;
    if (failure || opensDeviceDrawer(to, from)) return;
    flight.instant = instant;
    flight.spatial = spatial();
    flight.from = String(from.name);
    flight.to = String(to.name);
    flight.pair = (from.name === 'room' && to.name === 'home') || (to.name === 'room' && (from.name === 'home' || from.name === 'room' && parks(from) !== parks(to)));
    if (to.name === 'room') flight.room = String(to.params.id || firstRoom());
    if (to.name === 'home' || !flight.pair || calm() || !flight.spatial) flight.cancel?.();
  });
  onUnmounted(() => {
    remove();
    flight.cancel?.();
  });
  return { onBeforeLeave: pageBeforeLeave, onLeave: pageLeave, onEnter: pageEnter, onAfterLeave: settle, onLeaveCancelled: settle };
}

function around(el: HTMLElement) {
  const models = el.querySelector<HTMLElement>('.models');
  const cell = models?.querySelector(`[data-room="${CSS.escape(flight.room)}"]`)?.closest<HTMLElement>('.cell');
  const area = flight.area?.(flight.room)?.rect, frame = models?.getBoundingClientRect();
  if (models && area && frame) {
    models.style.transformOrigin = area.x + area.width / 2 - frame.x + 'px ' + (area.y + area.height / 2 - frame.y) + 'px';
    return models;
  }
  if (!models || !cell) return;
  models.style.transformOrigin = cell.offsetLeft + cell.offsetWidth / 2 + 'px ' + (cell.offsetTop + cell.offsetHeight / 2) + 'px';
  return models;
}

const leaving = new WeakMap<HTMLElement, Animation[]>();
function settle(el: Element) {
  if (!(el instanceof HTMLElement) || !leaving.has(el)) return;
  leaving.get(el)?.forEach(animation => animation.cancel());
  leaving.delete(el);
  el.inert = false;
  el.removeAttribute('aria-hidden');
  for (const key of ['position', 'left', 'top', 'width', 'height', 'overflow', 'z-index']) el.style.removeProperty(key);
}

const entering = new WeakMap<HTMLElement, Animation[]>();
function pageBeforeLeave(el: Element) {
  if (!(el instanceof HTMLElement)) return;
  entering.get(el)?.forEach(animation => animation.cancel());
  if (entering.has(el)) el.style.removeProperty('overflow');
  if (!flight.pair || calm()) return;
  if (flight.spatial && el.matches('.home-page')) flight.lift?.(flight.room);
  const r = el.getBoundingClientRect();
  el.inert = true;
  el.setAttribute('aria-hidden', 'true');
  Object.assign(el.style, { position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', overflow: 'clip' });
  // Above the flying model, below the tab bar: the dots and the header fade out with their page.
  if (el.matches('.room-page')) el.style.zIndex = '21';
}
function pageLeave(el: Element, done: () => void) {
  if (!(el instanceof HTMLElement) || !el.inert) return done();
  const scale = el.matches('.home-page') ? around(el)?.animate([{ scale: 1 }, { scale: 1.12 }],
    { duration: 140, easing: 'cubic-bezier(.4, 0, .7, .6)' }) : undefined;
  const fade = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: 'ease-out', fill: 'forwards' });
  leaving.set(el, scale ? [scale, fade] : [fade]);
  fade.onfinish = () => done();
}
function pageEnter(el: Element, done: () => void) {
  done();
  if (!flight.pair || calm() || !(el instanceof HTMLElement)) return;
  const animations: Animation[] = [];
  entering.set(el, animations);
  if (el.matches('.home-page')) {
    // Vue Router restores scroll after the component update, before the next paint.
    requestAnimationFrame(() => {
      if (!el.isConnected || el.inert || flight.to !== 'home' || entering.get(el) !== animations) return;
      const flying = flight.land?.();
      el.style.overflow = 'clip';
      const fade = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 60, easing: out, fill: 'backwards' });
      const scale = flying && around(el)?.animate([{ scale: 1.12 }, { scale: 1 }], { duration: 440, easing: out });
      animations.push(fade);
      if (scale) animations.push(scale);
      (scale || fade).onfinish = () => el.style.removeProperty('overflow');
    });
  } else if (el.matches('.room-page')) {
    const start = performance.now(), parts = new Set<Element>();
    const appear = () => {
      if (el.inert) return;
      const delay = Math.max(0, 110 - (performance.now() - start));
      for (const part of el.querySelectorAll('header, .room-dock:not(.controls), .other, .room-content > :is(.scene-strip, .tile-grid, .readings)')) {
        if (parts.has(part)) continue;
        parts.add(part);
        animations.push(part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay, easing: out, fill: 'backwards' }));
      }
    };
    // The 3D stage with its buttons mounts a moment after the page.
    const late = new MutationObserver(appear);
    late.observe(el, { childList: true, subtree: true });
    setTimeout(() => late.disconnect(), 310);
    appear();
  }
}
