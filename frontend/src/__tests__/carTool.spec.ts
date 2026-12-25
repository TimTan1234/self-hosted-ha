// @vitest-environment node
import { main } from '../../tools/car/car.mjs';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Document, NodeIO } from '@gltf-transform/core';
import { BoxGeometry } from 'three';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { decode } from '@/spatial/load';

const dir = mkdtempSync('/tmp/car-test-');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
  vi.stubEnv('RAYS', '4');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); });

async function build(front: string, wheels = true, y = .8, modes: (0 | 1 | 2 | 3 | 5 | 6)[] = []) {
  const doc = new Document();
  const scene = doc.createScene();
  const buffer = doc.createBuffer();
  const root = doc.createNode();
  const angle = ['-x', '+z', '+x', '-z'].indexOf(front) * Math.PI / 4;
  root.setRotation([0, Math.sin(angle), 0, Math.cos(angle)]).setTranslation([3, 2, 1]);
  scene.addChild(root);
  function box(name: string, x: number, y: number, length: number, height: number) {
    const cube = new BoxGeometry(length, height, 1);
    const position = doc.createAccessor().setType('VEC3').setBuffer(buffer).setArray(Float32Array.from(cube.attributes.position.array));
    const indices = doc.createAccessor().setType('SCALAR').setBuffer(buffer).setArray(Uint32Array.from(cube.index!.array));
    const primitive = doc.createPrimitive().setAttribute('POSITION', position).setIndices(indices);
    if (name === 'body') {
      for (const mode of modes) {
        primitive.setMode(mode);
        root.addChild(doc.createNode('outline').setMesh(doc.createMesh().addPrimitive(primitive.clone())));
      }
      primitive.setMode(4);
    }
    root.addChild(doc.createNode(name).setTranslation([x, y, 0]).setMesh(doc.createMesh().addPrimitive(primitive)));
  }
  box('body', 0, 1, 4, 1);
  box('headlight', -1.8, 1.6, .2, .2);
  if (wheels) for (const x of [-1, 1]) box('wheel', x, .25, .5, .5);
  const base = dir + '/' + front + wheels + y;
  await new NodeIO().write(base + '.glb', doc);
  const config = {
    front, length: 4, crease: 38, port: { x: 0, y, side: 'left' },
    paint: { dark: '#111111', light: '#eeeeee', metalness: .5, roughness: .3 },
    roles: [['paint', '^body/'], ['lamp', '^headlight/'], ['rubber', '^wheel/']],
  };
  writeFileSync(base + '.json', JSON.stringify(config));
  const output = base + '.bin';
  return { output, config, args: [base + '.glb', base + '.json', output] };
}

it.each(['+x', '-x', '+z', '-z'])('转换车头朝 %s 的模型并用车库加载', async front => {
  const { output, config, args } = await build(front);
  expect(await main(args)).toBe(0);
  const { meta, vertices, indices, shadow } = await decode(new Uint8Array(readFileSync(output)).buffer);
  expect(meta.port).toEqual(config.port);
  expect(meta.paint).toEqual(config.paint);
  expect(meta.floor[0]).toBe(320);
  expect(shadow.length).toBe(320 * meta.floor[1]);
  expect(meta.parts.length).toBe(3);
  const lamp = meta.parts.find(part => part.role === 'lamp')!;
  for (const id of indices.slice(lamp.start, lamp.start + lamp.count)) {
    expect(vertices[6 * id] * meta.scale / 32767).toBeLessThan(-1.69);
  }
  const checked = await main(['--check', output]);
  expect(checked).toBe(0);
});

it('缺少轮胎时不写文件', async () => {
  const { args, output } = await build('-x', false);
  expect(await main(args)).toBe(1);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('轮胎'));
  expect(existsSync(output)).toBe(false);
});

it('拒绝高出车身 2 cm 的充电口', async () => {
  const { output, args } = await build('-x', true, 1.52);
  expect(await main(args)).toBe(0);
  const checked = await main(['--check', output]);
  expect(checked).toBe(1);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining('充电口'));
});

it('按面数列出同名部件的合计和世界坐标范围', async () => {
  const { args } = await build('-x');
  expect(await main(['--list', args[0]])).toBe(0);
  expect(console.log).toHaveBeenCalledTimes(3);
  expect(console.log).toHaveBeenNthCalledWith(1, 'wheel/', 24, '三角面',
    'x=[1.75000, 4.25000] y=[2.00000, 2.50000] z=[0.50000, 1.50000]');
});

it('跳过点和各种描边线，每类仅提示一次', async () => {
  const { args } = await build('-x', true, .8, [0, 0, 1, 2, 3]);
  expect(await main(args)).toBe(0);
  expect(console.warn).toHaveBeenCalledTimes(2);
  expect(console.warn).toHaveBeenCalledWith('已跳过模型中的点');
  expect(console.warn).toHaveBeenCalledWith('已跳过模型中的线');
});

it.each([5, 6] as const)('拒绝非独立三角面模式 %i', async mode => {
  const { args } = await build('-x', true, .8, [mode]);
  expect(await main(args)).toBe(1);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining(mode === 5 ? '三角带' : '三角扇'));
});

it('读取失败时指出文件或规则位置', async () => {
  const { args, config } = await build('-x');
  const [model, json] = args;
  expect(await main(['--list', model + '.missing'])).toBe(1);
  expect(console.error).toHaveBeenLastCalledWith('文件不存在：' + model + '.missing');
  writeFileSync(json, '{');
  expect(await main(args)).toBe(1);
  expect(console.error).toHaveBeenLastCalledWith(json + ' 不是有效的 JSON 文件');
  config.roles[1][1] = '[';
  writeFileSync(json, JSON.stringify(config));
  expect(await main(args)).toBe(1);
  expect(console.error).toHaveBeenLastCalledWith('roles 第 2 条正则无效：[');
  writeFileSync(model, 'invalid');
  expect(await main(args)).toBe(1);
  expect(console.error).toHaveBeenLastCalledWith('无法读取 GLB 模型：' + model);
});
