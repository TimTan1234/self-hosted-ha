// Occlusion per vertex and on the floor, spread over worker threads. Same result for any thread count.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { buildBVH } from './bvh.mjs';
const mix = i => {
  let s = Math.imul(i + 1, 0x9e3779b1);
  s = Math.imul(s ^ s >>> 15, 0x85ebca77);
  s = Math.imul(s ^ s >>> 13, 0xc2b2ae3d);
  return ((s ^ s >>> 16) >>> 0) / 4294967296;
};
function work({
  pos,
  nor,
  idx,
  nv,
  RAYS,
  fx,
  fz,
  hx,
  hz,
  ao,
  floor,
  step,
  k: me
}) {
  const hit = buildBVH(pos, idx);
  const TAU = Math.PI * 2;
  for (let i = me; i < nv; i += step) {
    const nx = nor[3 * i];
    const ny = nor[3 * i + 1];
    const nz = nor[3 * i + 2];
    const s = nz >= 0 ? 1 : -1;
    const a = -1 / (s + nz);
    const b = nx * ny * a;
    const ax = 1 + s * nx * nx * a;
    const ay = s * b;
    const az = -s * nx;
    const bx = b;
    const by = s + ny * ny * a;
    const bz = -ny;
    const ox = pos[3 * i] + nx * .003;
    const oy = pos[3 * i + 1] + ny * .003;
    const oz = pos[3 * i + 2] + nz * .003;
    const j = mix(i * 2);
    const jj = mix(i * 2 + 1);
    let open = 0;
    for (let k = 0; k < RAYS; k++) {
      const u = (k + j) / RAYS;
      const f = TAU * ((k * .61803399 + jj) % 1);
      const r = Math.sqrt(u);
      const x = r * Math.cos(f);
      const y = r * Math.sin(f);
      const z = Math.sqrt(1 - u);
      const dy = x * ay + y * by + z * ny;
      const far = .9 * ((k * .75487767 + j) % 1);
      if (oy + dy * far < 0) continue; /* the floor is an occluder too */
      if (!hit(ox, oy, oz, x * ax + y * bx + z * nx, dy, x * az + y * bz + z * nz, far)) open++;
    }
    ao[i] = Math.round(open / RAYS * 255);
  }
  const FR = RAYS * 4;
  for (let q = me; q < fx * fz; q += step) {
    const x = q % fx;
    const z = q / fx | 0;
    const px = ((x + .5) / fx * 2 - 1) * hx;
    const pz = ((z + .5) / fz * 2 - 1) * hz;
    const j = mix(q * 2 + 7);
    const jj = mix(q * 2 + 8);
    let open = 0;
    for (let k = 0; k < FR; k++) {
      const u = (k + j) / FR;
      const f = TAU * ((k * .61803399 + jj) % 1);
      const r = Math.sqrt(u);
      if (!hit(px, .0015, pz, r * Math.cos(f), Math.sqrt(1 - u), r * Math.sin(f), 20)) open++;
    }
    floor[q] = Math.round(open / FR * 255);
  }
}
if (!isMainThread) {
  work(workerData);
  parentPort.postMessage(1);
}
export async function rays(d, step = +(process.env.THREADS ?? 3)) {
  const share = a => {
    const s = new a.constructor(new SharedArrayBuffer(a.byteLength));
    s.set(a);
    return s;
  };
  const ao = new Uint8Array(new SharedArrayBuffer(d.nv));
  const floor = new Uint8Array(new SharedArrayBuffer(d.fx * d.fz));
  const w = {
    ...d,
    pos: share(d.pos),
    nor: share(d.nor),
    idx: share(d.idx),
    ao,
    floor,
    step
  };
  await Promise.all(Array.from({
    length: step
  }, (_, k) => new Promise((ok, no) => new Worker(fileURLToPath(import.meta.url), {
    workerData: {
      ...w,
      k
    }
  }).once('message', ok).once('error', no))));
  return {
    ao: Uint8Array.from(ao),
    floor: Uint8Array.from(floor)
  };
}
