import type { Device } from '@/api/types';
import { matchLayout, matchWholeLayout, layouts } from './roomLayouts';

const models = import.meta.glob<string>('../assets/rooms/{*,local/*}.bin', { query: '?url', eager: true, import: 'default' });
export function roomLayout(id: string, devices: Device[], files = { layouts, models }) {
  const match = matchLayout(id, devices, files);
  if (match) return { layout: match.layout, url: files.models[match.path + '.bin'] };
}

export function wholeLayout(devices: Device[], files = { layouts, models }) {
  const match = matchWholeLayout(devices, files);
  if (match) return { layout: match.layout, url: files.models[match.path + '.bin'] };
}
