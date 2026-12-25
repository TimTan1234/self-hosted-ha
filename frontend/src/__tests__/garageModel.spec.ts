// @vitest-environment node
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { decode } from '@/spatial/load';

const model = new Uint8Array(readFileSync('src/assets/models/car.bin'));

it('解开默认车模', async () => {
  const { meta, shadow, indices, vertices } = await decode(model.buffer);
  expect(indices.length).toBe(meta.indices);
  expect(vertices.length).toBe(meta.vertices * 6);
  expect(shadow.length).toBe(meta.floor[0] * meta.floor[1]);
  expect(meta.parts.some(part => part.role === 'paint')).toBe(true);
});
it('拒绝首页', async () => {
  await expect(decode(new TextEncoder().encode('<html>').buffer)).rejects.toThrow('gzip');
});
it('拒绝截断的模型', async () => {
  await expect(decode(model.slice(0, -30).buffer)).rejects.toThrow();
});
it('核验解压后的文件头', async () => {
  await expect(decode(new Uint8Array(gzipSync('CAR2xxxx')).buffer)).rejects.toThrow('CAR1');
});

it.each([60, 90, 120])('%i Hz 刷新含计时抖动时，充电每秒绘制 29 至 31 帧', async hz => {
  const { frameDue } = await import('@/spatial/view');
  let last = 0;
  let count = 0;
  for (let i = 1; i <= hz * 2; i++) {
    const now = i * 1000 / hz + Math.sin(i * 1.7) * 1.5;
    if (frameDue(now - last, 1000 / 30)) {
      count++;
      last = now;
    }
  }
  expect(count / 2).toBeGreaterThanOrEqual(29);
  expect(count / 2).toBeLessThanOrEqual(31);
});
