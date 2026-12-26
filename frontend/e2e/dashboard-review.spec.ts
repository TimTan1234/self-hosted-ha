import { expect, test } from '@playwright/test';
import { homeSample } from './homeSample';

test.use({ isMobile: true, hasTouch: true, reducedMotion: 'reduce', viewport: { width: 320, height: 568 } });

test('首页读数打开对应房间和曲线，手动切换指标后仍可返回首页', async ({ page }) => {
  const snapshot = homeSample();
  const power = 'gaming_room.moes_power';
  const energy = 'gaming_room.pc_energy';
  const pm25 = 'living_room.pm25';
  Object.assign(snapshot.devices[power], { value: 32.5, unit: 'W', device_class: 'power' });
  Object.assign(snapshot.devices[energy], { value: 128.62, unit: 'kWh', device_class: 'energy' });
  snapshot.devices[pm25].value = 86;
  const now = Date.now();
  const requests: string[] = [];
  const actions: string[] = [];
  await page.routeWebSocket('**/ws**', ws => {
    ws.send(JSON.stringify(snapshot));
    ws.onMessage(raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === 'ping') ws.send('{"type":"pong"}');
      if (message.action) actions.push(message.action);
    });
  });
  await page.route('**/api/devices/*/history**', route => {
    const alias = new URL(route.request().url()).pathname.split('/')[3];
    requests.push(alias);
    const last = snapshot.devices[alias].value;
    return route.fulfill({ json: { points: [{ t: now / 1000 - 3600, v: last - 1 }, { t: now / 1000, v: last }] } });
  });
  await page.route('**/api/activity?*', route => route.fulfill({ json: [{
    id: 1, ts: new Date(now - 60_000).toISOString(), kind: 'action', source: 'user:phone',
    alias: 'gaming_room.fan', action: 'turn_off', params: {}, ok: false, error: 'timeout', message: 'failed call',
  }] }));
  await page.goto('/?token=dev-token');
  const card = page.locator('.bento-energy');
  await expect(card.locator('.spark-svg')).toBeVisible();
  expect(requests).toEqual([power]);
  await expect(page.locator('.pulse-list')).toContainText('关闭 · 等待响应超时');
  const air = page.locator('.command-pills').getByRole('link', { name: /轻度污染/ });
  await expect(air).toHaveAttribute('href', '/insights?sensor=' + pm25);
  await expect(card).toHaveAttribute('href', '/insights?sensor=' + power);
  await expect(card.locator('.energy-badge')).toContainText('128.6 kWh');
  for (const node of await card.locator('h2, .energy-badge, .spark-caption, .power-headline').all()) {
    expect(await node.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await card.tap();
  await expect(page.locator('.reading')).toHaveAccessibleName(/游戏室 功率 32.5W/);
  await expect(page.locator('.metrics [aria-pressed=true]')).toContainText('32.5W');
  await page.locator('.metrics').getByRole('button', { name: /128\.6 ?kWh/ }).tap();
  await expect(page.locator('.reading')).toHaveAccessibleName(/游戏室 电量 128.6kWh/);
  await expect.poll(() => requests.at(-1)).toBe(energy);
  await page.goBack();
  await air.tap();
  await expect(page.locator('.reading')).toHaveAccessibleName(/客厅 PM2.5 86/);
  await expect.poll(() => requests.at(-1)).toBe(pm25);
  await page.locator('.room-tabs').getByRole('button', { name: '游戏室' }).tap();
  await expect(page.locator('.reading')).toHaveAccessibleName(/游戏室 温度/);
  expect(actions).toEqual([]);
});

test('短屏灯光面板保留七个触控目标、两条可用滑杆和首屏电源开关', async ({ page }) => {
  await page.goto('/device/living_room.ceiling_light?token=dev-token');
  const colors = page.locator('.swatches button, .swatches input');
  await expect(colors).toHaveCount(7);
  for (const [width, height] of [[320, 568], [375, 667], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator('.detail-pills .power')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.detail-main .value-slider')).toHaveCount(2);
    for (const slider of await page.locator('.detail-main .value-slider').all()) {
      expect((await slider.boundingBox())!.height).toBeGreaterThanOrEqual(180);
    }
    let right = 0;
    for (const color of await colors.all()) {
      const box = (await color.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(right);
      right = box.x + box.width;
    }
    expect(right).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});
