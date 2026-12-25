import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const load = vi.hoisted(() => vi.fn());
vi.mock('@/spatial/garage', () => ({ load }));
vi.mock('@/views/RoomView.vue', () => ({ default: {} }));
vi.mock('@/components/RoomStage.vue', () => ({ default: {} }));
vi.mock('@/components/details/GarageStage.vue', () => ({ default: {} }));
vi.mock('@/components/details/GarageCanvas.vue', () => ({ default: {} }));

beforeEach(() => {
  vi.resetModules();
  load.mockReset().mockResolvedValue('car');
  vi.stubGlobal('requestIdleCallback', (run: () => void) => { run(); return 1; });
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'connection');
});

it('车的数据只解码一次，失败后可以重试', async () => {
  const { loadCar } = await import('@/utils/warm');
  load.mockRejectedValueOnce(new Error('offline'));
  await expect(loadCar()).rejects.toThrow('offline');
  expect(await loadCar()).toBe('car');
  expect(await loadCar()).toBe('car');
  expect(load).toHaveBeenCalledTimes(2);
});

it('没有车库或省流量时不加载车', async () => {
  const { warm } = await import('@/utils/warm');
  warm(false);
  Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true });
  warm(true);
  await new Promise(done => setTimeout(done, 50));
  expect(load).not.toHaveBeenCalled();
  Reflect.deleteProperty(navigator, 'connection');
  warm(true);
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
});
