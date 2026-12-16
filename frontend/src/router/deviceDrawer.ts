import type { RouteLocationNormalized } from 'vue-router';

export function opensDeviceDrawer(to: RouteLocationNormalized, from: RouteLocationNormalized): boolean {
  return to.name === 'device' && (from.name === 'home' || from.name === 'room' || from.name === 'insights')
    && window.matchMedia('(min-width: 960px)').matches;
}
