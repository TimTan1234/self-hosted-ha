import { ref, onBeforeUnmount } from 'vue';

export function useGridDrag(enabled: () => boolean, drop: (from: number, to: number) => void, cancel: () => void) {
  const tileSlotRefs = new Map<number, HTMLElement>();
  const dragState = ref<{
    fromIndex: number;
    overIndex: number;
    pointerId: number;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);

  function setTileSlotRef(idx: number, el: unknown): void {
    if (el instanceof HTMLElement) {
      tileSlotRefs.set(idx, el);
    } else {
      tileSlotRefs.delete(idx);
    }
  }

  function cleanupTileDrag(): void {
    dragState.value = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', onWindowTileDragMove);
      window.removeEventListener('pointerup', onWindowTileDragUp);
      window.removeEventListener('pointercancel', onWindowTileDragCancel);
      window.removeEventListener('blur', onWindowTileDragCancel);
      window.removeEventListener('keydown', onWindowTileDragKeydown);
    }
  }

  function hitTestTileIndex(clientX: number, clientY: number, fallbackIdx: number): number {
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

  function onEditTilePointerDown(idx: number, event: PointerEvent): void {
    if (!enabled() || dragState.value || event.button !== 0 || event.isPrimary === false) return;
    if ((event.target as Element | null)?.closest('.x-remove-btn')) return;

    dragState.value = {
      fromIndex: idx,
      overIndex: idx,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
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
    if (!cur.active) {
      if (Math.hypot(event.clientX - cur.startX, event.clientY - cur.startY) < 8) return;
      cur.active = true;
    }
    cur.overIndex = hitTestTileIndex(event.clientX, event.clientY, cur.overIndex);
  }

  function onWindowTileDragUp(event: PointerEvent): void {
    const cur = dragState.value;
    if (!cur || event.pointerId !== cur.pointerId) return;
    const { active, fromIndex, overIndex } = cur;
    cleanupTileDrag();
    if (active && fromIndex !== overIndex) {
      drop(fromIndex, overIndex);
    }
  }

  function onWindowTileDragCancel(): void {
    cleanupTileDrag();
  }

  function onWindowTileDragKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      cleanupTileDrag();
      cancel();
    }
  }

  onBeforeUnmount(cleanupTileDrag);
  return { dragState, setTileSlotRef, onEditTilePointerDown, cleanupTileDrag };
}
