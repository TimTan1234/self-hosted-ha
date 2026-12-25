import { expect, test } from '@playwright/test';

test('home follows local hours and can return to automatic mode after a manual change', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 16, 23, 10));
  await page.addInitScript(() => localStorage.setItem('ha_theme', location.search.includes('kiosk=1') ? 'light' : 'dark'));
  await page.goto('/?token=dev-token');
  await expect(page.locator('html')).toHaveAttribute('data-circadian', 'night');
  await expect(page.locator('.home-header')).toBeVisible();
  await expect(page.locator('.home-header h1 button')).toHaveAccessibleName(/室外温度/);
  await expect(page.getByRole('link', { name: '房间', exact: true })).toBeVisible();
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/overview-night.png' });
  await page.locator('.mobile-more summary').click();
  await page.getByRole('link', { name: '设置', exact: true }).first().click();
  await page.locator('#settings-night-switch').selectOption({label:'关'});
  await expect(page.locator('html')).toHaveAttribute('data-circadian', 'day');
  await page.locator('#settings-night-switch').selectOption({label:'自动'});
  await expect(page.locator('html')).toHaveAttribute('data-circadian', 'night');
  await page.goto('/?kiosk=1&room=living_room');
  await expect(page.locator('.kiosk-tile').first()).toBeVisible();
  await expect(page.locator('.ambient-clock')).toHaveText('23:10');
  await expect(page.locator('.kiosk-v2')).toHaveCSS('background-color', 'rgb(6, 7, 8)');
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/wall-night.png' });
});

test('scene preview groups actions without running them, then reports partial and complete results', async ({ page }) => {
  let calls = 0;
  await page.route('**/api/scenes/home/run', route => {
    const ok = ++calls > 1;
    const results = ['ceiling_light', 'decor_lights', 'hvac'].map((device, i) => ({
      alias: 'living_room.' + device, ok: ok || i !== 1, message: '未收到设备回执',
    }));
    return route.fulfill({ json: { scene: 'home', ok, results }, status: ok ? 200 : 502 });
  });
  await page.goto('/scenes?token=dev-token');
  await page.getByRole('button', { name: '执行 离家' }).click();
  const review = page.getByRole('alertdialog');
  await expect(review.locator('h3')).toHaveCount(3);
  await expect(review).toContainText('床头灯');
  await review.getByRole('button', { name: '取消' }).click();
  const home = page.locator('#scene-home');
  expect(calls).toBe(0);
  await home.locator('.tile-icon').click();
  await expect(home).toContainText('1 项未完成');
  await home.locator('.tile-open-btn').click();
  const detail = page.getByRole('dialog', { name: '回家' });
  await expect(detail).toContainText('待核对 · 未收到设备回执');
  await expect(detail.locator('.action-name')).toHaveCount(3);
  await detail.getByRole('button', { name: '执行', exact: true }).click();
  await expect(page.locator('.toast-card').filter({ hasText: '回家 已执行' })).toBeVisible();
  await expect(home.locator('.list-error')).toHaveCount(0);
  await expect(page.locator('.toast-card[data-variant="warning"]')).toHaveCount(0);
  if (process.env.HA_UI_PREVIEW) {
    await page.getByRole('button', { name: '关闭通知' }).click();
    await expect(page.locator('.toast-card')).toHaveCount(0);
    await page.screenshot({ path: 'screenshots/scene-scope.png', fullPage: true });
  }
});

test('pending power feedback respects reduced motion', async ({ page }) => {
  await page.routeWebSocket('**/ws**', ws => {
    const alias = 'bedroom.lamp';
    ws.send(JSON.stringify({ type: 'snapshot', ha_connected: true, rooms: [{ id: 'bedroom', name: '卧室' }],
      scenes: [], schedules: [], devices: { [alias]: { alias, room: 'bedroom', name: '阅读灯',
        type: 'light', available: true, on: true, actions: ['toggle'], color_modes: [], options: {} } } }));
  });
  await page.goto('/device/bedroom.lamp?token=dev-token');
  const power = page.getByRole('switch');
  await power.click();
  const animation = (prop: string) => power.evaluate((el, key) => getComputedStyle(el, '::after').getPropertyValue(key), prop);
  await expect.poll(() => animation('animation-play-state')).toBe('running');
  await expect.poll(() => power.evaluate(el => el.getAnimations({ subtree: true }).filter(a => a instanceof CSSAnimation).length)).toBe(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => animation('animation-name')).toBe('none');
  await expect.poll(() => power.evaluate(el => el.getAnimations({ subtree: true }).filter(a => a instanceof CSSAnimation).length)).toBe(0);
});

test('offline lights stay unknown and the exception list opens device details', async ({ page }) => {
  const alias = 'bedroom.lamp';
  await page.routeWebSocket('**/ws**', ws => {
    ws.send(JSON.stringify({
      type: 'snapshot', ha_connected: true, rooms: [{ id: 'bedroom', name: '卧室' }],
      devices: { [alias]: {
        alias, room: 'bedroom', name: '阅读灯', type: 'light', on: false,
        actions: ['turn_on', 'turn_off'], options: {}, color_modes: [], available: false,
      } },
      scenes: [], schedules: [],
    }));
  });
  await page.goto('/?token=dev-token');
  await page.locator('.household-review summary').waitFor();
  await expect(page.locator('.household-review summary')).toContainText('1 台离线');
  await expect(page.locator('.lights-trigger')).toHaveCount(0);
  await page.locator('.household-review summary').click();
  await expect(page.locator('.household-review .phrases').last()).toContainText('离线');
  await page.locator('.household-review').getByRole('link', { name: /阅读灯/ }).click();
  await expect(page.locator('.device-drawer .detail-top [role=status]')).toHaveText('设备离线');
  await expect(page.locator('.device-drawer .detail-value')).toHaveText('离线');
  await expect(page.locator('.device-drawer .big-switch')).toBeDisabled();
});
