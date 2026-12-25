// Sample room: the living room of the simulated home. Needs six downloaded models, see README.md.
//   MODELS=<folder> npm run room -- tools/spatial/living_room.mjs src/assets/rooms/living_room.bin
// x = along the sofa wall from the window wall, z = from the sofa wall into the room.
import { ball, scene } from './bake.mjs';
import { box, fine, flip, furniture, join, lathe, lean, pieces, pose, sheet, tube } from './kit.mjs';

const W = 5, H = 2.7, D = 4;
const window = { z0: 1, z1: 3, y0: .22, y1: 2.3 };
const load = async (name, error = .0004) => lean(await furniture((process.env.MODELS ?? '.') + '/' + name), error);
const [sofa, chair, table, arc, pendant] = await Promise.all(
  ['B07B4M6CN1', 'B07B4MRLRJ', 'B07VLHKN8B', 'B073772DH1', 'B082DNZZD5'].map(id => load(id + '.glb')));
const plant = await load('potted_plant_02.gltf', .0012);

export const morph = 'curtain';
export default function living(closed) {
  const s = scene({ size: [W, H, D], layers: ['pendant', 'arc'] });
  s.shell({ window, floor: .54, walls: .76, sun: [-1, .8, .3] });

  // ---- furniture ----
  s.add('sofa', fine(pose(sofa, [2.2, 0, .56], [0, 0, 0], 1.12), .042), .66);
  s.add('chair', fine(pose(chair, [.98, 0, 3.1], [0, 110, 0]), .045), .56);
  // Separate the thin metal frame from the sunlit rug.
  const coffee = fine(pose(table, [2.35, .0115, 1.95]), .05), parts = pieces(coffee).of;
  s.add('table', coffee, i => parts[i].size[1] > .1 ? .31 : .46);
  s.add('plant', pose(plant, [.62, 0, .52], [0, 23, 0], 1.55), .42, { sheet: true });

  // ---- floor lamp: shade and spokes glow, the bulb is brighter ----
  const lamp = fine(pose(arc, [3.78, 0, .52], [0, -83, 0]), .06), { of, list } = pieces(lamp);
  const shades = list.filter(p => p.size[0] > .3 && p.size[0] < .6 && p.center[1] > 1.4 && p.size[1] < .45), c = shades[0].center;
  const near = (p, r) => Math.hypot(p.center[0] - c[0], p.center[2] - c[2]) < r;
  const bulb = p => p.size[0] < .16 && near(p, .1) && p.center[1] < c[1] + .1 && p.center[1] > c[1] - .2;
  const spoke = p => !bulb(p) && near(p, .16) && Math.abs(p.center[1] - c[1]) < .2 && Math.max(p.size[0], p.size[2]) < .3;
  const shade = p => shades.includes(p) || spoke(p);
  s.add('arc', lamp, i => (shade(of[i]) ? .85 : bulb(of[i]) ? .9 : .34), {
    sheet: true,
    flag: i => (shades.includes(of[i]) ? 8 : bulb(of[i]) ? 4 : 0),
    glow: i => (shade(of[i]) ? ['arc', .62] : bulb(of[i]) ? ['arc', 3] : null)
  });
  const center = [c[0], c[1] - .02, c[2]];
  s.lamp('arc', ball(center, .045, 1), 4);        // through the open top and bottom
  s.lamp('arc', ball(center, .2, .1, 128), 12);   // through the fabric

  // ---- pendant ----
  const hang = fine(pose(pendant, [2.35, H, 1.95], [0, 0, 0], 1.25), .035), part = pieces(hang).of;
  const y = Math.min(...part.map(p => p.lo[1])) + .085, small = (i, d) => part[i].size[0] < .1 && part[i].center[1] < y + d;
  s.add('pendant', hang, .55, { sheet: true, flag: i => (small(i, .12) ? 2 : 0), glow: i => (small(i, .05) ? ['pendant', 3] : null) });
  s.lamp('pendant', ball([2.35, y, 1.95], .04, 1), 2);

  // ---- curtains: gathered at both ends of the rail, or spread over the window. Same corners in both states ----
  const cloth = (z0, z1, seed, wide) => flip(sheet(200, 40, (u, v) => {
    const y = .03 + v * 2.47, a = u * Math.PI * 11 + .9 * Math.sin(u * 7 + seed) + .16 * Math.sin(y * 1.9 + u * 14 + seed);
    const fold = wide * (.023 + .014 * (1 - y / 2.5) + .006 * Math.sin(u * 23 + seed));
    return [.105 + fold * Math.sin(a), y, z0 + (z1 - z0) * u + .01 * wide * Math.sin(2 * a)];
  }));
  s.add('curtain left', closed ? cloth(.52, 2.01, 0, .8) : cloth(.52, 1.06, 0, 1), .84, { sheet: true });
  s.add('curtain right', closed ? cloth(1.99, 3.48, 2, .8) : cloth(2.94, 3.48, 2, 1), .84, { sheet: true });
  s.add('rail', tube([[.105, 2.512, .44], [.105, 2.512, 2], [.105, 2.512, 3.56]], .011, 40, 10), .5);

  // ---- window frame, air conditioner, thermostat ----
  const { z0, z1, y0, y1 } = window, zm = (z0 + z1) / 2, ym = (y0 + y1) / 2;
  s.add('frame', join(...[[z0 + .0225, .045], [zm, .04], [z1 - .0225, .045]].map(([z, w]) => pose(box(.05, y1 - y0, w, .004), [-.065, ym, z])),
    ...[y0 + .0225, y1 - .0225].map(y => pose(box(.05, .045, z1 - z0, .004), [-.065, y, zm]))), .5);
  const ac = [4.3, 2.183, 0];
  const at = (m, x, y, z, turn) => pose(m, [ac[0] + x, ac[1] + y, ac[2] + z], turn);
  s.add('ac', at(box(.86, .29, .21, .035, { step: .06, round: 4 }), 0, .145, .105), .86);
  s.add('ac slot', at(box(.76, .016, .05, .003), 0, .036, .1865), .1);
  s.add('ac flap', at(box(.76, .006, .06, .002), 0, .020, .195, [24, 0, 0]), .8);
  s.add('thermostat', pose(box(.084, .084, .018, .009, { step: .02, round: 4 }), [4.62, 1.42, .0095]), .82);
  s.add('dial', pose(lathe([[0, 0], [.03, 0]], 40), [4.62, 1.42, .0192], [90, 0, 0]), .1, { sheet: true });

  // ---- rug: rounded border, the top gets a light map for the sun ----
  const [x, z, w, d] = [1.05, 1.02, 2.66, 1.94];
  s.add('rug', pose(box(w + .012, .01, d + .012, .006), [x + w / 2, .005, z + d / 2]), .44);
  s.plane('rug', [x, .0105, z], [1, 0, 0], [0, 0, 1], w, d, [0, 1, 0], .68);
  return s;
}
