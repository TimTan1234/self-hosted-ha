import type { Router, RouteMeta } from 'vue-router';

const entries = new WeakMap<RouteMeta, { rect: DOMRect; drawn: () => void }>();

export function roomEntry(meta: RouteMeta) {
  return entries.get(meta);
}

export function transitionToRoom(router: Router, meta: RouteMeta, rect: DOMRect) {
  // beforeResolve 时目标路由已加载，放行导航后才能挂载房间画布。
  return new Promise<void>(proceed => {
    let cancelled = false;
    let finish: (() => void) | undefined;
    function cancel() {
      cancelled = true;
      transition.skipTransition();
      finish?.();
    }
    const remove = router.beforeEach(cancel);
    const transition = document.startViewTransition(() => {
      proceed();
      if (cancelled) return;
      return new Promise<void>(resolve => {
        const timer = window.setTimeout(cancel, 250);
        finish = () => {
          entries.delete(meta);
          clearTimeout(timer);
          resolve();
        };
        entries.set(meta, { rect, drawn: finish });
      });
    });
    transition.ready.catch(() => {});
    transition.finished.then(remove);
  });
}
