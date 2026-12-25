// Sample room: the bedroom of the simulated home. All furniture is built here, nothing to download.
//   npm run room -- tools/spatial/bedroom.mjs src/assets/rooms/bedroom.bin
// x = along the bed wall from the window wall, z = from the bed wall into the room.
import { ball, scene } from './bake.mjs';
import { box, flip, grid, join, lathe, pillow, pose, sheet, tube } from './kit.mjs';

const W = 3.8, H = 2.6, D = 3.4, BED = 2, TOP = .5;
const window = { z0: 1.2, z1: 2.6, y0: .86, y1: 2.2 };
const wave = (x, y) => .5 * Math.sin(x * 1.7 + 2.1 * Math.sin(y * .9)) + .3 * Math.sin(y * 2.9 + 1.3 * Math.sin(x * 2.3)) + .2 * Math.sin(x * 4.7 - y * 3.1);
const at = (m, x, y, z, turn) => pose(m, [x, y, z], turn);

export default function bedroom() {
  const s = scene({ size: [W, H, D], layers: ['lamp'] });
  s.shell({ window, floor: .6, sun: [-1, .62, .1] });

  // ---- window: frame, sill, two curtains ----
  const { z0, z1, y0, y1 } = window, zm = (z0 + z1) / 2, ym = (y0 + y1) / 2, w = z1 - z0, h = y1 - y0;
  s.add('frame', join(...[z0 + .02, zm, z1 - .02].map(z => at(box(.05, h, .04, .004), -.07, ym, z)), ...[y0 + .02, y1 - .02].map(y => at(box(.05, .04, w, .004), -.07, y, zm))), .8);
  s.add('sill', at(box(.16, .024, w + .1, .006), .02, y0 - .013, zm), .84);
  const curtain = (from, to, seed) => sheet(110, 26, (u, v) => {
    const y = .03 + v * 2.36, a = u * Math.PI * 2 * 6 + .8 * Math.sin(u * 7 + seed), A = .020 + .012 * (1 - v);
    return [.10 + A * Math.sin(a), y, from + (to - from) * u + .008 * Math.sin(2 * a)];
  });
  s.add('curtains', join(flip(curtain(.78, 1.24, 0)), flip(curtain(2.56, 3.02, 2))), .84, { sheet: true });
  s.add('rail', tube([[.1, 2.41, .68], [.1, 2.41, 1.9], [.1, 2.41, 3.12]], .012, 24, 10), .42);

  // ---- bed ----
  const bw = 1.6, bl = 2.04, zb = .09, x0 = BED - bw / 2;
  s.add('headboard', at(box(bw + .12, .98, .07, .025), BED, .51, .042), .5);
  s.add('base', at(box(bw + .04, .20, bl, .02), BED, .17, zb + bl / 2), .5);
  s.add('legs', join(...[-1, 1].flatMap(i => [.12, bl - .12].map(z => at(lathe([[.018, 0], [.026, .07]], 16), BED + i * (bw / 2 - .1), 0, zb + z)))), .32);
  s.add('mattress', at(box(bw, .23, bl - .03, .05, { step: .09, round: 3 }), BED, .27 + .115, zb + bl / 2), .86);
  const pill = pillow(.68, .15, .46);
  s.add('pillows', join(...[-1, 1].map(i => at(pill, BED + i * .39, TOP - .02, zb + .30, [14, i * 3, 0]))), .88);
  // Duvet: covers the lower two thirds, hangs over three edges
  const drop = .26, over = bw / 2 + drop, reach = bl + drop - .62;
  s.add('duvet', flip(sheet(70, 64, (u, v) => {
    const a = (2 * u - 1) * over, c = v * reach, side = Math.max(0, Math.abs(a) - bw / 2), end = Math.max(0, c - (bl - .62)), down = Math.max(side, end);
    const fold = Math.min(1, down / .05), roll = .055 * Math.exp(-((c / .07) ** 2)), soft = .012 * wave(a * 5, c * 5);
    const x = BED + Math.sign(a) * Math.min(Math.abs(a), bw / 2 + .035 * fold + .010 * fold * Math.sin(c * 21)), z = zb + .62 + Math.min(c, bl - .62 + .035 * fold + .010 * fold * Math.sin(a * 19));
    return [x, TOP + .035 + roll + soft * (1 - fold) - Math.max(0, down - .015), z];
  })), .72, { sheet: true });
  s.add('throw', flip(sheet(60, 20, (u, v) => {
    const a = (2 * u - 1) * (over + .02), c = v * .52, side = Math.max(0, Math.abs(a) - bw / 2), fold = Math.min(1, side / .05);
    return [BED + Math.sign(a) * Math.min(Math.abs(a), bw / 2 + .052 * fold + .010 * fold * Math.sin((c + .82) * 21)), TOP + .050 + .012 * wave(a * 5, (c + .82) * 5) * (1 - fold) - Math.max(0, side - .015), zb + 1.42 + c];
  })), .42, { sheet: true });
  // Rug under the bed
  s.add('rug', at(box(2.5, .012, 1.8, .005, { step: .07, round: 1 }), BED, .0065, 1.75), .78);

  // ---- nightstands, lamp, picture, dresser ----
  const stand = x => [at(box(.46, .30, .38, .006), x, .33, .21), ...[-1, 1].flatMap(i => [-1, 1].map(j => at(box(.025, .18, .025, .003), x + i * .2, .09, .21 + j * .15)))];
  const xl = x0 - .36, xr = BED + bw / 2 + .36;
  s.add('nightstands', join(...stand(xl), ...stand(xr)), .55);
  s.add('drawers', join(...[xl, xr].map(x => at(box(.42, .125, .012, .003), x, .405, .404)), ...[xl, xr].map(x => at(box(.42, .125, .012, .003), x, .265, .404))), .62);
  const lamp = [xr, .48, .22], shade = lamp[1] + .30;
  s.add('lampfoot', at(lathe([[0, .001], [.07, .001], [.072, .006], [.066, .014], [.012, .022], [.010, .03], [.010, .20], [0, .20]], 36), ...lamp), .5);
  s.add('lampshade', at(lathe([[.13, -.10], [.128, -.03], [.112, .06], [.10, .11]], 48), lamp[0], shade, lamp[2]), .88, { glow: () => ['lamp', 1.15], flag: () => 4, sheet: true });
  s.add('bulb', at(lathe([[0, -.035], [.02, -.03], [.03, 0], [.02, .03], [0, .035]], 20), lamp[0], shade - .01, lamp[2]), .9, { glow: () => ['lamp', 3], flag: () => 4, sheet: true });
  s.lamp('lamp', ball([lamp[0], shade - .01, lamp[2]], .035, .34), 4, .22);         // through the open top and bottom
  s.lamp('lamp', ball([lamp[0], shade, lamp[2]], .11, .05, 128), 4, .22);          // through the fabric
  s.add('books', join(at(box(.17, .025, .24, .003), xl, .4935, .20, [0, 12, 0]), at(box(.15, .02, .21, .003), xl + .005, .517, .20, [0, -6, 0])), .4);
  s.add('picture', join(...[-.52, .52].map(i => at(box(.022, .66, .025, .003), BED + i, 1.62, .015)), ...[-.32, .32].map(i => at(box(1.062, .022, .025, .003), BED, 1.62 + i, .015))), .34);
  s.add('print', grid([BED - .51, 1.31, .006], [1.02, 0, 0], [0, .62, 0], 10, 7, [0, 0, 1]), .78);
  s.add('dresser', join(at(box(.42, .62, 1.3, .006), .225, .40, zm), ...[-.62, .62].flatMap(z => [.06, .38].map(x => at(box(.03, .09, .03, .003), x, .045, zm + z)))), .6);
  s.add('fronts', join(...[0, 1].flatMap(i => [-1, 1].map(j => at(box(.012, .28, .63, .003), .441, .245 + i * .30, zm + j * .322)))), .68);
  s.add('vase', at(lathe([[.04, 0], [.062, .03], [.07, .10], [.05, .17], [.03, .20], [.036, .23], [.03, .23]], 32), .22, .711, zm - .42), .8, { sheet: true });

  return s;
}
