import type { RouteLocationNormalized } from 'vue-router';

export function opensDeviceDrawer(to: Pick<RouteLocationNormalized, 'name'>, from: RouteLocationNormalized): boolean {
  return to.name === 'device' && (from.name === 'home' || from.name === 'room' || from.name === 'insights')
    && (from.query.kiosk === '1' || window.matchMedia('(min-width: 960px)').matches);
}
