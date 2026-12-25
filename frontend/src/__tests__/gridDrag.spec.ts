import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { useGridDrag } from '@/composables/useGridDrag';

function createRect(x: number, y: number, w = 100, h = 80): DOMRect {
  return {
    x,
    y,
    left: x,
    top: y,
    right: x + w,
    bottom: y + h,
    width: w,
    height: h,
    toJSON: () => ({}),
  } as DOMRect;
}

function setupGrid(drop = vi.fn(), cancel = vi.fn()) {
  let api!: ReturnType<typeof useGridDrag>;
  const comp = defineComponent({
    setup() {
      api = useGridDrag(() => true, drop, cancel);
      return () =>
        h(
          'div',
          [0, 1, 2, 3].map(idx =>
            h('div', {
              class: 'slot',
              'data-idx': idx,
              ref: el => api.setTileSlotRef(idx, el),
              style: api.tileDragStyle(idx),
            }),
          ),
        );
    },
  });
  const wrapper = mount(comp);
  const slots = wrapper.findAll('.slot');
  const coords = [
    [0, 0],
    [110, 0],
    [220, 0],
    [330, 0],
  ];
  slots.forEach((slot, idx) => {
    const [x, y] = coords[idx]!;
    vi.spyOn(slot.element, 'getBoundingClientRect').mockReturnValue(createRect(x, y));
  });
  const pointer = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true });
    Object.defineProperty(event, 'pointerId', { value: 1 });
    window.dispatchEvent(event);
  };
  return { wrapper, api, drop, cancel, pointer };
}

describe('useGridDrag live follow and neighbor displacement', () => {
  it('stays inactive below 8px and activates live follow plus neighbor shifts above 8px', () => {
    const { wrapper, api, pointer, drop } = setupGrid();
    const downEvent = new MouseEvent('pointerdown', { clientX: 50, clientY: 40, button: 0, bubbles: true });
    Object.defineProperty(downEvent, 'pointerId', { value: 1 });
    api.onEditTilePointerDown(0, downEvent as PointerEvent);

    pointer('pointermove', 55, 42);
    expect(api.dragState.value?.active).toBe(false);
    expect(api.tileDragStyle(0)).toBeUndefined();

    // Drag item 0 right across slot 1 and slot 2
    pointer('pointermove', 270, 52);
    expect(api.dragState.value?.active).toBe(true);
    expect(api.dragState.value?.overIndex).toBe(2);
    expect(api.tileDragStyle(0)).toMatchObject({
      transform: 'translate3d(220px, 12px, 0) scale(1.04)',
      zIndex: '10',
      pointerEvents: 'none',
    });
    // Slots 1 and 2 shift left by one cell (-110px); slot 3 stays put
    expect(api.tileDragStyle(1)?.transform).toBe('translate3d(-110px, 0px, 0)');
    expect(api.tileDragStyle(2)?.transform).toBe('translate3d(-110px, 0px, 0)');
    expect(api.tileDragStyle(3)?.transform).toBe('translate3d(0, 0, 0)');

    pointer('pointerup', 270, 52);
    expect(drop).toHaveBeenCalledExactlyOnceWith(0, 2);
    expect(api.dragState.value).toBeNull();
    wrapper.unmount();
  });

  it('shifts intermediate neighbors right when dragging backward and cancels on Escape', () => {
    const { wrapper, api, pointer, drop, cancel } = setupGrid();
    const downEvent = new MouseEvent('pointerdown', { clientX: 380, clientY: 40, button: 0, bubbles: true });
    Object.defineProperty(downEvent, 'pointerId', { value: 1 });
    api.onEditTilePointerDown(3, downEvent as PointerEvent);

    // Drag item 3 left onto slot 1
    pointer('pointermove', 160, 40);
    expect(api.dragState.value?.overIndex).toBe(1);
    expect(api.tileDragStyle(0)?.transform).toBe('translate3d(0, 0, 0)');
    expect(api.tileDragStyle(1)?.transform).toBe('translate3d(110px, 0px, 0)');
    expect(api.tileDragStyle(2)?.transform).toBe('translate3d(110px, 0px, 0)');

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(cancel).toHaveBeenCalledOnce();
    expect(drop).not.toHaveBeenCalled();
    expect(api.dragState.value).toBeNull();
    wrapper.unmount();
  });
});
