// Shapes for the room models. A mesh is { pos, nor, idx }, lengths in metres, y up.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';
import * as THREE from 'three';
await MeshoptSimplifier.ready;
export { THREE };
export const V = (...a) => new THREE.Vector3(...a);

export function geo(g) {
  return {
    pos: [...g.attributes.position.array],
    nor: [...g.attributes.normal.array],
    idx: g.index ? [...g.index.array] : [...Array(g.attributes.position.count).keys()]
  };
}
// Turn around the origin (degrees, x first), scale, then move.
export function pose(m, at, [ax, ay, az] = [0, 0, 0], scale = 1) {
  const s = [scale].flat().length === 3 ? scale : [scale, scale, scale];
  const turn = new THREE.Matrix4().makeRotationFromEuler(
    new THREE.Euler(...[ax, ay, az].map(d => (d * Math.PI) / 180), 'ZYX')
  );
  const v = V();
  const o = { ...m, pos: [], nor: [] };
  for (let i = 0; i < m.pos.length; i += 3) {
    v.set(m.pos[i] * s[0], m.pos[i + 1] * s[1], m.pos[i + 2] * s[2]).applyMatrix4(turn);
    o.pos.push(v.x + at[0], v.y + at[1], v.z + at[2]);
    v.set(m.nor[i] / s[0], m.nor[i + 1] / s[1], m.nor[i + 2] / s[2]).normalize().applyMatrix4(turn);
    o.nor.push(v.x, v.y, v.z);
  }
  return o;
}
export function join(...meshes) {
  const o = { pos: [], nor: [], idx: [] };
  for (const m of meshes) {
    const b = o.pos.length / 3;
    for (const x of m.pos) o.pos.push(x);
    for (const x of m.nor) o.nor.push(x);
    for (const i of m.idx) o.idx.push(i + b);
  }
  return o;
}
// Flat rectangle from o along u and v, nu x nv cells, n is the visible side.
export function grid(o, u, v, nu, nv, n) {
  const m = { pos: [], nor: [], idx: [] };
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    for (let k = 0; k < 3; k++) m.pos.push(o[k] + (u[k] * i) / nu + (v[k] * j) / nv);
    m.nor.push(...n);
  }
  const front = V(...u).cross(V(...v)).dot(V(...n)) > 0;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
    m.idx.push(...(front ? [a, b, d, a, d, c] : [a, d, b, a, c, d]));
  }
  return m;
}
// A profile drawn along an axis, the visible side on the right: skirting, rail, frame.
export function strip(profile, at, dir, length, step, closed = false) {
  const cells = Math.max(1, Math.round(length / step));
  const count = closed ? profile.length : profile.length - 1;
  return join(...Array.from({ length: count }, (_, k) => {
    const a = profile[k], b = profile[(k + 1) % profile.length];
    const u = b.map((x, j) => x - a[j]);
    const n = V(...dir).cross(V(...u)).normalize();
    return grid(a.map((x, j) => x + at[j]), u, dir.map(x => x * length),
      Math.max(1, Math.round(Math.hypot(...u) / step)), cells, n.toArray());
  }));
}
// Box around the origin with rounded edges r. step: distance of the grid lines, puff: how far the faces bulge.
export function box(w, h, d, r = .006, { step = .1, round = 2, puff = 0 } = {}) {
  const R = [w / 2, h / 2, d / 2], e = Math.min(r, ...R.map(x => x * .98));
  const o = { pos: [], nor: [], idx: [] };
  function lines(l) {
    const a = [], inner = Math.max(1, Math.round((2 * l) / step));
    for (let i = round; i > 0; i--) a.push(-(l - e) - e * Math.tan(((i / round) * Math.PI) / 4));
    for (let i = 0; i <= inner; i++) a.push(-(l - e) + (2 * (l - e) * i) / inner);
    for (let i = 1; i <= round; i++) a.push(l - e + e * Math.tan(((i / round) * Math.PI) / 4));
    return a;
  }
  for (let k = 0; k < 3; k++) for (const side of [1, -1]) {
    const u = (k + 1) % 3, v = (k + 2) % 3, U = lines(R[u]), Q = lines(R[v]), b = o.pos.length / 3;
    for (const y of Q) for (const x of U) {
      const p = [0, 0, 0];
      p[k] = side * R[k]; p[u] = x; p[v] = y;
      const c = p.map((q, j) => Math.max(-(R[j] - e), Math.min(R[j] - e, q)));
      const n = p.map((q, j) => q - c[j]), l = Math.hypot(...n) || 1;
      const q = c.map((z, j) => z + (n[j] / l) * e);
      if (puff) q[k] += side * puff * (1 - Math.min(1, (x / R[u]) ** 2)) * (1 - Math.min(1, (y / R[v]) ** 2));
      o.pos.push(...q);
      o.nor.push(...n.map(z => z / l));
    }
    for (let j = 0; j < Q.length - 1; j++) for (let i = 0; i < U.length - 1; i++) {
      const a = b + j * U.length + i, c = a + 1, f = a + U.length, g = f + 1;
      side > 0 ? o.idx.push(a, c, f, c, g, f) : o.idx.push(a, f, c, c, f, g);
    }
  }
  return puff ? smooth(o) : o;
}
export const lathe = (points, n = 32) => geo(new THREE.LatheGeometry(points.map(p => new THREE.Vector2(...p)), n));
export const tube = (points, r, n = 24, sides = 8, closed = false) =>
  geo(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map(p => V(...p)), closed), n, r, sides, closed));
// Surface over the unit square: at(u, v) gives the point, u and v from 0 to 1.
export function sheet(nu, nv, at) {
  const m = { pos: [], nor: [], idx: [] };
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    m.pos.push(...at(i / nu, j / nv));
    m.nor.push(0, 1, 0);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
    m.idx.push(a, b, c, b, d, c);
  }
  return smooth(m);
}
export const flip = m => ({ ...m, nor: m.nor.map(x => -x), idx: m.idx.map((_, i) => m.idx[i - (i % 3) + [0, 2, 1][i % 3]]) });
// Pillow lying on y = 0, thin at the seams, slightly drawn in between the corners.
export function pillow(w, h, d) {
  function side(top) {
    return sheet(22, 22, (u, v) => {
      const x = 2 * u - 1, z = 2 * v - 1, seam = (1 - x ** 6) * (1 - z ** 6);
      const y = .012 + (h - .012) * Math.sqrt(Math.max(0, seam)) * (1 - .16 * x * x - .16 * z * z);
      return [(x * w * (1 - .05 * (1 - z * z) * x * x)) / 2, top ? y : .012 * (1 - Math.max(0, seam)), (z * d * (1 - .05 * (1 - x * x) * z * z)) / 2];
    });
  }
  return join(flip(side(true)), side(false));
}
// Normals from the shape itself, shared by corners at the same place.
export function smooth(m) {
  const sum = new Map();
  const key = i => m.pos.slice(3 * i, 3 * i + 3).map(x => Math.round(x * 2e4)).join();
  for (let t = 0; t < m.idx.length; t += 3) {
    const q = [m.idx[t], m.idx[t + 1], m.idx[t + 2]];
    const [a, b, c] = q.map(i => V(...m.pos.slice(3 * i, 3 * i + 3)));
    const n = b.sub(a).cross(c.sub(a));
    for (const i of q) sum.has(key(i)) ? sum.get(key(i)).add(n) : sum.set(key(i), n.clone());
  }
  const nor = [];
  for (let i = 0; i < m.pos.length / 3; i++) nor.push(...(sum.get(key(i))?.clone().normalize() ?? V(0, 1, 0)).toArray());
  return { ...m, nor };
}
// Split long edges so that light stored on the corners stays accurate on large flat faces.
export function fine(m, max) {
  const pos = [...m.pos], nor = [...m.nor], ids = new Map(), weld = [];
  let idx = [...m.idx];
  const same = i => (weld[i] ??= (() => {
    const k = [0, 1, 2].map(j => Math.round(pos[3 * i + j] * 2e4)).join();
    if (!ids.has(k)) ids.set(k, ids.size);
    return ids.get(k);
  })());
  const length = (a, b) => Math.hypot(...[0, 1, 2].map(j => pos[3 * a + j] - pos[3 * b + j]));
  const key = (a, b) => {
    const p = same(a), q = same(b);
    return p < q ? p * 2097152 + q : q * 2097152 + p;
  };
  for (let pass = 0; pass < 14; pass++) {
    const cut = new Set(), faces = [];
    for (let t = 0; t < idx.length; t += 3) {
      const v = [idx[t], idx[t + 1], idx[t + 2]];
      const l = [length(v[0], v[1]), length(v[1], v[2]), length(v[2], v[0])];
      const k = l[0] >= l[1] && l[0] >= l[2] ? 0 : l[1] >= l[2] ? 1 : 2;
      faces.push([v[k], v[(k + 1) % 3], v[(k + 2) % 3]]); // longest edge first
      if (l[k] > max) cut.add(key(v[k], v[(k + 1) % 3]));
    }
    if (!cut.size) break;
    for (let more = true; more;) {
      more = false;
      for (const [a, b, c] of faces) {
        if (!cut.has(key(a, b)) && (cut.has(key(b, c)) || cut.has(key(c, a)))) {
          cut.add(key(a, b));
          more = true;
        }
      }
    }
    const middle = new Map();
    function half(a, b) {
      const k = a < b ? a * 2097152 + b : b * 2097152 + a;
      if (!middle.has(k)) {
        middle.set(k, pos.length / 3);
        for (let j = 0; j < 3; j++) pos.push((pos[3 * a + j] + pos[3 * b + j]) / 2);
        const q = [0, 1, 2].map(j => nor[3 * a + j] + nor[3 * b + j]), l = Math.hypot(...q) || 1;
        nor.push(...q.map(x => x / l));
      }
      return middle.get(k);
    }
    idx = [];
    for (const [a, b, c] of faces) {
      if (!cut.has(key(a, b))) { idx.push(a, b, c); continue; }
      const p = half(a, b);
      if (cut.has(key(b, c))) { const q = half(b, c); idx.push(p, b, q, p, q, c); } else idx.push(p, b, c);
      if (cut.has(key(c, a))) { const q = half(c, a); idx.push(a, p, q, q, p, c); } else idx.push(a, p, c);
    }
  }
  return { pos, nor, idx };
}
// Same shape with fewer triangles, error in metres.
export function lean(m, error) {
  const map = new Map(), re = new Uint32Array(m.pos.length / 3), p = [], n = [], idx = [];
  for (let i = 0; i < re.length; i++) {
    const k = [0, 1, 2].map(j => Math.round(m.pos[3 * i + j] * 2e4) + '/' + Math.round(m.nor[3 * i + j] * 60)).join();
    if (!map.has(k)) {
      map.set(k, p.length / 3);
      p.push(...m.pos.slice(3 * i, 3 * i + 3));
      n.push(...m.nor.slice(3 * i, 3 * i + 3));
    }
    re[i] = map.get(k);
  }
  for (let t = 0; t < m.idx.length; t += 3) {
    const [a, b, c] = [re[m.idx[t]], re[m.idx[t + 1]], re[m.idx[t + 2]]];
    if (a !== b && b !== c && a !== c) idx.push(a, b, c);
  }
  const [kept] = MeshoptSimplifier.simplifyWithAttributes(Uint32Array.from(idx), Float32Array.from(p), 3,
    Float32Array.from(n), 3, [.01, .01, .01], null, 0, error, ['ErrorAbsolute']);
  const use = new Map(), o = { pos: [], nor: [], idx: [] };
  for (const i of kept) {
    if (!use.has(i)) {
      use.set(i, o.pos.length / 3);
      o.pos.push(...p.slice(3 * i, 3 * i + 3));
      o.nor.push(...n.slice(3 * i, 3 * i + 3));
    }
    o.idx.push(use.get(i));
  }
  return o;
}
// Furniture model (.glb or .gltf) as one mesh, textures and materials are dropped.
export async function furniture(file) {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  const root = (await io.read(file)).getRoot(), o = { pos: [], nor: [], idx: [] };
  (root.getDefaultScene() ?? root.listScenes()[0]).traverse(node => {
    const world = new THREE.Matrix4().fromArray(node.getWorldMatrix());
    const turn = new THREE.Matrix3().getNormalMatrix(world), v = V();
    for (const part of node.getMesh()?.listPrimitives() ?? []) {
      const position = part.getAttribute('POSITION'), normal = part.getAttribute('NORMAL'), b = o.pos.length / 3;
      for (let i = 0; i < position.getCount(); i++) {
        o.pos.push(...v.fromArray(position.getElement(i, [])).applyMatrix4(world).toArray());
        o.nor.push(...v.fromArray(normal.getElement(i, [])).applyMatrix3(turn).normalize().toArray());
      }
      const index = part.getIndices()?.getArray() ?? Array.from({ length: position.getCount() }, (_, i) => i);
      for (const i of index) o.idx.push(i + b);
    }
  });
  return o;
}
// Connected pieces of a mesh with size and centre, to tell shade, bulb and stand of a lamp apart.
export function pieces(m) {
  const ids = new Map(), up = [], n = m.pos.length / 3, own = new Int32Array(n);
  const root = a => { while (up[a] !== a) a = up[a] = up[up[a]]; return a; };
  for (let i = 0; i < n; i++) {
    const k = [0, 1, 2].map(j => Math.round(m.pos[3 * i + j] * 5e3)).join();
    if (!ids.has(k)) { ids.set(k, up.length); up.push(up.length); }
    own[i] = ids.get(k);
  }
  for (let t = 0; t < m.idx.length; t += 3) for (const j of [1, 2]) up[root(own[m.idx[t + j]])] = root(own[m.idx[t]]);
  const found = new Map(), of = [];
  for (let i = 0; i < n; i++) {
    const r = root(own[i]);
    if (!found.has(r)) found.set(r, { lo: [1e9, 1e9, 1e9], hi: [-1e9, -1e9, -1e9] });
    const q = (of[i] = found.get(r));
    for (let j = 0; j < 3; j++) {
      q.lo[j] = Math.min(q.lo[j], m.pos[3 * i + j]);
      q.hi[j] = Math.max(q.hi[j], m.pos[3 * i + j]);
    }
  }
  for (const q of found.values()) {
    q.size = q.hi.map((x, j) => x - q.lo[j]);
    q.center = q.hi.map((x, j) => (x + q.lo[j]) / 2);
  }
  return { of, list: [...found.values()] };
}
