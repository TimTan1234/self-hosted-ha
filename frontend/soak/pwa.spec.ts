import { expect, test } from '@playwright/test';

test('启动后断网不影响页面，重新联网后能注册离线缓存', async ({ page, context }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.install();
  await page.goto('/login');
  await expect(page.locator('#login-heading')).toBeVisible();

  await context.setOffline(true);
  try {
    // Move past the deferred registration while the browser is still offline.
    await page.clock.fastForward(3500);
    await expect(page.locator('#login-heading')).toBeVisible();
  } finally {
    await context.setOffline(false);
  }

  await expect.poll(() => page.evaluate(async () =>
    (await navigator.serviceWorker.getRegistration())?.active?.state,
  ), { timeout: 20000 }).toBe('activated');
  expect(errors).toEqual([]);
});
