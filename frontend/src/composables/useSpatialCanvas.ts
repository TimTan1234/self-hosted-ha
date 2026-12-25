import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useUiStore } from '@/stores/ui';

interface Stage {
  start?(): Promise<void>;
  cover(value: boolean): void;
  dispose(): void;
}

export function monitorCanvas(el: HTMLCanvasElement, current: () => Stage | undefined,
  lost: () => void, restore: () => void, fallback: (persist: boolean) => void,
  visible = () => true, discard = () => {}) {
  const ui = useUiStore();
  let losses = 0;
  function cover() {
    const dialog = document.querySelectorAll('.sheet[data-open], dialog[open], [aria-modal=true]');
    const top = dialog[dialog.length - 1];
    current()?.cover(ui.screensaverActive || !!top && !top.contains(el));
  }
  const observer = new MutationObserver(cover);
  const stop = watch(() => ui.screensaverActive, cover);
  function contextLost(event: Event) {
    event.preventDefault();
    const shown = visible();
    lost();
    if (!shown || ++losses > 1) {
      disconnect();
      if (shown) fallback(true);
      else discard();
    }
  }
  function disconnect() {
    stop();
    observer.disconnect();
    el.removeEventListener('webglcontextlost', contextLost);
    el.removeEventListener('webglcontextrestored', restore);
  }
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-open','aria-modal','open'] });
  el.addEventListener('webglcontextlost', contextLost);
  el.addEventListener('webglcontextrestored', restore);
  return { cover, disconnect };
}

// A drawing that is not on the page waits here for the next visit, with its graphics context.
type Parked = { canvas: HTMLCanvasElement; stage: Stage; unpark: () => void };
const parked = new Map<string, Parked>();
function park(key: string, canvas: HTMLCanvasElement, stage: Stage) {
  const previous = parked.get(key);
  if (previous) {
    previous.unpark();
    previous.stage.dispose();
  }
  const onLost = () => {
    if (parked.get(key) !== entry) return;
    parked.delete(key);
    unpark();
    stage.dispose();
  };
  // Its page may still fade out. After that the picture only takes memory.
  const timer = window.setTimeout(() => {
    if (parked.get(key) === entry && !canvas.isConnected) canvas.width = canvas.height = 1;
  }, 400);
  const unpark = () => {
    clearTimeout(timer);
    canvas.removeEventListener('webglcontextlost', onLost);
  };
  const entry: Parked = { canvas, stage, unpark };
  parked.set(key, entry);
  canvas.addEventListener('webglcontextlost', onLost, { once: true });
}

export function useSpatialCanvas<T extends Stage>(
  create: (canvas: HTMLCanvasElement, signal: AbortSignal) => Promise<T>,
  fallback: (persist: boolean) => void,
  shown: (stage: T) => void = () => {},
  keep?: string,
) {
  const host = ref<HTMLElement>();
  let canvas: HTMLCanvasElement;
  let abort: AbortController | undefined;
  let stage: T | undefined;
  let ready = false;
  let monitor: ReturnType<typeof monitorCanvas>;
  const current = () => stage;
  function dispose() {
    abort?.abort();
    stage?.dispose();
    stage = undefined;
    ready = false;
  }
  async function start() {
    abort?.abort();
    const controller = abort = new AbortController();
    try {
      const next = await create(canvas, controller.signal);
      if (controller.signal.aborted) return next.dispose();
      stage = next;
      monitor.cover();
      await stage.start?.();
      if (controller.signal.aborted) return;
      ready = true;
    } catch {
      if (!controller.signal.aborted) fallback(false);
    }
  }
  onMounted(async () => {
    const known = keep === undefined ? undefined : parked.get(keep);
    if (known) {
      parked.delete(keep!);
      known.unpark();
    }
    canvas = known?.canvas ?? document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    host.value!.append(canvas);
    monitor = monitorCanvas(canvas, current, dispose, start, fallback);
    if (known) {
      stage = known.stage as T;
      ready = true;
      monitor.cover();
    } else await start();
    if (ready) shown(stage!);
  });
  onBeforeUnmount(() => {
    monitor.disconnect();
    if (keep !== undefined && ready) park(keep, canvas, stage!);
    else {
      abort?.abort();
      setTimeout(dispose, 400); // The picture may still fade out.
    }
  });
  return { host, current };
}
