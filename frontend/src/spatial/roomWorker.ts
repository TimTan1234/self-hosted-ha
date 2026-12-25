import { readRoom } from './roomFile';

self.onmessage = async ({ data }) => {
  try {
    const room = await readRoom(data);
    const arrays = [...Object.values(room.mesh), ...room.maps.flat(), ...Object.values(room.ghost ?? {})];
    self.postMessage(room, { transfer: arrays.filter(Boolean).map(a => a.buffer) });
  } catch {
    self.postMessage(null);
  }
};
