import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { gzipSync } from 'node:zlib';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptSimplifier, MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import { Box3, Matrix4, Vector3 } from 'three';
import { rays } from './rays.mjs';

async function primitives(input) {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
    'meshopt.decoder': MeshoptDecoder
  });
  const bytes = readFileSync(input);
  let scene;
  try {
    const doc = await io.readBinary(new Uint8Array(bytes));
    const root = doc.getRoot();
    scene = root.getDefaultScene() ?? root.listScenes()[0];
  } catch {
    throw Error('无法读取 GLB 模型：' + input);
  }
  if (!scene) throw Error('模型没有场景：' + input);
  const entries = [];
  const skipped = new Set();
  scene.traverse(node => {
    const mesh = node.getMesh();
    if (!mesh) return;
    let name = node.getName();
    for (let p = node.getParentNode(); !name && p; p = p.getParentNode()) {
      name = p.getName();
    }
    const matrix = new Matrix4().fromArray(node.getWorldMatrix());
    for (const prim of mesh.listPrimitives()) {
      const key = name + '/' + (prim.getMaterial()?.getName() ?? '');
      const mode = prim.getMode();
      if (mode < 4) {
        const kind = mode === 0 ? '点' : '线';
        if (!skipped.has(kind)) console.warn('已跳过模型中的' + kind);
        skipped.add(kind);
        continue;
      }
      if (mode !== 4) throw Error(key + ' 使用了' + (mode === 5 ? '三角带' : '三角扇') + '，请先转为独立三角面');
      entries.push({ name, key, matrix, prim });
    }
  });
  return entries;
}

export async function listParts(input) {
  const rows = new Map();
  const point = new Vector3();
  const values = [];
  for (const { key, matrix, prim } of await primitives(input)) {
    const row = rows.get(key) ?? { key, triangles: 0, bounds: new Box3() };
    const positions = prim.getAttribute('POSITION');
    const indices = prim.getIndices()?.getArray();
    const count = indices?.length ?? positions.getCount();
    row.triangles += count / 3;
    for (let i = 0; i < count; i++) {
      positions.getElement(indices ? indices[i] : i, values);
      row.bounds.expandByPoint(point.fromArray(values).applyMatrix4(matrix));
    }
    rows.set(key, row);
  }
  for (const { key, triangles, bounds } of [...rows.values()].sort((a, b) => b.triangles - a.triangles)) {
    const ranges = ['x', 'y', 'z'].map(k => k + '=[' + bounds.min[k].toFixed(5) + ', ' + bounds.max[k].toFixed(5) + ']');
    console.log(key, triangles, '三角面', ranges.join(' '));
  }
}

function pattern(value, field, index) {
  try {
    if (typeof value === 'string') return new RegExp(value);
  } catch {
    // 在错误中保留配置项位置。
  }
  throw Error(field + ' 第 ' + (index + 1) + ' 条正则无效：' + value);
}

function readParts(entries, cfg, warp) {
  const rules = cfg.roles.map(([role, re], i) => [role, pattern(re, 'roles', i)]);
  const cuts = (cfg.remove ?? []).map(([re, bounds], i) => [pattern(re, 'remove', i), bounds]);
  const groups = {};
  for (const [role] of rules) {
    if (role === 'hide') continue;
    if (!['paint', 'glass', 'rim', 'rubber', 'trim', 'lamp', 'tail'].includes(role)) throw Error('未知类别 ' + role);
    groups[role] = {
      p: [],
      n: [],
      i: []
    };
  }
  const v = new Vector3();
  const turn = {
    '-x': 0,
    '+x': 2,
    '-z': 1,
    '+z': -1
  }[cfg.front];
  if (!Number.isInteger(turn) || !(cfg.length > 0)) throw Error('请检查 front 和 length');
  const rotation = new Matrix4().makeRotationY(turn * Math.PI / 2);
  rotation.elements = rotation.elements.map(Math.round);
  for (const { name, matrix, prim, key } of entries) {
    const mirrored = matrix.determinant() < 0;
    const boxes = cuts.filter(([re]) => re.test(name)).map(([, box]) => box);
    const role = rules.find(([, re]) => re.test(key))?.[0];
    if (!role) console.warn('未归类：' + key);
    if (!role || role === 'hide') continue;
    const group = groups[role];
    const positions = prim.getAttribute('POSITION');
    const normals = prim.getAttribute('NORMAL');
    const indices = prim.getIndices()?.getArray() ?? Uint32Array.from({
      length: positions.getCount()
    }, (_, i) => i);
    const values = [];
    const points = [];
    for (let i = 0; i < positions.getCount(); i++) {
      positions.getElement(i, values);
      v.fromArray(values).applyMatrix4(matrix);
      if (warp) points.push(Math.fround(v.x), Math.fround(v.y), Math.fround(v.z));
      else points.push(v.x, v.y, v.z);
    }
    const remap = new Map();
    function vertex(i) {
      if (remap.has(i)) return remap.get(i);
      const index = group.p.length / 3;
      remap.set(i, index);
      v.fromArray(points, 3 * i);
      if (warp) v.x = Math.fround(warp(v.x));
      v.applyMatrix4(rotation);
      group.p.push(v.x, v.y, v.z);
      if (!cfg.crease && normals) {
        normals.getElement(i, values);
        v.fromArray(values).transformDirection(matrix).applyMatrix4(rotation);
        group.n.push(v.x, v.y, v.z);
      } else group.rebuild = true;
      return index;
    }
    // MPV 的尺寸基准包含去件前的顶点，保持原有缩放和包围盒。
    if (warp || !boxes.length) {
      for (let i = 0; i < positions.getCount(); i++) vertex(i);
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i];
      const b = indices[i + 1];
      const c = indices[i + 2];
      if (boxes.some(box => [0, 1, 2].every(k => {
        const center = (points[3 * a + k] + points[3 * b + k] + points[3 * c + k]) / 3;
        return center >= box[k] && center <= box[k + 3];
      }))) continue;
      group.i.push(vertex(a), vertex(mirrored ? c : b), vertex(mirrored ? b : c));
    }
  }
  for (const role of ['paint', 'rubber']) {
    if (!groups[role]?.i.length) throw Error('未匹配到' + (role === 'paint' ? '车漆' : '轮胎'));
  }
  return groups;
}

function rebuildNormals(r, crease) {
  const n = r.p.length / 3;
  const id = new Map();
  const rep = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(r.p[3 * i] * 2e4)},${Math.round(r.p[3 * i + 1] * 2e4)},${Math.round(r.p[3 * i + 2] * 2e4)}`;
    let v = id.get(k);
    if (v === undefined) {
      v = id.size;
      id.set(k, v);
    }
    rep[i] = v;
  }
  const T = r.i.length / 3;
  const fn = new Float64Array(T * 3);
  const wt = new Float64Array(T * 3);
  // 在同位置的面角之间建链，按面面积和顶角加权，仅合并夹角内的法线。
  const head = new Int32Array(id.size).fill(-1);
  const next = new Int32Array(T * 3);
  for (let t = 0; t < T; t++) {
    const v = [0, 1, 2].map(k => r.i[3 * t + k]).map(i => [r.p[3 * i], r.p[3 * i + 1], r.p[3 * i + 2]]);
    const d = (a, b) => [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const e = d(v[0], v[1]);
    const f = d(v[0], v[2]);
    const g = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    const A = Math.hypot(...g) || 1e-20;
    for (let k = 0; k < 3; k++) {
      fn[3 * t + k] = g[k] / A;
      const x = d(v[k], v[(k + 1) % 3]);
      const y = d(v[k], v[(k + 2) % 3]);
      const l = Math.hypot(...x) * Math.hypot(...y) || 1e-20;
      wt[3 * t + k] = A * Math.acos(Math.max(-1, Math.min(1, (x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) / l)));
      const q = rep[r.i[3 * t + k]];
      next[3 * t + k] = head[q];
      head[q] = 3 * t + k;
    }
  }
  const P = [];
  const N = [];
  const I = [];
  for (let c = 0; c < T * 3; c++) {
    const t = c / 3 | 0;
    const i = r.i[c];
    let x = 0;
    let y = 0;
    let z = 0;
    for (let q = head[rep[i]]; q >= 0; q = next[q]) {
      const u = q / 3 | 0;
      if (fn[3 * u] * fn[3 * t] + fn[3 * u + 1] * fn[3 * t + 1] + fn[3 * u + 2] * fn[3 * t + 2] >= crease) {
        x += fn[3 * u] * wt[q];
        y += fn[3 * u + 1] * wt[q];
        z += fn[3 * u + 2] * wt[q];
      }
    }
    const l = Math.hypot(x, y, z) || 1;
    P.push(r.p[3 * i], r.p[3 * i + 1], r.p[3 * i + 2]);
    N.push(x / l, y / l, z / l);
    I.push(c);
  }
  r.p = P;
  r.n = N;
  r.i = I;
}

function mergeAndSimplify(R, cfg, sc, off) {
  const names = Object.keys(R);
  const budget = cfg.triangles ?? 200000;
  const total = Object.values(R).reduce((s, r) => s + r.i.length / 3, 0);
  const parts = [];
  let base = 0;
  const PP = [];
  const NN = [];
  const II = [];
  const crease = Math.cos((cfg.crease ?? 38) * Math.PI / 180);
  for (const role of names) {
    const r = R[role];
    if (!r.i.length) continue;
    if (r.rebuild) rebuildNormals(r, crease);
    const map = new Map();
    const remap = new Uint32Array(r.p.length / 3);
    const p = [];
    const n = [];
    for (let i = 0; i < remap.length; i++) {
      const q = [0, 1, 2].map(k => (r.p[3 * i + k] - off[k]) * sc);
      const k = q.map(x => Math.round(x * 2e4)).join() + '|' + [0, 1, 2].map(j => Math.round(r.n[3 * i + j] * 200)).join();
      let id = map.get(k);
      if (id === undefined) {
        id = p.length / 3;
        map.set(k, id);
        p.push(...q);
        n.push(r.n[3 * i], r.n[3 * i + 1], r.n[3 * i + 2]);
      }
      remap[i] = id;
    }
    let idx = Uint32Array.from(r.i, i => remap[i]);
    {
      const keep = [];
      for (let i = 0; i < idx.length; i += 3) {
        if (idx[i] !== idx[i + 1] && idx[i + 1] !== idx[i + 2] && idx[i] !== idx[i + 2]) keep.push(idx[i], idx[i + 1], idx[i + 2]);
      }
      idx = Uint32Array.from(keep);
    }
    if (total > budget) {
      const target = Math.floor(idx.length / 3 * budget / total) * 3;
      idx = MeshoptSimplifier.simplifyWithAttributes(
        idx, Float32Array.from(p), 3, Float32Array.from(n), 3,
        [.5, .5, .5], null, target, .002
      )[0];
    }
    const [re, cnt] = MeshoptEncoder.reorderMesh(idx, true, true);
    const P = new Float32Array(cnt * 3);
    const N = new Float32Array(cnt * 3);
    for (let i = 0; i < re.length; i++) {
      if (re[i] === 0xffffffff) continue;
      for (let k = 0; k < 3; k++) {
        P[3 * re[i] + k] = p[3 * i + k];
        N[3 * re[i] + k] = n[3 * i + k];
      }
    }
    parts.push({
      role,
      start: II.length,
      count: idx.length
    });
    for (const i of idx) {
      II.push(i + base);
    }
    for (const x of P) {
      PP.push(x);
    }
    for (const x of N) {
      NN.push(x);
    }
    base += cnt;
  }
  const pos = Float32Array.from(PP);
  const nor = Float32Array.from(NN);
  const idx = Uint32Array.from(II);
  const nv = base;
  return { pos, nor, idx, nv, parts };
}

function smoothOcclusion(ao, idx, nv) {
  for (let pass = 0; pass < 2; pass++) {
    const sum = new Float32Array(nv);
    const cnt = new Uint16Array(nv);
    const src = Uint8Array.from(ao);
    for (let i = 0; i < idx.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const a = idx[i + k];
        const b = idx[i + (k + 1) % 3];
        sum[a] += src[b];
        cnt[a]++;
        sum[b] += src[a];
        cnt[b]++;
      }
    }
    for (let i = 0; i < nv; i++) {
      if (cnt[i]) ao[i] = Math.round(src[i] * .5 + sum[i] / cnt[i] * .5);
    }
  }
}

function writeModel(out, { pos, nor, idx, nv, parts }, { port, paint }, half, ao, floor, fx, fz, pad) {
  // 12 bytes per vertex: position and occlusion in four int16, octahedral normal in two.
  const S = Math.max(...half);
  const q = new Int16Array(nv * 6);
  for (let i = 0; i < nv; i++) {
    for (let k = 0; k < 3; k++) {
      q[6 * i + k] = Math.round(pos[3 * i + k] / S * 32767);
    }
    q[6 * i + 3] = Math.round(ao[i] / 255 * 32767);
    let [x, y, z] = [nor[3 * i], nor[3 * i + 1], nor[3 * i + 2]];
    const l = Math.abs(x) + Math.abs(y) + Math.abs(z);
    x /= l;
    y /= l;
    if (z < 0) [x, y] = [(1 - Math.abs(y)) * (x < 0 ? -1 : 1), (1 - Math.abs(x)) * (y < 0 ? -1 : 1)];
    q[6 * i + 4] = Math.round(x * 32767);
    q[6 * i + 5] = Math.round(y * 32767);
  }
  const meta = {
    v: 1,
    scale: S,
    half,
    vertices: nv,
    indices: idx.length,
    parts,
    floor: [fx, fz, half[0] + pad, half[2] + pad],
    port,
    paint
  };
  const json = JSON.stringify(meta);
  const js = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const head = Buffer.alloc(8);
  head.write('CAR1', 0);
  head.writeUInt32LE(js.length, 4);
  const gz = gzipSync(Buffer.concat([head, js, Buffer.from(idx.buffer), Buffer.from(q.buffer), Buffer.from(floor.buffer)]), {
    level: 9
  });
  mkdirSync(dirname(out), {
    recursive: true
  });
  writeFileSync(out, gz);
  console.log(out, [half[0] * 2, half[2] * 2, half[1]].map(x => x.toFixed(4)).join(' × '), 'm,', idx.length / 3, '三角面,', gz.length, '字节');
}

export async function convert(input, cfg, out = 'src/assets/models/local/car.bin', warp) {
  const { port, paint } = cfg;
  if (!Number.isFinite(port?.x) || !Number.isFinite(port.y) || !['left', 'right'].includes(port.side)) throw Error('请检查充电口 port');
  if (!paint?.dark || !paint.light || ![paint.metalness, paint.roughness].every(x => x >= 0 && x <= 1)) throw Error('请检查车漆 paint');
  if (!Array.isArray(cfg.roles)) throw Error('请检查配置中的 roles 列表');
  await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready]);
  const R = readParts(await primitives(input), cfg, warp);
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (const r of Object.values(R)) {
    for (let i = 0; i < r.p.length; i++) {
      const k = i % 3;
      if (k !== 1 || r === R.rubber) mn[k] = Math.min(mn[k], r.p[i]);
      mx[k] = Math.max(mx[k], r.p[i]);
    }
  }
  const sc = cfg.length / (mx[0] - mn[0]);
  const off = [(mn[0] + mx[0]) / 2, mn[1], (mn[2] + mx[2]) / 2];
  const half = [cfg.length / 2, (mx[1] - mn[1]) * sc, (mx[2] - mn[2]) * sc / 2];
  const mesh = mergeAndSimplify(R, cfg, sc, off);
  const { pos, nor, idx, nv } = mesh;
  const RAYS = +(process.env.RAYS ?? 256);
  const pad = 1.6;
  const fx = 320;
  const fz = Math.round(320 * (half[2] + pad) / (half[0] + pad));
  const { ao, floor } = await rays({
    pos,
    nor,
    idx,
    nv,
    RAYS,
    fx,
    fz,
    hx: half[0] + pad,
    hz: half[2] + pad
  });
  smoothOcclusion(ao, idx, nv);
  writeModel(out, mesh, cfg, half, ao, floor, fx, fz, pad);
}
