import { glowChannel } from './glow';
export { roomLayout, wholeLayout } from './roomSource';
import type { Device } from '@/api/types';
import type { Header } from '@/spatial/roomFile';
import { lampColor } from '@/components/tiles/tileState';
import { kelvinToRgb } from './colorTemp';
import { isControllableActive } from './deviceMeta';

export interface Point {
  air?: { at: number[]; width: number; to: number[] };
  fan?: boolean;
  markerOffset?: [number, number];
  alias: string; at: number[]; layers?: Record<string, number>;
  kelvin?: number; level?: number; tint?: number[]; tap?: boolean; morph?: string; show?: string;
}
interface Angle { azimuth: number; elevation: number }
export interface RoomArea { id: string; area: [number, number][]; angle?: Angle }
export interface Layout { size: [number, number, number]; room: string; night?: [number, number, number]; wall?: Angle; phone: Angle; devices: Point[]; rooms?: RoomArea[] }
export function canTap(d: Device, point: Point) {
  return !d.protect_power && (d.type === 'light' || d.type === 'fan' || (d.type === 'switch' && point.tap === true));
}
export function daylight(date: Date) {
  const minutes = date.getHours() * 60 + date.getMinutes();
  const t = Math.max(0, Math.min(1, (minutes - 390) / 60, (1170 - minutes) / 60));
  return t * t * (3 - 2 * t);
}
export function pointColor(d: Device, p: Point) {
  return 'brightness' in d && (d.rgb || d.color_temp_k || !p.kelvin) ? lampColor(d) : kelvinToRgb(p.kelvin);
}
export function lamp(d: Device, p: Point, preview?: number) {
  if (!d.available || !(preview != null ? preview > 0 : isControllableActive(d))) return [0,0,0];
  const level = preview ?? ('brightness' in d ? d.brightness : null) ?? p.level ?? 100;
  const gain = .08 + .92 * level / 100;
  if (p.tint) return p.tint.map(x => x * gain);
  const { r,g,b } = pointColor(d,p);
  const c = [r,g,b].map(x => (x / 255) ** 2.2);
  const lum = c[0]*.3 + c[1]*.59 + c[2]*.11;
  if (!lum) return [0,0,0];
  const rgb = 'rgb' in d && d.rgb;
  const m = rgb ? Math.max(lum, .28 * Math.max(...c)) : lum;
  return c.map(x => gain * (rgb ? x / m : .58 * x / m + .42));
}

export function lighting(s: Header, layout: Layout, devices: Device[], day: number, dark = false, preview?: { alias: string; value: number }) {
  const mix = (a: number[], b: number[]) => a.map((x,i) => x + (b[i]-x)*day);
  const k = Array.from({ length: 16 }, () => [0,0,0]);
  k[0] = mix([.50,.66,1.12], [1.02,1,.97]).map(x => x * (.075 + 1.105*day));
  k[1] = mix([.42,.62,1.25], [.86,.97,1.12]).map(x => x * (.4 + 3.8*day));
  if (layout.night) {
    k[0] = mix(layout.night, [1.02,1,.97].map(x => x * 1.18));
    k[1] = [.86,.97,1.12].map(x => x * 4.2 * day);
  }
  k[2] = [1.12,.98,.78].map(x => x * day);
  const ambient = dark ? 1 - .65 * day : 1;
  for (let i = 0; i < 3; i++) k[i] = k[i].map(x => x * ambient);
  let t = 0, fan = 0;
  for (const p of layout.devices) {
    const d = devices.find(d => d.alias === p.alias);
    if (!d) continue;
    if (p.fan && 'on' in d && d.available && d.on) fan = 1;
    const level = preview?.alias === p.alias ? preview.value : undefined;
    if (p.morph && p.morph === s.morph && 'position' in d) t = 1 - (level ?? d.position ?? (d.state === 'closed' ? 0 : 100))/100;
    if (!p.layers) continue;
    const color = lamp(d,p,level);
    for (const [name, gain] of Object.entries(p.layers)) {
      const channel = s.lay[name] ?? s.glow?.[name];
      if (channel == null) continue;
      const i = glowChannel(channel, s.L);
      if (k[i]) k[i] = color.map(x => x * gain);
    }
  }
  const c = Array.from({ length: 12 }, (_, i) => {
    const weight = s.half ? (i < s.half ? 1-t : t) : 1;
    const layer = s.half ? i % s.half : i;
    const gain = layer < 3 ? 1 : 1 - (dark ? .2 : .45) * day;
    return k[layer].map(x => x * weight * gain);
  });
  return { c, k, t, day, fan, sky: mix([.020,.032,.070], [1.25,1.42,1.62]).map(x => x * ambient), ex: 1.5 + .25 * day * (dark ? .35 : 1) };
}

export interface ProjectedMarker { alias: string; x: number; y: number; wallY?: number; temperature?: boolean }

// Work on one frame of visible button centres. Never feed a displacement back into the next projection.
export function arrangeMarkers(points: ProjectedMarker[], bounds: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>, gap: number) {
  function move(p: ProjectedMarker, dx: number, dy: number) {
    p.x = Math.max(bounds.left, Math.min(bounds.right, p.x + dx));
    // An upward offset may clear a nearby device. Leave at most 20px to the wall for a short leader.
    const top = p.wallY == null ? bounds.top : Math.max(bounds.top, p.wallY - 20);
    p.y = Math.min(bounds.bottom, Math.max(top, p.y + dy));
  }
  for (const p of points) move(p,0,0);
  // Fix each direction before moving any neighbours so a crowded group cannot swap sides mid-drag.
  const pairs = [];
  for (let i = 0; i < points.length; i++) for (let j = i+1; j < points.length; j++) {
    const a = points[i], b = points[j];
    const dx = b.x-a.x, dy = b.y-a.y;
    const distance = Math.hypot(dx,dy);
    const x = distance ? dx/distance : 1, y = distance ? dy/distance : 0;
    const spacing = a.temperature || b.temperature ? Math.max(32,gap) : gap;
    pairs.push({a,b,x,y,spacing});
  }
  for (let pass = 0; pass < 16; pass++) {
    let clear = true;
    for (const {a,b,x,y,spacing} of pairs) {
      const distance = (b.x-a.x)*x + (b.y-a.y)*y;
      if (distance >= spacing - .1) continue;
      clear = false;
      const step = (spacing-distance)/2;
      move(a,-x*step,-y*step);
      move(b,x*step,y*step);
    }
    if (clear) break;
  }
}

export function nearestMarker(alias: string, pointer: { clientX: number; clientY: number } | null,
  targets: Iterable<[string, { left: number; top: number; right: number; bottom: number }]>) {
  if (!pointer) return alias;
  const { clientX: x, clientY: y } = pointer;
  let distance = Infinity;
  for (const [key, rect] of targets) {
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
    const d = Math.hypot(x - (rect.left + rect.right) / 2, y - (rect.top + rect.bottom) / 2);
    if (d < distance) {
      alias = key;
      distance = d;
    }
  }
  return alias;
}

export function pillTint(devices: Device[]) {
  let r = 0, g = 0, b = 0, total = 0;
  for (const d of devices) {
    if (d.type !== 'light' || !('brightness' in d) || !d.available || !d.on) continue;
    const weight = d.brightness ?? 100;
    const color = pointColor(d, { alias: d.alias, at: [] });
    r += color.r * weight;
    g += color.g * weight;
    b += color.b * weight;
    total += weight;
  }
  if (total) return { r: r / total, g: g / total, b: b / total };
}

interface ClimateState { mode: string | null; target: number | null }
export function airChange(before?: ClimateState, after?: ClimateState) {
  if (!before || !after || (before.mode === after.mode && before.target === after.target)) return;
  if (after.mode === 'heat') return 'warm';
  if (after.mode === 'cool' || after.mode === 'dry') return 'cool';
}
