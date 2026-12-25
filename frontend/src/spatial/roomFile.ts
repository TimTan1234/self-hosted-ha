import { glowChannel } from '@/utils/glow';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

interface Plane {
  max: number[]; nu: number; nv: number; step: number; albedo: number;
  o: number[]; u: number[]; v: number[];
  poly?: [number, number][];
  cells?: [number, number, number, number][];
}

export interface Header {
  version: number; parts: Record<string, number>;
  size: number[]; lo: number[]; span: number; wall: number;
  window?: { y0: number; y1: number; z0: number; z1: number };
  gv?: number; gi?: number;
  ni: number; nv: number; width: number; L: number;
  planes: Plane[]; mats: { albedo: number; glow?: [number, number] }[];
  lay: Record<string, number>; glow?: Record<string, number>; max: number[];
  half?: number; morph?: string;
}

export function ghostOpacity(condition: number, on: boolean) {
  if (!condition) return 1;
  if (condition === 1) return on ? 0 : 1;
  return on ? condition / 65535 : 0;
}

export async function readRoom(bytes: ArrayBuffer) {
  const u = new Uint8Array(bytes);
  if (u[0] !== 31 || u[1] !== 139 || u.length > 3_000_000) throw Error('房间模型格式错误');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const raw = await new Response(stream).arrayBuffer();
  const view = new DataView(raw);
  if (view.getUint32(0) !== 0x524f4f4d) throw Error('缺少 ROOM 文件头');
  const length = view.getUint32(4, true);
  const S: Header = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 8, length)));
  if (S.version !== 1) throw Error('未知房间版本');
  if (S.planes.some(p => !Array.isArray(p.max) || p.max.length !== S.L || !p.max.every(Number.isFinite)))
    throw Error('平面光照范围错误');
  const triangles = (S.ni + (S.gi ?? 0)) / 3 + (S.window ? 2 : 0) + S.planes.reduce((n, p) =>
    n + (p.poly ? p.poly.length - 2 : (p.cells?.length ?? 1) * 2), 0);
  if (triangles > 350000 || S.nv + (S.gv ?? 0) > 1050000 || S.planes.length + 1 + Number(!!S.window) > 10 ||
      ![4,8,12].includes(S.width) || S.L > S.width) throw Error('房间超出预算');
  const part: Record<string, Uint8Array> = {};
  let at = 8 + length;
  for (const [key, n] of Object.entries(S.parts)) {
    part[key] = new Uint8Array(raw, at, n);
    at += (n + 3) & ~3;
  }
  if (at > raw.byteLength) throw Error('房间文件不完整');
  await MeshoptDecoder.ready;
  const index = new Uint32Array(S.ni);
  MeshoptDecoder.decodeIndexBuffer(new Uint8Array(index.buffer), S.ni, 4, part.index);
  const vertex = new Uint16Array(S.nv * 4);
  MeshoptDecoder.decodeVertexBuffer(new Uint8Array(vertex.buffer), S.nv, 8, part.vertex);
  const light = new Uint8Array(S.nv * S.width);
  MeshoptDecoder.decodeVertexBuffer(light, S.nv, S.width, part.light);
  const morph = part.morph && new Int16Array(S.nv * 4);
  if (morph) MeshoptDecoder.decodeVertexBuffer(new Uint8Array(morph.buffer), S.nv, 8, part.morph);
  const material = new Uint8Array(S.nv * 4);
  for (let i = 0; i < vertex.length; i += 4) {
    const { albedo, glow } = S.mats[vertex[i + 3]];
    material[i] = Math.round(albedo * 255);
    material[i + 1] = glow ? glowChannel(glow[0], S.L) : 255;
    material[i + 2] = glow ? Math.round(glow[1] * 40) : 0;
  }
  // 每个通道存的是相对左、上邻点均值的差，按 RGBA 交错复原。
  let offset = 0;
  const maps = S.planes.map(({ nu, nv }) => {
    if (offset + nu * nv * S.L > part.planes.length) throw Error('光照贴图不完整');
    const textures = Array.from({ length: S.width / 4 }, () => new Uint8Array(nu * nv * 4));
    for (let m = 0; m < S.L; m++) {
      const d = textures[m >> 2];
      for (let y = 0, i = m & 3; y < nv; y++) for (let x = 0; x < nu; x++, i += 4) {
        const up = y ? d[i - 4 * nu] : 0;
        const left = x ? d[i - 4] : up;
        d[i] = part.planes[offset++] + (y ? (left + up) >> 1 : left);
      }
    }
    return textures;
  });
  const ghost = S.gv && S.gi ? {
    opacity: new Float32Array(S.gv * 2),
    index: new Uint32Array(S.gi), vertex: new Uint16Array(S.gv * 4), normal: new Int8Array(S.gv * 4),
  } : undefined;
  if (ghost) {
    MeshoptDecoder.decodeIndexBuffer(new Uint8Array(ghost.index.buffer), ghost.index.length, 4, part.gindex);
    MeshoptDecoder.decodeVertexBuffer(new Uint8Array(ghost.vertex.buffer), ghost.vertex.length / 4, 8, part.gvertex);
    MeshoptDecoder.decodeVertexBuffer(new Uint8Array(ghost.normal.buffer), ghost.normal.length / 4, 4, part.gnormal);
    for (let i = 0; i < ghost.vertex.length / 4; i++) {
      const w = ghost.vertex[i * 4 + 3];
      ghost.opacity[i * 2] = ghostOpacity(w, false);
      ghost.opacity[i * 2 + 1] = ghostOpacity(w, true);
    }
  }
  return { S, ghost, mesh: { index, vertex, material, light, morph }, maps };
}
export type RoomData = Awaited<ReturnType<typeof readRoom>>;
