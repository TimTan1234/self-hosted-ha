import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { convert, listParts } from './convert.mjs';
import { check } from './check.mjs';

function readConfig(file) {
  const text = readFileSync(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw Error(file + ' 不是有效的 JSON 文件');
  }
}

export async function main(args) {
  const [input, config, output] = args;
  try {
    if (!config) throw Error('用法：npm run car -- <car.glb> <car.json> [输出文件] 或 --list <car.glb> 或 --check <car.bin>');
    if (input === '--check') check(readFileSync(config));
    else if (input === '--list') await listParts(config);
    else await convert(input, readConfig(config), output);
    return 0;
  } catch (error) {
    if (error.code === 'ENOENT') console.error('文件不存在：' + error.path);
    else if (error.path) console.error('无法读写文件：' + error.path);
    else if (/[\u4e00-\u9fff]/.test(error.message)) console.error(error.message);
    else console.error('无法处理文件：' + (input.startsWith('--') ? config : input));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
