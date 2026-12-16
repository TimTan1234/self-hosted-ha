import { expect, test } from '@playwright/test';

test('24 hourly clock jumps keep the wall dimming and first wake tap separate from controls', async ({ page }) => {
  test.setTimeout(90000);
  await page.clock.install({ time: new Date(2026, 11, 16, 12, 10) });
  let sockets = 0;
  let commands = 0;
  let heartbeats = 0;
  const alias = 'living_room.ceiling_light';
  const lamp = { name: '吸顶灯', room: 'living_room', type: 'light', alias, on: true,
    brightness: 60, rgb: null, color_modes: [], available: true, favorite: true, actions: ['toggle'], options: {} };
  await page.routeWebSocket('**/ws**', ws => {
    sockets++;
    ws.onMessage(raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'action') commands++;
      if (msg.type === 'ping') {
        heartbeats++;
        ws.send(JSON.stringify({ type: 'pong' }));
      }
    });
    ws.send(JSON.stringify({ type: 'snapshot', rooms: [{ id: 'living_room', name: '客厅' }],
      devices: { [alias]: lamp }, scenes: [], schedules: [], ha_connected: true }));
  });
  await page.goto('/?token=dev-token&kiosk=1&room=living_room');
  const tile = page.locator('.kiosk-tile', { hasText: lamp.name });
  await expect(tile).toHaveAttribute('data-on', 'true');
  const bounds = (await tile.boundingBox())!;
  const screen = page.locator('.kiosk-screensaver');
  for (let hour = 1; hour <= 24; hour++) {
    await page.clock.fastForward(3600000);
    await expect(screen).toBeVisible();
    const local = (12 + hour) % 24;
    await expect(page.locator('html')).toHaveAttribute('data-circadian', local >= 22 || local < 7 ? 'night' : 'day');
    await expect(screen.locator('.screensaver-clock')).toHaveText(new RegExp('^' + String(local).padStart(2, '0') + ':'));
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await expect(screen).toHaveCount(0);
    await expect(tile).toHaveAttribute('data-on', 'true');
  }
  expect(commands).toBe(0);
  expect(sockets).toBe(1);
  expect(heartbeats).toBeGreaterThanOrEqual(24);
});
