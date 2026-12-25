import type { Page } from '@playwright/test';

export async function sampler(page: Page) {
  const session = await page.context().newCDPSession(page);
  return async () => {
    await session.send('HeapProfiler.collectGarbage');
    const { usedSize } = await session.send('Runtime.getHeapUsage');
    const { nodes, jsEventListeners, documents } = await session.send('Memory.getDOMCounters');
    return { heapMiB: +(usedSize / 1048576).toFixed(2), nodes, jsEventListeners, documents };
  };
}
