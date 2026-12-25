interface Metadata {
  indices: number;
  vertices: number;
  scale: number;
  half: [number, number, number];
  floor: [number, number, number, number];
  parts: { role: 'paint'|'lamp'|'tail'|'glass'|'trim'|'rubber'|'rim'; start: number; count: number }[];
  port: { x: number; y: number; side: 'left'|'right' };
  paint: { dark: string; light: string; metalness: number; roughness: number };
}

const urls = import.meta.glob<string>('../assets/models/{local/car,car}.bin', {
  query: '?url', import: 'default', eager: true,
});

export async function load(signal: AbortSignal) {
  const url = urls['../assets/models/local/car.bin'] ?? urls['../assets/models/car.bin'];
  return loadModel(url, signal, decode);
}

export async function loadModel<T>(url: string, signal: AbortSignal, parse: (data: ArrayBuffer) => Promise<T>) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error('模型请求失败');
  const bytes = await response.arrayBuffer();
  try {
    return await parse(bytes);
  } catch (error) {
    // 服务器返回的首页也是 200，不能让 CacheFirst 在重试时一直返回它。
    if (!signal.aborted && 'caches' in globalThis) await caches.open('spatial').then(cache => cache.delete(url)).catch(() => {});
    throw error;
  }
}

export async function decode(data: ArrayBuffer) {
  const header = new Uint8Array(data);
  if (header[0] !== 31 || header[1] !== 139) throw Error('模型不是 gzip');
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
  const buf = await new Response(stream).arrayBuffer();
  const view = new DataView(buf);
  if (view.getUint32(0) !== 0x43415231) throw Error('缺少 CAR1 文件头');
  const length = view.getUint32(4, true);
  const meta: Metadata = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, length)));
  let offset = 8 + 4 * Math.ceil(length / 4);
  const indices = new Uint32Array(buf, offset, meta.indices);
  offset += indices.byteLength;
  const vertices = new Int16Array(buf, offset, meta.vertices * 6);
  offset += vertices.byteLength;
  const shadow = new Uint8Array(buf, offset, meta.floor[0] * meta.floor[1]);
  return { meta, indices, vertices, shadow };
}
