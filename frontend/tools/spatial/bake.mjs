// Works out the light of a room once and writes the file for the page. See README.md.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join as path } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { MeshoptEncoder } from 'meshoptimizer';
import { V, grid, join, strip } from './kit.mjs';

const unit = a => a.map(x => x / Math.hypot(...a));
const cross = (a, b) => V(...a).cross(V(...b)).toArray();
const dot = (a, b) => a.reduce((n, x, i) => n + x * b[i], 0);

// ---- light sources: x y z, direction, weight ----
export function ball([x, y, z], r, power, n = 96) {
  return Array.from({ length: n }, (_, k) => {
    const h = 1 - (2 * (k + .5)) / n, q = Math.sqrt(1 - h * h), f = Math.PI * 2 * ((k * .6180339887) % 1);
    const u = [q * Math.cos(f), h, q * Math.sin(f)];
    return [x + u[0] * r, y + u[1] * r, z + u[2] * r, ...u, (4 / n) * power];
  }).flat();
}
export function panel(o, u, v, n, power, count = 160) {
  return Array.from({ length: count }, (_, i) => {
    const a = (.5 + i * .7548776662) % 1, b = (.5 + i * .569840291) % 1;
    return [...o.map((x, j) => x + u[j] * a + v[j] * b), ...unit(n), power / count];
  }).flat();
}
function sunRays(dir, spread, n) {
  const z = unit(dir), x = unit(cross([0, 1, 0], z)), y = cross(z, x);
  return Array.from({ length: n }, (_, k) => {
    const r = spread * Math.sqrt((k + .5) / n), f = Math.PI * 2 * ((k * .6180339887) % 1);
    return unit(z.map((q, j) => q + x[j] * r * Math.cos(f) + y[j] * r * Math.sin(f)));
  }).flat();
}

// ---- description of a room ----
export function scene({ size: [W, H, D], wall = .12, layers = [], step = .02 }) {
  const lay = Object.fromEntries(['dome', 'sky', 'sun', ...layers].map((n, i) => [n, i]));
  const s = {
    size: [W, H, D], wall, lay, glow: {}, objects: [], planes: [], outside: [], lights: [], fans: [],
    // grey: number or (corner) => number. glow: (corner) => [layer, strength]. sheet: thin, light passes through.
    add(name, mesh, grey, { glow, flag, sheet } = {}) { s.objects.push({ name, ...mesh, grey, glow, flag, sheet }); },
    // Large flat faces get a light map. cells: the parts that exist [u0, v0, u1, v1], for openings.
    plane(name, o, u, v, U, Q, n, grey, options = {}) { s.planes.push({ name, o, u, v, U, Q, n, grey, step, ...options }); },
    // skip: objects with this flag do not block the lamp (its own shade).
    lamp(layer, samples, skip = 0, near = .012) { s.lights.push({ layer: lay[layer], samples, skip, near, max: 14 }); },
    // hub always shows, blades show while the fan is off, a soft disc takes their place while it runs.
    fan(name, at, hub, blades, axis = [0, 1, 0]) { s.fans.push({ name, at, hub, blades, axis: unit(axis) }); },
    // Floor, wall z = 0, wall x = 0 with an optional window, skirting and cut edges. The other sides stay open.
    shell({ floor = .62, walls = .8, window, sun = [-1, .8, .3] } = {}) {
      const hidden = { step: .05, hid: 1 }, h = .07, t = .012, at = (o, u, v, n) => grid(o, u, v, ...[u, v].map(a => Math.max(1, Math.round(Math.hypot(...a) / .06))), n);
      s.plane('floor', [0, 0, 0], [1, 0, 0], [0, 0, 1], W, D, [0, 1, 0], floor);
      s.plane('back', [0, 0, 0], [1, 0, 0], [0, 1, 0], W, H, [0, 0, 1], walls);
      const { z0, z1, y0, y1 } = window ?? { z0: D, z1: D, y0: 0, y1: 0 };
      const cells = window && [[0, 0, z0, H], [z1, 0, D, H], [z0, 0, z1, y0], [z0, y1, z1, H]];
      s.plane('left', [0, 0, 0], [0, 0, 1], [0, 1, 0], D, H, [1, 0, 0], walls, { cells });
      s.plane('front', [0, 0, D], [1, 0, 0], [0, 1, 0], W, H, [0, 0, -1], .74, hidden);
      s.plane('right', [W, 0, 0], [0, 0, 1], [0, 1, 0], D, H, [-1, 0, 0], .74, hidden);
      s.plane('ceiling', [0, H, 0], [1, 0, 0], [0, 0, 1], W, D, [0, -1, 0], .8, hidden);
      s.add('skirting', join(strip([[0, 0, t], [0, h - .004, t], [0, h, t - .004], [0, h, 0]], [0, 0, 0], [1, 0, 0], W, .05),
        strip([[0, h, 0], [t - .004, h, 0], [t, h - .004, 0], [t, 0, 0]], [0, 0, 0], [0, 0, 1], D, .05)), .82);
      s.add('caps', join(at([-wall, H - .0005, -wall], [W + wall, 0, 0], [0, 0, wall], [0, 1, 0]), at([-wall, H - .0005, 0], [wall, 0, 0], [0, 0, D], [0, 1, 0]),
        at([W - .0005, 0, -wall], [0, 0, wall], [0, H, 0], [1, 0, 0]), at([-wall, 0, D - .0005], [wall, 0, 0], [0, H, 0], [0, 0, 1])), .82);
      s.add('slab', join(at([-wall, -wall, D], [W + wall, 0, 0], [0, wall, 0], [0, 0, 1]), at([W, -wall, -wall], [0, 0, D + wall], [0, wall, 0], [1, 0, 0])), .6);
      for (const [a, b, c, d] of cells || [[0, 0, D, H]]) s.outside.push(grid([-wall, b, a], [0, 0, c - a], [0, d - b, 0], 1, 1, [-1, 0, 0]));
      s.outside.push(grid([-wall, 0, -wall], [W + wall, 0, 0], [0, H, 0], 1, 1, [0, 0, -1]), grid([-wall, 0, -wall], [0, 0, wall], [0, H, 0], 1, 1, [-1, 0, 0]),
        grid([-wall, -wall, -wall], [W + wall, 0, 0], [0, 0, D + wall], 1, 1, [0, -1, 0]));
      if (!window) return;
      s.window = window;
      const w = z1 - z0, q = y1 - y0, x = -wall - .005;
      s.add('reveal', join(at([-wall, y0, z0], [wall, 0, 0], [0, 0, w], [0, 1, 0]), at([-wall, y1, z0], [wall, 0, 0], [0, 0, w], [0, -1, 0]),
        at([-wall, y0, z0], [wall, 0, 0], [0, q, 0], [0, 0, 1]), at([-wall, y0, z1], [wall, 0, 0], [0, q, 0], [0, 0, -1])), .82);
      s.lights.push({ layer: 1, sky: true, skip: 0, near: .012, max: 4, samples: panel([x, y0, z0], [0, q, 0], [0, 0, w], [1, 0, 0], (q * w) / Math.PI) },
        { layer: 2, sun: true, skip: 0, near: .012, max: 14, window: [x, y0, y1, z0, z1], samples: sunRays(sun, .01, 48) });
    }
  };
  return s;
}

// ---- light tracing (light.c) ----
function tracer() {
  const source = fileURLToPath(new URL('./light.c', import.meta.url)), binary = path(tmpdir(), 'ha-room-light');
  if (!existsSync(binary) || statSync(binary).mtimeMs < statSync(source).mtimeMs)
    execFileSync('cc', ['-O3', '-march=native', '-ffast-math', '-fopenmp', source, '-o', binary, '-lm'], { stdio: 'inherit' });
  return binary;
}
function trace(s, passes) {
  const L = Object.keys(s.lay).length;
  const pos = [], idx = [], P = [], R = [], two = [], phase = [], mat = [], mats = [], links = [];
  const tri = { grey: [], flag: [], sheet: [], c: [] }, parts = [];
  for (const o of s.objects) {
    const b = pos.length / 3, n = o.pos.length / 3, center = new Float32Array(3 * n), count = new Uint16Array(n);
    const grey = i => (typeof o.grey === 'function' ? o.grey(i) : o.grey);
    parts.push({ name: o.name, sheet: o.sheet, v0: b, vn: n, i0: idx.length, in: o.idx.length });
    for (let t = 0; t < o.idx.length; t += 3) {
      const q = o.idx.slice(t, t + 3);
      for (let j = 0; j < 3; j++) {
        const m = (o.pos[3 * q[0] + j] + o.pos[3 * q[1] + j] + o.pos[3 * q[2] + j]) / 3;
        for (const i of q) center[3 * i + j] += m;
      }
      for (const i of q) { count[i]++; idx.push(i + b); tri.c.push(i + b); }
      tri.grey.push(o.glow?.(q[0]) ? 0 : grey(q[0]));
      tri.flag.push(o.flag?.(q[0]) ?? 0);
      tri.sheet.push(o.sheet ? 1 : 0);
      links.push(q[0] + b, q[1] + b, q[1] + b, q[2] + b, q[2] + b, q[0] + b);
    }
    for (let i = 0; i < n; i++) {
      const N = o.nor.slice(3 * i, 3 * i + 3), g = o.glow?.(i), key = grey(i) + '|' + (g ?? '');
      let id = mats.findIndex(m => m.key === key);
      if (id < 0) id = mats.push({ key, albedo: grey(i), glow: g ? [s.lay[g[0]], g[1]] : null }) - 1;
      mat.push(id);
      for (let j = 0; j < 3; j++) {
        const x = o.pos[3 * i + j];
        pos.push(x);
        P.push(x * .8 + (count[i] ? center[3 * i + j] / count[i] : x) * .2 + N[j] * .0015); // just inside the face
      }
      P.push(...N); R.push(.004); two.push(o.sheet && !o.glow ? 1 : 0); phase.push((i * 5) & 15);
    }
  }
  const nv = pos.length / 3, bp = [...pos], bi = [...idx], planes = [];
  function solid(m, c, grey) {
    const b = bp.length / 3;
    for (const x of m.pos) bp.push(x);
    for (let t = 0; t < m.idx.length; t += 3) {
      bi.push(m.idx[t] + b, m.idx[t + 1] + b, m.idx[t + 2] + b);
      tri.grey.push(grey); tri.flag.push(0); tri.sheet.push(0); tri.c.push(c, c, c);
    }
  }
  for (const { name, o, u, v, U, Q, n, grey, step, hid = 0, cells, poly } of s.planes) {
    const nu = Math.round(U / step), nh = Math.round(Q / step), p0 = R.length, id = planes.length;
    if (!hid && Math.hypot(nu * step - U, nh * step - Q) > 1e-6) throw Error(name + '：边长必须是 ' + step + ' 米的整数倍');
    planes.push({ name, o, u, v, n, nu, nv: nh, step, p0, albedo: grey, hid, cells, poly });
    for (let j = 0; j < nh; j++) for (let i = 0; i < nu; i++) {
      for (let k = 0; k < 3; k++) P.push(o[k] + u[k] * (i + .5) * step + v[k] * (j + .5) * step + n[k] * .0012);
      P.push(...n); R.push(step); two.push(0); phase.push((i & 3) | ((j & 3) << 2));
      const q = p0 + j * nu + i;
      if (i) links.push(q - 1, q);
      if (j) links.push(q - nu, q);
    }
    const at = (a, b) => o.map((x, k) => x + u[k] * a + v[k] * b);
    if (poly) solid({ pos: poly.flatMap(p => at(...p)), idx: poly.slice(2).flatMap((_, i) => [0, i + 2, i + 1]) }, -2 - id, grey);
    else for (const [a, b, c, d] of cells || [[0, 0, U, Q]]) solid(grid(at(a, b), u.map(x => x * (c - a)), v.map(x => x * (d - b)), 1, 1, n), -2 - id, grey);
  }
  for (const m of s.outside) solid(m, -1, 0);
  // Everything goes to the tracer as one block of 4 byte numbers.
  const out = [], f32 = a => out.push(Buffer.from(Float32Array.from(a).buffer)), i32 = a => out.push(Buffer.from(Int32Array.from(a).buffer));
  i32([bi.length / 3, R.length, planes.length, links.length / 2, s.lights.length, L, passes.length, 0, ...passes, ...Array(8 - passes.length).fill(0)]);
  f32(bi.flatMap(i => [bp[3 * i], bp[3 * i + 1], bp[3 * i + 2]]));
  f32(tri.grey); i32(tri.flag); i32(tri.sheet); i32(tri.c); f32(P); f32(R); i32(two); i32(phase);
  for (const p of planes) { f32([...p.o, ...p.u, ...p.v, p.step]); i32([p.nu, p.nv, p.p0, p.hid]); }
  i32(links);
  for (const l of s.lights) {
    i32([l.layer, l.skip, +!!l.sky, +!!l.sun, l.samples.length / (l.sun ? 3 : 7)]);
    f32([l.near, l.max, 1, ...(l.window ?? [0, 0, 0, 0, 0])]);
    f32(l.samples);
  }
  const dir = mkdtempSync(path(tmpdir(), 'ha-room-')), job = path(dir, 'job');
  try {
    writeFileSync(job, Buffer.concat(out));
    execFileSync(tracer(), [job, job + '.out'], { stdio: 'inherit', env: { OMP_NUM_THREADS: String(process.env.THREADS ?? availableParallelism()), ...process.env } });
    const b = readFileSync(job + '.out');
    const light = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + R.length * L * 4)), hidden = b.subarray(R.length * L * 4);
    for (const o of parts) {
      const n = hidden.subarray(o.v0, o.v0 + o.vn).reduce((a, x) => a + x, 0);
      if (n > o.vn * .4) console.log('  ' + o.name + '：' + Math.round((100 * n) / o.vn) + '% 的顶点埋在别的物体里');
    }
    return { L, pos, idx, mat, mats, parts, planes: planes.filter(p => !p.hid), light };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

// ---- running fan: a disc as dense as the turning blades ----
function disc({ at, axis, blades }) {
  const U = unit(Math.abs(axis[1]) > .9 ? cross([1, 0, 0], axis).map(x => -x) : cross([0, 1, 0], axis)), W = cross(U, axis);
  const own = p => [dot(p, U), dot(p, axis), dot(p, W)], m = join(...blades), N = 40, A = 1440, hit = new Uint8Array(N * A);
  const points = Array.from({ length: m.pos.length / 3 }, (_, i) => own(m.pos.slice(3 * i, 3 * i + 3)));
  const R = Math.max(...points.map(p => Math.hypot(p[0], p[2]))), y = points.reduce((n, p) => n + p[1], 0) / points.length;
  for (let t = 0; t < m.idx.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map(j => points[m.idx[t + j]]);
    for (let u = 0; u <= 14; u++) for (let w = 0; w <= 14 - u; w++) {
      const [x, z] = [0, 2].map(k => a[k] + ((b[k] - a[k]) * u + (c[k] - a[k]) * w) / 14), r = Math.floor((Math.hypot(x, z) / R) * N);
      if (r < N) hit[r * A + (Math.floor((Math.atan2(z, x) / 2 / Math.PI + 1) * A) % A)] = 1;
    }
  }
  let cover = Array.from({ length: N }, (_, r) => hit.subarray(r * A, r * A + A).reduce((n, x) => n + x, 0) / A);
  for (let i = 0; i < 3; i++) cover = cover.map((x, r) => (cover[Math.max(0, r - 1)] + 2 * x + cover[Math.min(N - 1, r + 1)]) / 4);
  const first = cover.findIndex(x => x > .03) / N, rings = Array.from({ length: 15 }, (_, i) => first + ((1 - first) * i) / 14), S = 96;
  const o = { pos: [], nor: [], idx: [], show: [] };
  rings.forEach((r, k) => {
    for (let a = 0; a < S; a++) {
      const w = (a / S) * 2 * Math.PI;
      o.pos.push(...at.map((x, j) => x + U[j] * Math.cos(w) * r * R + axis[j] * y + W[j] * Math.sin(w) * r * R));
      o.nor.push(...axis);
      o.show.push(Math.max(2, Math.round(65535 * (k === rings.length - 1 ? 0 : cover[Math.min(N - 1, Math.floor(r * N))]))));
      if (k) { const p = (k - 1) * S + a, q = (k - 1) * S + ((a + 1) % S); o.idx.push(p, p + S, q, q, p + S, q + S); }
    }
  });
  return o;
}

// ---- file for the page ----
const u8 = a => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
const q16 = x => Math.max(0, Math.min(65535, Math.round(x * 65535)));
function pack(s, states, morph) {
  const [a, b] = states, n = a.L, L = n * states.length, count = a.pos.length / 3;
  if (b && (b.idx.length !== a.idx.length || b.idx.some((x, i) => x !== a.idx[i]))) throw Error('两种状态的网格必须相同，只能移动顶点');
  const light = (i, m) => states[Math.floor(m / n)].light[i * n + (m % n)];
  // Drop faces that no camera of the page can see.
  const eyes = [-2, 20, 40, 60, 82].flatMap(z => [12, 32, 55].map(e => {
    const [p, q] = [z, e].map(d => (d * Math.PI) / 180);
    return [Math.sin(p) * Math.cos(q), Math.sin(q), Math.cos(p) * Math.cos(q)];
  }));
  const use = new Map(), idx = [];
  for (const o of a.parts) for (let t = o.i0; t < o.i0 + o.in; t += 3) {
    const q = a.idx.slice(t, t + 3), seen = o.sheet || states.some(({ pos }) => {
      const [x, y, z] = q.map(i => V(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2])), m = y.sub(x).cross(z.sub(x)).normalize().toArray();
      return eyes.some(e => dot(m, e) > -.05);
    });
    if (seen) for (const i of q) { if (!use.has(i)) use.set(i, use.size); idx.push(use.get(i)); }
  }
  const from = [...use.keys()], lo = [-.2, -.2, -.2], span = Math.max(...s.size) + .5, width = (L + 3) & ~3;
  // Light as sqrt(value / largest) in 8 bits. Each plane has its own largest value, otherwise a bright shade costs the walls their precision.
  const largest = ids => Array.from({ length: L }, (_, m) => {
    const v = ids.map(i => light(i, m)).sort((x, y) => x - y);
    return +Math.min(4, Math.max(.01, v[Math.floor(v.length * .9995)] * 1.05)).toFixed(4);
  });
  const code = (i, m, max) => Math.round(255 * Math.sqrt(Math.min(1, Math.max(0, light(i, m)) / max[m])));
  const I = Uint32Array.from(idx), [order, unique] = MeshoptEncoder.reorderMesh(I, true, true), max = largest(from);
  const vertex = new Uint16Array(unique * 4), lit = new Uint8Array(unique * width), move = b && new Int16Array(unique * 4);
  from.forEach((i, k) => {
    const to = order[k];
    if (to === 0xffffffff) return;
    for (let j = 0; j < 3; j++) {
      vertex[4 * to + j] = q16((a.pos[3 * i + j] - lo[j]) / span);
      if (move) move[4 * to + j] = q16((b.pos[3 * i + j] - lo[j]) / span) - vertex[4 * to + j];
    }
    vertex[4 * to + 3] = a.mat[i];
    for (let m = 0; m < L; m++) lit[to * width + m] = code(i, m, max);
  });
  // Light maps: one channel after the other, each value minus the average of its left and upper neighbour.
  const maps = [];
  let t0 = 0;
  const planes = a.planes.map(({ p0, hid, ...p }) => {
    const ids = Array.from({ length: p.nu * p.nv }, (_, i) => p0 + i), top = largest(ids);
    for (let m = 0; m < L; m++) {
      const v = ids.map(i => code(i, m, top));
      v.forEach((x, i) => {
        const col = i % p.nu, row = i - col, l = col ? v[i - 1] : row ? v[i - p.nu] : 0, u = row ? v[i - p.nu] : l;
        maps.push((x - ((l + u) >> 1)) & 255);
      });
    }
    t0 += ids.length;
    return { ...p, t0: t0 - ids.length, max: top };
  });
  // Fans: 4th number of a corner 0 = always, 1 = while off, 2 to 65535 = while running, value / 65535 is the opacity.
  const G = [], N = [], gi = [], ghosts = s.fans.map(f => {
    const i0 = gi.length;
    for (const [m, show] of [[f.hub, 0], [join(...f.blades), 1], [disc(f)]]) {
      const base = G.length / 4, off = m.show ? [0, 0, 0] : f.at;
      for (let i = 0; i < m.pos.length / 3; i++) {
        for (let j = 0; j < 3; j++) { G.push(q16((m.pos[3 * i + j] + off[j] - lo[j]) / span)); N.push(Math.round(m.nor[3 * i + j] * 127)); }
        G.push(m.show?.[i] ?? show); N.push(0);
      }
      for (const i of m.idx) gi.push(i + base);
    }
    return { name: f.name, at: f.at, axis: f.axis, i0, in: gi.length - i0 };
  });
  const parts = {
    index: MeshoptEncoder.encodeIndexBuffer(u8(I), I.length, 4), vertex: MeshoptEncoder.encodeVertexBuffer(u8(vertex), unique, 8),
    light: MeshoptEncoder.encodeVertexBuffer(lit, unique, width), ...(move && { morph: MeshoptEncoder.encodeVertexBuffer(u8(move), unique, 8) }),
    planes: Uint8Array.from(maps), gindex: MeshoptEncoder.encodeIndexBuffer(u8(Uint32Array.from(gi)), gi.length, 4),
    gvertex: MeshoptEncoder.encodeVertexBuffer(u8(Uint16Array.from(G)), G.length / 4, 8), gnormal: MeshoptEncoder.encodeVertexBuffer(u8(Int8Array.from(N)), N.length / 4, 4)
  };
  const head = Buffer.from(JSON.stringify({
    version: 1, size: s.size, wall: s.wall, window: s.window, nv: unique, ni: I.length, nt: t0, L, width, lo, span, max, lay: s.lay, glow: s.glow,
    ...(b && { half: n, morph }), mats: a.mats.map(({ albedo, glow }) => ({ albedo, glow })), planes, ghosts, gv: G.length / 4, gi: gi.length,
    parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v.length]))
  }));
  const even = x => Buffer.concat([x, Buffer.alloc(-x.length & 3)]), start = Buffer.alloc(8), text = Buffer.concat([head, Buffer.alloc(-head.length & 3, 32)]);
  start.write('ROOM');
  start.writeUInt32LE(text.length, 4);
  const file = gzipSync(Buffer.concat([start, text, ...Object.values(parts).map(p => even(Buffer.from(p)))]), { level: 9 });
  console.log(`${I.length / 3} 个三角面，${unique} 个顶点，${t0} 个光照点，${(file.length / 1048576).toFixed(2)} MB`);
  return file;
}

// build() returns a scene. With morph (for example 'curtain') it is called with 0 = open and 1 = closed.
export async function bake(build, out, { morph } = {}) {
  await MeshoptEncoder.ready;
  const passes = process.env.QUICK ? [32, 32, 96] : [64, 64, 96, 512];
  const states = [], scenes = [await build(0), ...(morph ? [await build(1)] : [])];
  for (const s of scenes) states.push(trace(s, passes));
  writeFileSync(out, pack(scenes[0], states, morph));
}
