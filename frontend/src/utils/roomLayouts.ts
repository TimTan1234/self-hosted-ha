import type { Device } from '@/api/types';
import type { Layout } from './room3d';

export const layouts = import.meta.glob<Layout>('../assets/rooms/{*,local/*}.json', { eager: true, import: 'default' });
const paths = Object.keys(import.meta.glob('../assets/rooms/{*,local/*}.bin'));
const models = Object.fromEntries(paths.map(path => [path, path]));

export function matchLayout(id: string, devices: Device[], files = { layouts, models }) {
  for (const dir of ['local/', '']) {
    const path = '../assets/rooms/' + dir + id;
    const layout = files.layouts[path + '.json'];
    if (
      files.models[path + '.bin'] &&
      layout?.room === id &&
      !Array.isArray(layout.rooms) &&
      layout.devices.some(p => devices.some(d => d.alias === p.alias))
    ) return { layout, path };
  }
}

export function matchWholeLayout(devices: Device[], files = { layouts, models }) {
  const entries = Object.entries(files.layouts).sort(([a], [b]) =>
    Number(b.includes('/local/')) - Number(a.includes('/local/')) || a.localeCompare(b),
  );
  for (const [jsonPath, layout] of entries) {
    if (!Array.isArray(layout?.rooms)) continue;
    const path = jsonPath.replace(/\.json$/, '');
    if (
      files.models[path + '.bin'] &&
      layout.devices.some(p => devices.some(d => d.alias === p.alias))
    ) return { layout, path };
  }
}
