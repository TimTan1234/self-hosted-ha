import { gunzipSync } from 'node:zlib';
import { Triangle, Vector3 } from 'three';

export function check(file) {
  if (file.length > 3_000_000) throw Error('文件超过 3 MB');
  const data = gunzipSync(file);
  if (data.toString('ascii', 0, 4) !== 'CAR1') throw Error('缺少 CAR1 文件头');
  const end = 8 + data.readUInt32LE(4);
  const { parts, scale, indices, vertices, port, floor } = JSON.parse(data.toString('utf8', 8, end));
  if (parts.length > 8) throw Error('绘制次数超过 8');
  const start = data.byteOffset + Math.ceil(end / 4) * 4;
  const ids = new Uint32Array(data.buffer, start, indices);
  const points = new Int16Array(data.buffer, start + ids.byteLength, vertices * 6);
  if (points.byteOffset + points.byteLength + floor[0] * floor[1] !== data.byteOffset + data.length) {
    throw Error('模型长度不符');
  }
  const side = port.side === 'left' ? 1 : -1;
  const triangle = new Triangle();
  const corners = [triangle.a, triangle.b, triangle.c];
  const target = new Vector3(port.x, port.y, 0);
  const closest = new Vector3();
  let bottom = Infinity;
  let distance = Infinity;
  for (const part of parts) {
    for (let i = part.start; i < part.start + part.count; i += 3) {
      for (let k = 0; k < 3; k++) {
        const point = corners[k].fromArray(points, ids[i + k] * 6).multiplyScalar(scale / 32767);
        if (part.role === 'rubber') bottom = Math.min(bottom, point.y);
      }
      // 与车库一样沿侧向定位，配置只给出 x、y 和左右侧。
      if (corners.every(p => side * p.z < 0)) continue;
      for (const point of corners) point.z = 0;
      triangle.closestPointToPoint(target, closest);
      const gap = closest.distanceTo(target);
      if (gap < distance) distance = gap;
    }
  }
  console.log('轮胎最低点', bottom * 1000, 'mm，充电口偏差', distance * 1000, 'mm，绘制', parts.length, '次，', file.length, '字节');
  if (!(bottom >= 0 && bottom <= .002)) throw Error('轮胎最低点超出 0 到 2 mm');
  if (!(distance < .005)) throw Error('充电口到车身表面须小于 5 mm');
}
