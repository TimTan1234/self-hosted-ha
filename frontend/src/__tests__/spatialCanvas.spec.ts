import { createPinia } from 'pinia';
import { defineComponent, h } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import { expect, it, vi } from 'vitest';
import { useSpatialCanvas } from '@/composables/useSpatialCanvas';

function visit(create: (canvas: HTMLCanvasElement, signal: AbortSignal) => Promise<{ cover(): void; dispose(): void }>, fallback = vi.fn(), shown = vi.fn(), keep?: string) {
  return mount(defineComponent({
    setup() {
      const { host } = useSpatialCanvas(create, fallback, shown, keep);
      return () => h('div', { ref: host });
    },
  }), { global: { plugins: [createPinia()] } });
}

it('第一次中断重建后，卸载时主动释放上下文不会触发第二次中断', async () => {
  vi.useFakeTimers();
  try {
    const fallback = vi.fn(), shown = vi.fn();
    const create = vi.fn(async (canvas: HTMLCanvasElement) => ({
      cover: vi.fn(),
      dispose() {
        if (create.mock.calls.length > 1) canvas.dispatchEvent(new Event('webglcontextlost'));
      },
    }));
    const wrapper = visit(create, fallback, shown);
    await flushPromises();
    const canvas = wrapper.element.querySelector('canvas')!;
    canvas.dispatchEvent(new Event('webglcontextlost'));
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    await flushPromises();
    expect(create).toHaveBeenCalledTimes(2);
    // Only a visit is an entrance, not the repair after a lost context.
    expect(shown).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    await vi.advanceTimersByTimeAsync(400);
    expect(fallback).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('离开后保留画布，再次打开不重建；保留时丢失上下文则下次重建', async () => {
  const dispose = vi.fn(), shown = vi.fn(), fallback = vi.fn();
  const create = vi.fn(async (_: HTMLCanvasElement) => ({ cover: vi.fn(), dispose }));
  const first = visit(create, fallback, shown, 'test');
  await flushPromises();
  const canvas = first.element.querySelector('canvas')!;
  first.unmount();
  expect(dispose).not.toHaveBeenCalled();

  const second = visit(create, fallback, shown, 'test');
  expect(second.element.querySelector('canvas')).toBe(canvas);
  expect(shown).toHaveBeenCalledTimes(2);
  expect(create).toHaveBeenCalledTimes(1);
  second.unmount();

  canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(dispose).toHaveBeenCalledTimes(1);
  const third = visit(create, fallback, shown, 'test');
  await flushPromises();
  expect(third.element.querySelector('canvas')).not.toBe(canvas);
  expect(create).toHaveBeenCalledTimes(2);
  expect(fallback).not.toHaveBeenCalled();
  third.unmount();
});

it('没有保留名称的画布随页面释放', async () => {
  vi.useFakeTimers();
  try {
    const dispose = vi.fn();
    const wrapper = visit(async () => ({ cover: vi.fn(), dispose }));
    await flushPromises();
    wrapper.unmount();
    expect(dispose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(399);
    expect(dispose).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(dispose).toHaveBeenCalledTimes(1);

    let signal!: AbortSignal;
    let resolveLate!: (stage: { cover(): void; dispose(): void }) => void;
    const lateDispose = vi.fn(), fallback = vi.fn();
    const pending = visit((_canvas, abortSignal) => {
      signal = abortSignal;
      return new Promise(resolve => { resolveLate = resolve; });
    }, fallback);
    expect(signal.aborted).toBe(false);
    pending.unmount();
    expect(signal.aborted).toBe(true);
    resolveLate({ cover: vi.fn(), dispose: lateDispose });
    await flushPromises();
    expect(lateDispose).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
  } finally {
    vi.useRealTimers();
  }
});

it('建好前离开不回退、不保留，立即重进正常挂载', async () => {
  let resolveFirst!: (stage: { cover(): void; dispose(): void }) => void;
  const firstDispose = vi.fn(), secondDispose = vi.fn(), fallback = vi.fn(), shown = vi.fn();
  const create = vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
    .mockImplementationOnce(async () => ({ cover: vi.fn(), dispose: secondDispose }));

  const first = visit(create, fallback, shown, 'early-leave');
  first.unmount();

  const second = visit(create, fallback, shown, 'early-leave');
  await flushPromises();
  expect(shown).toHaveBeenCalledTimes(1);
  expect(fallback).not.toHaveBeenCalled();

  resolveFirst({ cover: vi.fn(), dispose: firstDispose });
  await flushPromises();
  expect(firstDispose).toHaveBeenCalledTimes(1);
  expect(secondDispose).not.toHaveBeenCalled();

  const canvas = second.element.querySelector('canvas')!;
  second.unmount();
  // Clean up parked entry so it does not leak across tests.
  canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(secondDispose).toHaveBeenCalledTimes(1);
});

it('中断重建期间旧启动晚返回不会把 ready 改回 false', async () => {
  let finishFirstStart!: () => void;
  const firstDispose = vi.fn(), secondDispose = vi.fn(), fallback = vi.fn(), shown = vi.fn();
  const create = vi.fn()
    .mockImplementationOnce(async () => ({
      cover: vi.fn(),
      dispose: firstDispose,
      start: () => new Promise<void>(resolve => { finishFirstStart = resolve; }),
    }))
    .mockImplementationOnce(async () => ({
      cover: vi.fn(),
      dispose: secondDispose,
      start: async () => {},
    }));

  const wrapper = visit(create, fallback, shown, 'late-start');
  await flushPromises();
  const canvas = wrapper.element.querySelector('canvas')!;
  canvas.dispatchEvent(new Event('webglcontextlost'));
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  await flushPromises();
  finishFirstStart();
  await flushPromises();

  wrapper.unmount();
  expect(firstDispose).toHaveBeenCalledTimes(1);
  expect(secondDispose).not.toHaveBeenCalled();
  canvas.dispatchEvent(new Event('webglcontextlost'));
  expect(secondDispose).toHaveBeenCalledTimes(1);
});
