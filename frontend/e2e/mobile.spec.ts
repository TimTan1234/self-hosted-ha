import { expect, test } from '@playwright/test';
import { homeSample } from './homeSample';

test.use({ isMobile: true, hasTouch: true, reducedMotion: 'reduce' });

const screens = [
  ['/login', '#login-token'],
  ['/', '.lights-trigger'],
  ['/room/gaming_room', '.room-metrics'],
  ['/insights', '.uplot canvas'],
  ['/scenes', '.scenes-page'],
  ['/automations', '.rule-row'],
  ['/activity', '.activity-page'],
  ['/settings', '.settings-page'],
  ['/discovery', '.discovery-page'],
  ['/device/gaming_room.light_strip', '.detail-controls'],
  ['/device/gaming_room.fan', '.detail-controls'],
  ['/device/living_room.purifier', '.detail-note'],
  ['/?kiosk=1&room=gaming_room', '.kiosk-tile'],
];

for (const theme of ['light', 'dark']) {
  test('phone layout and touch controls ' + theme, async ({ page }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.addInitScript(t => localStorage.setItem('ha_theme', t), theme);
    const snapshot = homeSample();
    snapshot.scenes.push({ ...snapshot.scenes[0], id: 'extra', name: '夜间' });
    const now = Date.now() / 1000;
    await page.routeWebSocket('**/ws**', ws => {
      ws.send(JSON.stringify(snapshot));
      ws.onMessage(data => {
        if (JSON.parse(data.toString()).type === 'ping') ws.send('{"type":"pong"}');
      });
    });
    await page.route('**/api/devices/*/history**', route => route.fulfill({
      json: { points: Array.from({ length: 24 }, (_, i) => ({ t: now - (23 - i) * 3600, v: 21 + Math.sin(i) })) },
    }));

    for (const [path, selector] of screens) {
      const url = path === '/login' ? path : path + (path.includes('?') ? '&' : '?') + 'token=dev-token';
      await page.goto(url);
      await expect(page.locator(selector).first()).toBeVisible();
      await expect(page.locator('.loading-rows')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      for (const [width, height] of [[320, 568], [430, 932], [844, 390], [375, 812]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const overflow = await page.evaluate(() => {
          // Local scrollers for scenes and room tabs intentionally extend past the viewport.
          const targets = 'html, .home-header, .home-header h1, .humidity, .room-metrics, .insights .control-header, .history-head, .ranges, .tile-text, .reading-cell, .bottom-tabbar, .tab-link';
          return [...document.querySelectorAll(targets)]
            .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
            .map(el => el.className || el.tagName);
        });
        expect.soft(overflow, path + ' at ' + width).toEqual([]);
      }
      await page.screenshot({ path: info.outputPath((path.split('/').pop() || 'home').replace(/[^\w.-]/g, '_') + '.png') });
      if (path === '/' || path.startsWith('/room/')) {
        const tabs = page.locator(path === '/' ? '.scene-strip' : '.room-tabs');
        await expect(tabs).toHaveCSS('scrollbar-width', 'none');
        await expect(tabs).toHaveCSS('overflow-x', 'auto');
        expect(await tabs.evaluate(el => {
          const start = el.scrollLeft;
          el.scrollLeft = start > 0 ? 0 : el.scrollWidth;
          const moved = el.scrollLeft !== start;
          el.scrollLeft = start;
          return moved;
        })).toBe(true);
      }
      if (path === '/') {
        await page.locator('.lights-trigger').tap();
        await expect(page.getByRole('dialog', { name: '正在运行' })).toBeVisible();
        await page.getByRole('dialog', { name: '正在运行' }).getByRole('button', { name: '关闭', exact: true }).tap();
        await page.locator('.mobile-more summary').tap();
        await page.getByRole('button', { name: '常用设备', exact: true }).tap();
        await expect(page.getByRole('dialog', { name: '常用设备' })).toBeInViewport({ ratio: 0.99 });
        await expect(page.getByRole('dialog', { name: '常用设备' })).toBeVisible();
      }
      if (path.startsWith('/room/')) {
        await page.setViewportSize({ width: 320, height: 568 });
        await page.evaluate(() => window.dispatchEvent(new Event('offline')));
        const pill = page.locator('.recovery');
        await expect(pill).toBeVisible();
        const title = await page.locator('.room-tabs').boundingBox();
        const banner = (await pill.boundingBox())!;
        expect(title!.y).toBeGreaterThanOrEqual(banner.y + banner.height);
      }
      if (path === '/insights') {
        await page.locator('.ranges button').first().tap();
        await expect(page.getByRole('region', { name: '1 小时变化趋势' })).toBeVisible();
      }
    }
  });
}
