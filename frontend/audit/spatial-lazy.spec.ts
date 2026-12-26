import { expect, test } from '@playwright/test';
import { homeSample } from '../e2e/homeSample';
import { enableSpatial, spatialDevices } from '../e2e/spatial';

test('手机默认卡片视图不提前下载 3D 资源', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enableSpatial(page);
  const downloads: string[] = [];
  page.on('request', (req) => {
    if (/spatial-|HomeRooms|RoomModel|roomWorker|\.bin\b/.test(req.url())) {
      downloads.push(req.url());
    }
  });

  const snapshot = homeSample();
  for (const d of Object.values(spatialDevices())) {
    snapshot.devices[d.alias] = d;
  }
  if (!snapshot.rooms.some((r: { id: string }) => r.id === 'garage')) {
    snapshot.rooms.push({ id: 'garage', name: '车库' });
  }
  const now = new Date(2026, 11, 16, 10, 24);
  await page.clock.setFixedTime(now);
  await page.routeWebSocket('**/ws**', (ws) => {
    ws.send(JSON.stringify(snapshot));
    ws.onMessage((raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
    });
  });
  await page.route('**/api/activity?*', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/devices/*/history**', (route) => route.fulfill({ json: { points: [] } }));

  await page.goto('/?token=dev-token');
  await expect(page.locator('.tile-grid .tile').first()).toBeVisible({ timeout: 60000 });
  const cards = page.getByRole('radio', { name: '卡片视图' });
  await expect(cards).toBeVisible();
  await expect(cards).toHaveAttribute('aria-checked', 'true');
  await page.waitForTimeout(3000);
  expect(downloads).toEqual([]);
});
