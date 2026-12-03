import { deflateSync } from 'node:zlib';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/** Generate a valid uncompressed/deflated RGBA gradient PNG buffer for wallpaper upload tests. */
export function makeGradientPng(
  width: number,
  height: number,
  topRgb: [number, number, number],
  bottomRgb: [number, number, number],
): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter none
    const ty = height > 1 ? y / (height - 1) : 0;
    for (let x = 0; x < width; x += 1) {
      const tx = width > 1 ? x / (width - 1) : 0;
      const mountainY =
        0.58 +
        0.09 * Math.sin(tx * Math.PI * 2.4 + 0.5) +
        0.05 * Math.cos(tx * Math.PI * 5.2);
      const ridge2Y =
        0.74 +
        0.06 * Math.cos(tx * Math.PI * 3.1) +
        0.03 * Math.sin(tx * Math.PI * 7.0);
      let r = topRgb[0] + (bottomRgb[0] - topRgb[0]) * Math.pow(ty, 0.85);
      let g = topRgb[1] + (bottomRgb[1] - topRgb[1]) * Math.pow(ty, 0.85);
      let b = topRgb[2] + (bottomRgb[2] - topRgb[2]) * Math.pow(ty, 0.85);
      if (ty > ridge2Y) {
        r = 20;
        g = 17;
        b = 22;
      } else if (ty > mountainY) {
        r = 38;
        g = 30;
        b = 36;
      }
      const px = rowOff + 1 + x * 4;
      raw[px] = Math.max(0, Math.min(255, Math.round(r)));
      raw[px + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[px + 2] = Math.max(0, Math.min(255, Math.round(b)));
      raw[px + 3] = 255;
    }
  }

  const idat = deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
