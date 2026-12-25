// npm run room -- <scene.mjs> <out.bin>
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bake } from './bake.mjs';

const [file, out] = process.argv.slice(2);
if (!out) {
  console.error('用法：npm run room -- <场景.mjs> <输出.bin>');
  process.exit(1);
}
const { default: build, morph } = await import(pathToFileURL(resolve(file)));
await bake(build, out, { morph });
