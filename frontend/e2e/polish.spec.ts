import { expect, test } from '@playwright/test';

function gate() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

test('keyboard navigation reports slow routes, keeps live activity and filters past failures', async ({ page }) => {
  const chunk = gate();
  const history = gate();
  const now = new Date(2026, 11, 16, 22, 36);
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'dark'));
  const items = [
    ['桌沿灯带', 'set_brightness', 'user:wall'],
    ['空气净化器', 'turn_on', 'schedule:睡前净化'],
    ['屏幕灯', 'turn_off', 'ai:voice'],
    ['客厅风扇', 'turn_off', 'auto:rule'],
    ['次卧主灯', 'turn_on', 'user:wall'],
    ['走廊照明', 'turn_on', 'auto:rule'],
  ].map(([alias, action, source], index) => ({
    id: 10 - index, ts: new Date(+now - (index ** 2 + 1) * 60000).toISOString(),
    alias, action, source, kind: 'action', ok: index !== 2, params: index === 0 ? { brightness: 60 } : {},
    message: index === 2 ? '设备没有响应' : null,
  }));
  let send = (_message: object) => {};
  await page.routeWebSocket('**/ws**', ws => {
    send = message => ws.send(JSON.stringify(message));
    send({ type: 'snapshot', rooms: [], devices: {}, ha_connected: true, scenes: [], schedules: [] });
  });
  await page.route('**/src/views/ActivityView.vue*', async route => {
    await chunk.ready;
    await route.continue();
  });
  await page.route('**/api/activity?*', async route => {
    await history.ready;
    await route.fulfill({ json: items.slice(1) });
  });
  await page.goto('/?token=dev-token');
  await page.locator('.mobile-more summary').click();
  const link = page.getByRole('link', { name: '家庭动态', exact: true });
  await link.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.route-progress')).toBeVisible();
  chunk.release();
  const main = page.locator('#main-content');
  await expect(main).toBeFocused();
  await expect(page.locator('.route-progress')).toHaveCount(0);
  await expect(page.locator('.loading-rows')).toBeVisible();
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/shell-loading.png', animations: 'disabled' });
  send({ type: 'activity', item: items[0] });
  await expect(main).toContainText('桌沿灯带');
  history.release();
  await expect(main.locator('.entry-item')).toHaveCount(6);
  await expect(main.locator('.entry-item').first()).toContainText('桌沿灯带');
  await expect(main.locator('.loading-rows')).toHaveCount(0);
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/shell-activity.png', animations: 'disabled' });
  await main.getByRole('button', { name: /失败/ }).click();
  await expect(main.locator('.entry-item')).toHaveCount(1);
  await expect(main).toContainText('设备没有响应');
  await main.getByRole('button', { name: '自动', exact: true }).click();
  await expect(main.locator('.entry-item')).toHaveCount(3);
});

test('cancelled navigation cannot change title, short rail scrolls and reduced motion is respected', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1280, height: 440 });
  const chunk = gate();
  await page.route('**/src/views/InsightsView.vue*', async route => {
    await chunk.ready;
    await route.continue();
  });
  await page.goto('/?token=dev-token');
  const more = page.locator('.mobile-more summary');
  await more.click();
  await page.getByRole('link', { name: '环境与能源' }).click();
  await expect(page.locator('.route-progress')).toBeVisible();
  await expect(page.locator('.route-progress')).toHaveCSS('animation-name', 'none');
  await more.click();
  const settings = page.getByRole('link', { name: '设置', exact: true });
  await settings.click();
  await expect(more).toBeInViewport();
  await expect(page.locator('.route-progress')).toHaveCount(0);
  await expect(page).toHaveTitle('设置 · 家');
  const received = page.waitForResponse(response => response.url().includes('InsightsView.vue'));
  chunk.release();
  await received;
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveTitle('设置 · 家');
  await expect(more).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#main-content')).toBeVisible();
});
