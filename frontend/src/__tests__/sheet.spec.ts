import { beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { mount, flushPromises } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import Sheet from '@/components/Sheet.vue';

beforeEach(() => {
  setActivePinia(createPinia());
  Element.prototype.getAnimations ??= () => [];
});

it.each(['bottom', 'right'])('returns focus after closing a %s sheet', async side => {
  const media = vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: side === 'right', addEventListener: vi.fn(), removeEventListener: vi.fn(),
  } as unknown as MediaQueryList);
  const view = mount(defineComponent({
    components: { Sheet },
    setup: () => ({ open: ref(false), trigger: ref<HTMLButtonElement>() }),
    template: `<button ref="trigger" @click="open = true">定时</button>
      <Sheet v-model:open="open" title="定时" :trigger="trigger"><button>设置</button></Sheet>`,
  }), { attachTo: document.body });
  try {
    const trigger = view.get('button');
    (trigger.element as HTMLElement).focus();
    await trigger.trigger('click');
    await flushPromises();
    await vi.waitFor(() => expect(document.activeElement?.closest('.sheet')).toBeTruthy());
    expect(document.querySelector('.sheet')?.getAttribute('data-side')).toBe(side);
    document.querySelector<HTMLButtonElement>('.sheet [aria-label="关闭"]')!.click();
    await vi.waitFor(() => expect(document.activeElement === trigger.element).toBe(true));
  } finally {
    view.unmount();
    media.mockRestore();
  }
});

it.each([false, true])('emits back without closing the sheet (wide=%s)', async wide => {
  const media = vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: wide, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  } as unknown as MediaQueryList);
  const view = mount(Sheet, { props: { open: true, title: '新建配对', back: true } });
  try {
    await flushPromises();
    const sheet = document.querySelector('.sheet')!;
    expect(sheet.querySelector('[aria-label="关闭"]') !== null).toBe(!wide);
    sheet.querySelector<HTMLButtonElement>('.sheet-head [aria-label="返回"]')!.click();
    expect(view.emitted('back')).toEqual([[]]);
    expect(view.emitted('update:open')).toBeUndefined();
  } finally {
    view.unmount();
    media.mockRestore();
  }
});
