import { nextTick, ref, onBeforeUnmount, type CSSProperties } from 'vue';

export function useGridDrag(enabled: () => boolean, drop: (from: number, to: number) => void, cancel: () => void) {
  const tileSlotRefs = new Map<number, HTMLElement>();
  const slotRects = new Map<number, DOMRect>();
  const dragState = ref<{
    fromIndex: number;
    overIndex: number;
    pointerId: number;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
    active: boolean;
  } | null>(null);

  const reducedMotion = () =>
    typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function setTileSlotRef(idx: number, el: unknown): void {
    if (el instanceof HTMLElement) {
      tileSlotRefs.set(idx, el);
    } else {
      tileSlotRefs.delete(idx);
    }
  }

  function snapshotRects(target: Map<number, DOMRect>): void {
    target.clear();
    for (const [idx, el] of tileSlotRefs.entries()) {
      target.set(idx, el.getBoundingClientRect());
    }
  }

  function animateFrom(el: HTMLElement | undefined, fromRect: DOMRect, lifted = false): void {
    if (!el || typeof el.animate !== 'function') return;
    const toRect = el.getBoundingClientRect();
    const dx = Math.round(fromRect.left - toRect.left);
    const dy = Math.round(fromRect.top - toRect.top);
    if (!dx && !dy && !lifted) return;
    el.animate(
      [
        { transform: `translate3d(${dx}px, ${dy}px, 0)${lifted ? ' scale(1.04)' : ''}` },
        { transform: 'none' },
      ],
      { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
  }

  function flipTiles(mutate: () => void): void {
    const before = new Map<number, DOMRect>();
    snapshotRects(before);
    mutate();
    if (reducedMotion()) return;
    void nextTick(() => {
      for (const [idx, el] of tileSlotRefs.entries()) {
        const fromRect = before.get(idx);
        if (fromRect) animateFrom(el, fromRect);
      }
    });
  }

  function cleanupTileDrag(): void {
    dragState.value = null;
    slotRects.clear();
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', onWindowTileDragMove);
      window.removeEventListener('pointerup', onWindowTileDragUp);
      window.removeEventListener('pointercancel', onWindowTileDragCancel);
      window.removeEventListener('blur', onWindowTileDragCancel);
      window.removeEventListener('keydown', onWindowTileDragKeydown);
    }
  }

  function hitTestTileIndex(clientX: number, clientY: number, fallbackIdx: number): number {
    const rects = slotRects.size ? slotRects : undefined;
    if (rects) {
      for (const [idx, rect] of rects.entries()) {
        if (
          clientX >= rect.left &&
          clientX <= rect.right &&
          clientY >= rect.top &&
          clientY <= rect.bottom
        ) {
          return idx;
        }
      }
      return fallbackIdx;
    }
    for (const [idx, el] of tileSlotRefs.entries()) {
      const rect = el.getBoundingClientRect();
      if (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        return idx;
      }
    }
    return fallbackIdx;
  }

  function tileDragStyle(idx: number): CSSProperties | undefined {
    const cur = dragState.value;
    if (!cur?.active) return undefined;
    if (idx === cur.fromIndex) {
      return {
        transform: `translate3d(${Math.round(cur.dx)}px, ${Math.round(cur.dy)}px, 0) scale(1.04)`,
        zIndex: '10',
        pointerEvents: 'none',
      };
    }
    let targetIdx = idx;
    if (cur.fromIndex < cur.overIndex && idx > cur.fromIndex && idx <= cur.overIndex) {
      targetIdx = idx - 1;
    } else if (cur.fromIndex > cur.overIndex && idx >= cur.overIndex && idx < cur.fromIndex) {
      targetIdx = idx + 1;
    }
    const fromRect = slotRects.get(idx);
    const toRect = slotRects.get(targetIdx);
    if (fromRect && toRect && targetIdx !== idx) {
      return {
        transform: `translate3d(${Math.round(toRect.left - fromRect.left)}px, ${Math.round(toRect.top - fromRect.top)}px, 0)`,
      };
    }
    return { transform: 'translate3d(0, 0, 0)' };
  }

  function onEditTilePointerDown(idx: number, event: PointerEvent): void {
    if (!enabled() || dragState.value || event.button !== 0 || event.isPrimary === false) return;
    if ((event.target as Element | null)?.closest('.x-remove-btn')) return;

    dragState.value = {
      fromIndex: idx,
      overIndex: idx,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dx: 0,
      dy: 0,
      active: false,
    };
    window.addEventListener('pointermove', onWindowTileDragMove);
    window.addEventListener('pointerup', onWindowTileDragUp);
    window.addEventListener('pointercancel', onWindowTileDragCancel);
    window.addEventListener('blur', onWindowTileDragCancel);
    window.addEventListener('keydown', onWindowTileDragKeydown);
  }

  function onWindowTileDragMove(event: PointerEvent): void {
    const cur = dragState.value;
    if (!cur || event.pointerId !== cur.pointerId) return;
    const dx = event.clientX - cur.startX;
    const dy = event.clientY - cur.startY;
    if (!cur.active) {
      if (Math.hypot(dx, dy) < 8) return;
      snapshotRects(slotRects);
      cur.active = true;
    }
    cur.dx = dx;
    cur.dy = dy;
    cur.overIndex = hitTestTileIndex(event.clientX, event.clientY, cur.overIndex);
  }

  function onWindowTileDragUp(event: PointerEvent): void {
    const cur = dragState.value;
    if (!cur || event.pointerId !== cur.pointerId) return;
    const { active, fromIndex, overIndex } = cur;
    const droppedRect = active && fromIndex !== overIndex ? tileSlotRefs.get(fromIndex)?.getBoundingClientRect() : undefined;
    const returnedRect = active && fromIndex === overIndex ? tileSlotRefs.get(fromIndex)?.getBoundingClientRect() : undefined;
    cleanupTileDrag();
    if (active && fromIndex !== overIndex) {
      drop(fromIndex, overIndex);
      if (droppedRect && !reducedMotion()) {
        void nextTick(() => animateFrom(tileSlotRefs.get(overIndex), droppedRect, true));
      }
    } else if (returnedRect && !reducedMotion()) {
      void nextTick(() => animateFrom(tileSlotRefs.get(fromIndex), returnedRect, true));
    }
  }

  function onWindowTileDragCancel(): void {
    const cur = dragState.value;
    const sourceRect = cur?.active ? tileSlotRefs.get(cur.fromIndex)?.getBoundingClientRect() : undefined;
    const fromIndex = cur?.fromIndex;
    cleanupTileDrag();
    if (sourceRect && fromIndex != null && !reducedMotion()) {
      void nextTick(() => animateFrom(tileSlotRefs.get(fromIndex), sourceRect, true));
    }
  }

  function onWindowTileDragKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      onWindowTileDragCancel();
      cancel();
    }
  }

  onBeforeUnmount(cleanupTileDrag);
  return { dragState, setTileSlotRef, onEditTilePointerDown, cleanupTileDrag, tileDragStyle, flipTiles };
}
