import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useUiStore } from '@/stores/ui';

interface Stage {
  start?(): Promise<void>;
  cover(value: boolean): void;
  dispose(): void;
}

export function useSpatialCanvas<T extends Stage>(
  create: (canvas: HTMLCanvasElement, signal: AbortSignal) => Promise<T>,
  fallback: (persist: boolean) => void,
) {
  const ui = useUiStore();
  const canvas = ref<HTMLCanvasElement>();
  let abort: AbortController;
  let stage: T | undefined;
  let losses = 0;

  function cover() {
    const el = canvas.value;
    if (!el) return;
    const dialog = Array.from(document.querySelectorAll('.sheet[data-open], dialog[open], [aria-modal=true]')).at(-1);
    stage?.cover(ui.screensaverActive || !!dialog && !dialog.contains(el));
  }
  const observer = new MutationObserver(cover);
  watch(() => ui.screensaverActive, cover);
  async function start() {
    abort?.abort();
    const controller = abort = new AbortController();
    try {
      const next = await create(canvas.value!, controller.signal);
      if (controller.signal.aborted) return next.dispose();
      stage = next;
      cover();
      await stage.start?.();
    } catch {
      if (!controller.signal.aborted) fallback(false);
    }
  }
  function contextLost(event: Event) {
    event.preventDefault();
    abort.abort();
    stage?.dispose();
    stage = undefined;
    if (++losses > 1) {
      canvas.value?.removeEventListener('webglcontextrestored', start);
      observer.disconnect();
      fallback(true);
    }
  }
  onMounted(() => {
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-open','aria-modal','open'] });
    canvas.value!.addEventListener('webglcontextlost', contextLost);
    canvas.value!.addEventListener('webglcontextrestored', start);
    void start();
  });
  onBeforeUnmount(() => {
    canvas.value?.removeEventListener('webglcontextlost', contextLost);
    canvas.value?.removeEventListener('webglcontextrestored', start);
    abort?.abort();
    observer.disconnect();
    stage?.dispose();
  });
  return { canvas, current: () => stage };
}
