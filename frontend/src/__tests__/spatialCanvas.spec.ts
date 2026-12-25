import { createPinia } from 'pinia';
import { defineComponent, h } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import { expect, it, vi } from 'vitest';
import { useSpatialCanvas } from '@/composables/useSpatialCanvas';

it('第一次中断重建后，卸载时主动释放上下文不会触发第二次中断', async () => {
  const fallback = vi.fn();
  const create = vi.fn(async (canvas: HTMLCanvasElement) => ({
    cover: vi.fn(),
    dispose() {
      if (create.mock.calls.length > 1) canvas.dispatchEvent(new Event('webglcontextlost'));
    },
  }));
  const component = defineComponent({
    setup() {
      const { canvas } = useSpatialCanvas(create, fallback);
      return () => h('canvas', { ref: canvas });
    },
  });
  const wrapper = mount(component, { global: { plugins: [createPinia()] } });
  await flushPromises();
  await wrapper.trigger('webglcontextlost');
  await wrapper.trigger('webglcontextrestored');
  await flushPromises();
  expect(create).toHaveBeenCalledTimes(2);
  wrapper.unmount();
  expect(fallback).not.toHaveBeenCalled();
});
