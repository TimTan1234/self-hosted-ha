// Small BVH over a triangle soup, any-hit queries only. pos: Float32Array xyz per vertex, idx: Uint32Array.
export function buildBVH(pos, idx) {
  const n = idx.length / 3;
  const c = new Float32Array(n * 3);
  const bb = new Float32Array(n * 6);
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    order[i] = i;
    for (let k = 0; k < 3; k++) {
      const a = pos[idx[3 * i] * 3 + k];
      const b = pos[idx[3 * i + 1] * 3 + k];
      const d = pos[idx[3 * i + 2] * 3 + k];
      bb[6 * i + k] = Math.min(a, b, d);
      bb[6 * i + 3 + k] = Math.max(a, b, d);
      c[3 * i + k] = (a + b + d) / 3;
    }
  }
  const box = new Float32Array(n * 2 * 6);
  const link = new Int32Array(n * 2 * 2);
  let nodes = 1;
  const BINS = 16;
  const stack = [[0, 0, n]];
  while (stack.length) {
    const [id, lo, hi] = stack.pop();
    const b = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
    const cb = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
    for (let i = lo; i < hi; i++) {
      const t = order[i];
      for (let k = 0; k < 3; k++) {
        b[k] = Math.min(b[k], bb[6 * t + k]);
        b[k + 3] = Math.max(b[k + 3], bb[6 * t + 3 + k]);
        cb[k] = Math.min(cb[k], c[3 * t + k]);
        cb[k + 3] = Math.max(cb[k + 3], c[3 * t + k]);
      }
    }
    box.set(b, id * 6);
    if (hi - lo <= 4) {
      link[2 * id] = -lo - 1;
      link[2 * id + 1] = hi - lo;
      continue;
    }
    let best = 1e30;
    let ax = 0;
    let cut = 0;
    const area = q => {
      const x = q[3] - q[0];
      const y = q[4] - q[1];
      const z = q[5] - q[2];
      return x < 0 ? 0 : x * y + y * z + z * x;
    };
    for (let k = 0; k < 3; k++) {
      const w = cb[k + 3] - cb[k];
      if (w < 1e-7) continue;
      const cnt = new Uint32Array(BINS);
      const B = Array.from({
        length: BINS
      }, () => [1e9, 1e9, 1e9, -1e9, -1e9, -1e9]);
      for (let i = lo; i < hi; i++) {
        const t = order[i];
        const s = Math.min(BINS - 1, (c[3 * t + k] - cb[k]) / w * BINS | 0);
        cnt[s]++;
        const q = B[s];
        for (let m = 0; m < 3; m++) {
          q[m] = Math.min(q[m], bb[6 * t + m]);
          q[m + 3] = Math.max(q[m + 3], bb[6 * t + 3 + m]);
        }
      }
      const R = new Float64Array(BINS);
      const rc = new Uint32Array(BINS);
      let acc = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
      let cc = 0;
      const grow = (a, q) => {
        for (let m = 0; m < 3; m++) {
          a[m] = Math.min(a[m], q[m]);
          a[m + 3] = Math.max(a[m + 3], q[m + 3]);
        }
      };
      for (let s = BINS - 1; s > 0; s--) {
        grow(acc, B[s]);
        cc += cnt[s];
        R[s] = area(acc) * cc;
        rc[s] = cc;
      }
      acc = [1e9, 1e9, 1e9, -1e9, -1e9, -1e9];
      cc = 0;
      for (let s = 0; s < BINS - 1; s++) {
        grow(acc, B[s]);
        cc += cnt[s];
        if (!cc || !rc[s + 1]) continue;
        const cost = area(acc) * cc + R[s + 1];
        if (cost < best) {
          best = cost;
          ax = k;
          cut = cb[k] + (s + 1) * w / BINS;
        }
      }
    }
    let m = lo;
    if (best < 1e30) {
      for (let i = lo; i < hi; i++) {
        if (c[3 * order[i] + ax] < cut) {
          const t = order[i];
          order[i] = order[m];
          order[m++] = t;
        }
      }
    }
    if (m === lo || m === hi) m = lo + hi >> 1;
    link[2 * id] = nodes;
    link[2 * id + 1] = 0;
    stack.push([nodes, lo, m], [nodes + 1, m, hi]);
    nodes += 2;
  }
  // triangles in leaf order: v0, e1, e2
  const T = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    const t = order[i];
    const a = idx[3 * t] * 3;
    const b = idx[3 * t + 1] * 3;
    const d = idx[3 * t + 2] * 3;
    for (let k = 0; k < 3; k++) {
      T[9 * i + k] = pos[a + k];
      T[9 * i + 3 + k] = pos[b + k] - pos[a + k];
      T[9 * i + 6 + k] = pos[d + k] - pos[a + k];
    }
  }
  const st = new Int32Array(128);
  return function hit(ox, oy, oz, dx, dy, dz, tmax) {
    const ix = 1 / dx;
    const iy = 1 / dy;
    const iz = 1 / dz;
    let sp = 0;
    st[sp++] = 0;
    while (sp) {
      const id = st[--sp];
      const q = id * 6;
      let a = (box[q] - ox) * ix;
      let b = (box[q + 3] - ox) * ix;
      let lo = a < b ? a : b;
      let hi = a < b ? b : a;
      a = (box[q + 1] - oy) * iy;
      b = (box[q + 4] - oy) * iy;
      if (a > b) {
        const t = a;
        a = b;
        b = t;
      }
      if (a > lo) lo = a;
      if (b < hi) hi = b;
      a = (box[q + 2] - oz) * iz;
      b = (box[q + 5] - oz) * iz;
      if (a > b) {
        const t = a;
        a = b;
        b = t;
      }
      if (a > lo) lo = a;
      if (b < hi) hi = b;
      if (hi < 0 || lo > hi || lo > tmax) continue;
      const l = link[2 * id];
      if (l >= 0) {
        st[sp++] = l;
        st[sp++] = l + 1;
        continue;
      }
      for (let i = -l - 1, e = i + link[2 * id + 1]; i < e; i++) {
        const t = i * 9;
        const e1x = T[t + 3];
        const e1y = T[t + 4];
        const e1z = T[t + 5];
        const e2x = T[t + 6];
        const e2y = T[t + 7];
        const e2z = T[t + 8];
        const px = dy * e2z - dz * e2y;
        const py = dz * e2x - dx * e2z;
        const pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (det > -1e-12 && det < 1e-12) continue;
        const inv = 1 / det;
        const sx = ox - T[t];
        const sy = oy - T[t + 1];
        const sz = oz - T[t + 2];
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (d > 1e-5 && d < tmax) return true;
      }
    }
    return false;
  };
}
