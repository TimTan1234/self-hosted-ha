import type { Layout } from './room3d';

export type Rect = [number, number, number, number];

export interface StageRoom {
  id: string;
  size: [number, number, number];
  phone: Layout['phone'];
  whole?: boolean;
}

export interface StagePlace {
  big: boolean;
  tile: Rect;
  pic: Rect;
  shape: [number, number][];
}

export interface StagePlan {
  places: StagePlace[];
  tiles: Rect[];
  height: number;
  stageW: number;
  stageH: number;
}

export interface RoomOutline {
  roof: [number, number][];
  floor: [number, number][];
  w: number;
  h: number;
}

// 用手机镜头角度投影房间包围盒，原点移至轮廓左上角，单位为米。
export function outline({ size: [W, H, D], phone }: Pick<StageRoom, 'size' | 'phone'>): RoomOutline {
  const a = phone.azimuth * Math.PI / 180;
  const e = phone.elevation * Math.PI / 180;
  const at = (x: number, y: number, z: number): [number, number] => [
    x * Math.cos(a) - z * Math.sin(a),
    (x * Math.sin(a) + z * Math.cos(a)) * Math.sin(e) - y * Math.cos(e),
  ];
  const left = at(0, 0, D)[0];
  const top = at(0, H, 0)[1];
  const move = (points: [number, number][]) =>
    points.map(([x, y]): [number, number] => [x - left, y - top]);
  const roof = move([at(0, H, D), at(0, H, 0), at(W, H, 0)]);
  const floor = move([at(0, 0, D), at(W, 0, D), at(W, 0, 0)]);
  return { roof, floor, w: roof[2][0], h: floor[1][1] };
}

export function pickInitialFocus(
  rooms: ReadonlyArray<{ id: string; occupied: boolean; activeCount: number; whole?: boolean }>,
): string | undefined {
  if (!rooms.length) return undefined;
  const whole = rooms.find((r) => r.whole);
  if (whole) return whole.id;
  const occupied = rooms.find((r) => r.occupied);
  if (occupied) return occupied.id;
  let best = rooms[0]!;
  for (let i = 1; i < rooms.length; i++) {
    const candidate = rooms[i]!;
    if (candidate.activeCount > best.activeCount) best = candidate;
  }
  return best.id;
}

export function swapSlot(slots: readonly string[], id: string): string[] {
  const next = slots.slice();
  const k = next.indexOf(id);
  if (k > 0) {
    [next[0], next[k]] = [next[k]!, next[0]!];
  }
  return next;
}

function scaledShape(o: RoomOutline, s: number): [number, number][] {
  return [...o.roof, ...[...o.floor].reverse()].map(([x, y]): [number, number] => [x * s, y * s]);
}

export function planStage(
  rooms: ReadonlyArray<StageRoom>,
  width: number,
  viewportHeight: number,
  wide: boolean,
): StagePlan {
  if (!rooms.length || width <= 0) {
    return { places: [], tiles: [], height: 0, stageW: 0, stageH: 0 };
  }

  const shapes = rooms.map(outline);
  const n = rooms.length - 1;
  const own = shapes.filter((_, i) => !rooms[i]!.whole);
  const mw = Math.max(...own.map((o) => o.w), 0.1);
  const mh = Math.max(...own.map((o) => o.h), 0.1);
  const places: StagePlace[] = [];
  const tiles: Rect[] = [];

  if (wide) {
    const side = n ? Math.max(196, Math.min(236, width * 0.33)) : 0;
    const gap = 18;
    const tileGap = 10;
    const stageW = n ? Math.max(120, width - side - gap) : width;
    const line = 38;
    const baseH = Math.max(384, Math.min(500, viewportHeight * 0.5));
    const minStackH = n ? n * 72 + (n - 1) * tileGap : 0;
    const stageH = Math.max(baseH, minStackH);
    const tileH = n ? (stageH - tileGap * (n - 1)) / n : 0;

    shapes.forEach((o, i) => {
      if (i === 0) {
        const s = Math.min(stageW / o.w, (stageH - line) / o.h);
        const pw = o.w * s;
        const ph = o.h * s;
        places.push({
          big: true,
          tile: [0, 0, stageW, stageH],
          pic: [(stageW - pw) / 2, rooms[0]!.whole ? line + (stageH - line - ph) / 2 : stageH - ph, pw, ph],
          shape: scaledShape(o, s),
        });
      } else {
        const k = i - 1;
        const bw = Math.max(24, side * 0.42 - 8);
        const bh = Math.max(24, tileH - 14);
        const s = rooms[i]!.whole ? Math.min(bw / o.w, bh / o.h) : Math.min(bw / mw, bh / mh);
        const pw = o.w * s;
        const ph = o.h * s;
        const tile: Rect = [stageW + gap, k * (tileH + tileGap), side, tileH];
        tiles.push(tile);
        places.push({
          big: false,
          tile,
          pic: [8 + (bw - pw) / 2, (tileH - ph) / 2, pw, ph],
          shape: [],
        });
      }
    });

    return { places, tiles, height: stageH, stageW, stageH };
  }

  const stageW = width;
  const line = 32;
  const cols = n === 5 ? 5 : 4;
  const stageH = line + (n === 5 ? Math.min(290, width * 0.82) : Math.min(272, width * 0.78));
  const gap = 8;
  const tileW = (width - gap * (cols - 1)) / cols;
  const tileH = tileW + 30;

  shapes.forEach((o, i) => {
    if (i === 0) {
      const s = Math.min(stageW / o.w, (stageH - line) / o.h);
      const pw = o.w * s;
      const ph = o.h * s;
      places.push({
        big: true,
        tile: [0, 0, stageW, stageH],
        pic: [(stageW - pw) / 2, rooms[0]!.whole ? line + (stageH - line - ph) / 2 : stageH - ph, pw, ph],
        shape: scaledShape(o, s),
      });
    } else {
      const k = i - 1;
      const col = k % cols;
      const rowIdx = Math.floor(k / cols);
      const bw = Math.max(20, tileW - 12);
      const bh = Math.max(20, tileH - 38);
      const s = rooms[i]!.whole ? Math.min(bw / o.w, bh / o.h) : Math.min(bw / mw, bh / mh);
      const pw = o.w * s;
      const ph = o.h * s;
      const tile: Rect = [col * (tileW + gap), stageH + 12 + rowIdx * (tileH + gap), tileW, tileH];
      tiles.push(tile);
      places.push({
        big: false,
        tile,
        pic: [(tileW - pw) / 2, 6 + (bh - ph) / 2, pw, ph],
        shape: [],
      });
    }
  });

  const rows = n ? Math.ceil(n / cols) : 0;
  const height = rows ? stageH + 12 + rows * tileH + (rows - 1) * gap : stageH;
  return { places, tiles, height, stageW, stageH };
}

export function areaOriginRect(
  home: Pick<StageRoom, 'size' | 'phone'>,
  room: Pick<StageRoom, 'size' | 'phone'>,
  box: Pick<DOMRect, 'x' | 'y' | 'width'>,
  points: ReadonlyArray<readonly [number, number] | readonly number[]>,
  angle?: Layout['phone'],
): { rect: DOMRect; angle?: { turn: number; tilt: number } } | undefined {
  if (!box.width || !points.length) return;
  const homeOut = outline(home);
  if (!homeOut.w) return;
  const s = box.width / homeOut.w;
  const o = outline({ size: room.size, phone: angle ?? room.phone });
  const xs = points.map((q) => q[0]!);
  const ys = points.map((q) => q[1]!);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const fx = (o.floor[0]![0] + o.floor[2]![0]) / 2;
  const fy = (o.floor[0]![1] + o.floor[2]![1]) / 2;
  const rect = new DOMRect(box.x + cx - fx * s, box.y + cy - fy * s, o.w * s, o.h * s);
  return {
    rect,
    angle: angle && {
      turn: angle.azimuth - room.phone.azimuth,
      tilt: angle.elevation - room.phone.elevation,
    },
  };
}
