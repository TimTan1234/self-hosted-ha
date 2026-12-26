import { Mesh, Scene, WebGLRenderer, NeutralToneMapping, type Camera } from 'three';

export function frameDue(elapsed: number, interval: number) {
  return elapsed >= interval - 4;
}

export const motionLayer = 1;

export function release(scene: Scene) {
  scene.traverse(obj => {
    if (!(obj instanceof Mesh)) return;
    obj.geometry.dispose();
    for (const material of [obj.material].flat()) material.dispose();
  });
}

export function createView(canvas: HTMLCanvasElement, camera: Camera, wall: boolean,
  resize: (width: number, height: number) => void, scene = new Scene()) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.toneMapping = NeutralToneMapping;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let disposed = false, ready = false, visible = false, covered = false, resized = true;
  let redraws = 0, coarse = false, holdSize = false;
  let settle: number | undefined;
  let request = 0, last = 0, slow = 0, interval = 0;
  let frames = Number(canvas.dataset.frames ?? 0);
  const transitions = new Map<string, (now: number) => boolean>();
  let repeat: ((elapsed: number) => void) | undefined;

  function schedule() {
    if (!ready || !canvas.isConnected || !visible || covered || document.hidden) {
      cancelAnimationFrame(request);
      request = last = 0;
    } else if (!request && (redraws > 0 || transitions.size || (repeat && !motion.matches && slow < 10))) {
      request = requestAnimationFrame(draw);
    }
  }
  function draw(now: number) {
    request = 0;
    if (disposed || !canvas.isConnected || covered || document.hidden) return;
    const full = redraws > 0 || !!transitions.size;
    const elapsed = last ? now - last : interval;
    if (!full && repeat && !frameDue(elapsed, interval)) return schedule();
    if (resized) {
      const { clientWidth: w, clientHeight: h } = canvas;
      if (!w || !h) return;
      const full = Math.min(devicePixelRatio, wall ? 1.5 : 2);
      // Large pictures are drawn a little softer while they move and sharp again at rest.
      const ratio = coarse && w * h * full * full > 1.7e6 ? Math.sqrt(1.1e6 / (w * h)) : full;
      // Setting the same size again would still throw the buffer away and cost a frame.
      if (canvas.width !== Math.floor(w * ratio) || canvas.height !== Math.floor(h * ratio) || renderer.getPixelRatio() !== ratio)
        renderer.setDrawingBufferSize(w, h, ratio);
      resize(w, h);
      resized = false;
    }
    const before = frames;
    for (const [key, step] of transitions) if (step(now)) transitions.delete(key);
    // Landing may already have refitted and rendered the thumbnail synchronously.
    if (frames !== before || !canvas.isConnected) return;
    const mask = camera.layers.mask;
    if (repeat && !motion.matches) {
      if (full) {
        repeat(elapsed);
      } else {
        slow = elapsed > 100 ? slow + 1 : 0;
        repeat(elapsed);
        // 仅光照变化，复用上一帧的颜色和深度，避免重复提交静态网格。
        camera.layers.set(motionLayer);
        renderer.autoClear = false;
        renderer.setScissorTest(true);
      }
    }
    renderer.render(scene, camera);
    camera.layers.mask = mask;
    renderer.autoClear = true;
    renderer.setScissorTest(false);
    canvas.dataset.frames = String(++frames);
    last = now;
    if (redraws) redraws--;
    schedule();
  }
  function invalidate() { redraws = Math.max(1, redraws); schedule(); }
  const size = new ResizeObserver(() => {
    if (!holdSize) {
      resized = true;
      invalidate();
    }
  });
  const intersection = new IntersectionObserver(entries => {
    visible = entries[entries.length - 1].isIntersecting;
    schedule();
  });
  intersection.observe(canvas);
  size.observe(canvas);
  document.addEventListener('visibilitychange', schedule);
  motion.addEventListener('change', schedule);
  return {
    renderer, scene, invalidate,
    stop(key?: string) {
      if (key) transitions.delete(key);
      else transitions.clear();
    },
    async start() {
      await renderer.compileAsync(scene, camera);
      if (disposed || renderer.getContext().isContextLost()) return;
      // Chromium 114 后台编译完成前每帧都可能漏边，稍后再完整重绘一次。
      clearTimeout(settle);
      settle = window.setTimeout(invalidate, 1000);
      redraws = 2;
      ready = true;
      schedule();
    },
    coarse(value: boolean) {
      if (coarse === value) return;
      coarse = value;
      const ratio = Math.min(devicePixelRatio, wall ? 1.5 : 2);
      if (!value && renderer.getPixelRatio() === ratio) return;
      resized = true;
      if (!value) invalidate();
    },
    hold(value: boolean) {
      if (holdSize === value) return;
      holdSize = value;
      if (!value) {
        resized = true;
        invalidate();
      }
    },
    isHeld: () => holdSize,
    refit() {
      resized = true;
      if (!ready || covered || !canvas.isConnected || document.hidden) return invalidate();
      cancelAnimationFrame(request);
      redraws = Math.max(1, redraws);
      draw(performance.now());
    },
    cover(value: boolean) { covered = value; schedule(); },
    animate(duration: number, step: (progress: number) => void, key = 'default') {
      const start = performance.now();
      transitions.set(key, now => {
        const t = motion.matches || duration <= 1 ? 1 : Math.min(1, Math.max(0, now - start) / duration);
        step(t);
        return t === 1;
      });
      schedule();
    },
    loop(fps: number, step?: (elapsed: number) => void) {
      interval = 1000 / fps;
      repeat = step;
      slow = 0;
      schedule();
    },
    dispose() {
      disposed = true;
      clearTimeout(settle);
      ready = false;
      schedule();
      intersection.disconnect();
      size.disconnect();
      document.removeEventListener('visibilitychange', schedule);
      motion.removeEventListener('change', schedule);
      release(scene);
      renderer.dispose();
      if (!renderer.getContext().isContextLost()) renderer.forceContextLoss();
    },
  };
}
