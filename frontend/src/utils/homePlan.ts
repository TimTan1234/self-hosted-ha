import type { Layout } from './room3d';

export interface Cell {
  x: number; y: number; w: number; h: number;
  right: boolean;
  name: number;
  shape: [number, number][];
}
interface Room { size: [number, number, number]; phone: Layout['phone']; name: number }

// 用手机镜头角度投影房间包围盒，原点移至轮廓左上角，单位为米。
function outline({ size: [W, H, D], phone }: Room) {
  const a = phone.azimuth * Math.PI / 180, e = phone.elevation * Math.PI / 180;
  const at = (x: number, y: number, z: number): [number, number] =>
    [x * Math.cos(a) - z * Math.sin(a), (x * Math.sin(a) + z * Math.cos(a)) * Math.sin(e) - y * Math.cos(e)];
  const left = at(0, 0, D)[0], top = at(0, H, 0)[1];
  const move = (points: [number, number][]) => points.map(([x, y]): [number, number] => [x - left, y - top]);
  const roof = move([at(0, H, D), at(0, H, 0), at(W, H, 0)]);
  const floor = move([at(0, 0, D), at(W, 0, D), at(W, 0, 0)]);
  return { roof, floor, w: roof[2][0], h: floor[1][1] };
}

function level(line: [number, number][], x: number) {
  const i = Math.max(1, line.findIndex(p => p[0] >= x));
  const [a, b] = [line[i - 1], line[i]];
  const t = Math.min(1, Math.max(0, (x - a[0]) / (b[0] - a[0] || 1)));
  return a[1] + (b[1] - a[1]) * t;
}

function placeRooms(rooms: Room[], width: number, height: number, row: boolean, share = .72) {
  const shapes = rooms.map(outline);
  const cells: Cell[] = [];
  const line = 26, gap = 14;
  if (row) {
    const per = rooms.length > 3 ? Math.ceil(rooms.length / 2) : rooms.length, space = 40;
    const rows = [shapes.slice(0, per), shapes.slice(per)].filter(list => list.length);
    const wide = (list: typeof shapes) => list.reduce((n, r) => n + r.w, 0);
    const high = (list: typeof shapes) => Math.max(...list.map(r => r.h));
    const under = 12 + line, between = 24;
    const s = Math.min(...rows.map(list => (width - space * (list.length - 1)) / wide(list)),
      (height - under * rows.length - between * (rows.length - 1)) / rows.reduce((n, list) => n + high(list), 0));
    let y = 0;
    for (const list of rows) {
      let x = (width - space * (list.length - 1) - wide(list) * s) / 2;
      y += high(list) * s;
      for (const r of list) {
        cells.push({ x, y: y - r.h * s, w: r.w * s, h: r.h * s, right: false, name: r.h * s + 12, shape: scaled(r, s) });
        x += r.w * s + space;
      }
      y += under + between;
    }
    return { cells, height: y - between };
  }
  const s = rooms.length > 1 ? share * width / Math.max(...shapes.map(r => r.w))
    : Math.min(width / shapes[0].w, (height - line) / shapes[0].h);
  // 横向记录已放置房间的下沿，让下一个房间和名牌一起向上靠。
  const steps = 60;
  let used = Array<number>(steps + 1).fill(-Infinity), end = 0;
  shapes.forEach((r, i) => {
    const w = r.w * s, h = r.h * s, right = i % 2 === 1, x = right ? width - w : rooms.length > 1 ? 0 : (width - w) / 2;
    const label = Math.min(w, rooms[i].name);
    // 沿名牌宽度采样屋顶，避免文字伸进模型。
    const name = Math.min(...Array.from({ length: 13 }, (_, k) => level(r.roof, (right ? w - label * k / 12 : label * k / 12) / s) * s)) - line - 4;
    const over = used.map((low, k) => {
      const px = k / steps * width, inside = px >= x && px <= x + w;
      const under = right ? px >= x + w - label : px >= x && px <= x + label;
      const top = Math.min(inside ? level(r.roof, (px - x) / s) * s : Infinity, under ? name : Infinity);
      return top < Infinity && low > -Infinity ? low - top + gap : -Infinity;
    });
    const y = Math.max(0, -name, ...over);
    used = used.map((low, k) => {
      const px = k / steps * width;
      return px >= x && px <= x + w ? y + level(r.floor, (px - x) / s) * s : low;
    });
    cells.push({ x, y, w, h, right, name, shape: scaled(r, s) });
    end = Math.max(end, y + h);
  });
  return { cells, height: end };
}
function scaled(r: ReturnType<typeof outline>, s: number) {
  return [...r.roof, ...[...r.floor].reverse()].map(([x, y]): [number, number] => [x * s, y * s]);
}
// 缩小后仍无法放入一屏时，恢复原比例，允许页面滚动。
export function fitRooms(rooms: Room[], width: number, height: number, row: boolean) {
  if (!rooms.length) return { cells: [], height: 0 };
  for (let percent = 72; percent >= 52; percent -= 2) {
    const plan = placeRooms(rooms, width, height, row, percent / 100);
    if (row || rooms.length < 2 || plan.height <= height) return plan;
  }
  return placeRooms(rooms, width, height, row);
}
