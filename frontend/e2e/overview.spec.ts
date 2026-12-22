import { expect, test } from '@playwright/test';

test('home follows local hours and can return to automatic mode after a manual change', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 16, 23, 10));
  await page.addInitScript(() => localStorage.setItem('ha_theme', location.search.includes('kiosk=1') ? 'light' : 'dark'));
  await page.goto('/?token=dev-token');
  await expect(page.locator('html')).toHaveAttribute('data-circadian', 'night');
  await expect(page.locator('.home-art')).toBeVisible();
  await expect(page.locator('.home-header h1')).toContainText('23:10');
  await expect(page.locator('.room-card').first()).toBeVisible();
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/overview-night.png' });
  await page.getByRole('link', { name: '设置', exact: true }).first().click();
  await page.locator('#settings-night-switch').click();
  await expect(page.locator('html')).toHaveAttribute('data-circadian', 'day');
  await page.getByRole('button', { name: '恢复自动' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-circadian', 'night');
  await page.goto('/?kiosk=1&room=living_room');
  await expect(page.locator('.kiosk-tile').first()).toBeVisible();
  await expect(page.locator('.kiosk-v2')).toHaveCSS('background-color', 'rgb(13, 18, 23)');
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
  const away = page.locator('.scene-card').filter({ has: page.getByRole('heading', { name: '离家' }) });
  await away.locator('summary').click();
  await expect(away.locator('.room-actions')).toHaveCount(3);
  await expect(away.locator('.scene-scope')).toContainText('床头灯');
  const home = page.locator('.scene-card').filter({ has: page.getByRole('heading', { name: '回家' }) });
  expect(calls).toBe(0);
  await home.locator('.run-scene-btn').click();
  await home.locator('.failure-toggle').click();
  await expect(home.locator('.failure-list')).toContainText('待核对 · 未收到设备回执');
  await home.locator('.run-scene-btn').click();
  await expect(home.locator('.scene-feedback')).toContainText('3 项指令已执行');
  await expect(home.locator('.failure-toggle')).toHaveCount(0);
  await expect(page.locator('.toast-card[data-variant="warning"]')).toHaveCount(0);
  if (process.env.HA_UI_PREVIEW) {
    await page.getByRole('button', { name: '关闭通知' }).click();
    await expect(page.locator('.toast-card')).toHaveCount(0);
    await page.screenshot({ path: 'screenshots/scene-scope.png', fullPage: true });
  }
});

test('animated appliance models respect reduced motion', async ({ page }) => {
  await page.goto('/__gallery');
  const rotor = page.locator('#gallery-stages .fan-rotor');
  await expect(rotor).toHaveCSS('animation-play-state', 'running');
  await expect.poll(() => rotor.evaluate(el => el.getAnimations().length)).toBe(1);
  if (process.env.HA_UI_PREVIEW) await page.locator('.stages-grid').screenshot({ path: 'screenshots/device-models.png' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(rotor).toHaveCSS('animation-name', 'none');
  await expect(page.locator('#gallery-purifier-on .purifier-stream').first()).toHaveCSS('animation-name', 'none');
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
  await expect(page.locator('.env-overview-card')).toContainText('0 台运行，1 台待确认');
  await page.locator('.household-review summary').click();
  await page.locator('.household-review').getByRole('link', { name: /阅读灯/ }).click();
  await expect(page.locator('.device-drawer .status-pill')).toHaveText('设备离线');
  await expect(page.locator('.device-drawer .offline-hint')).toContainText('请检查它的供电和连接');
  await expect(page.locator('.device-drawer .hero-power-btn')).toBeDisabled();
});
