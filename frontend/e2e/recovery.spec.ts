import { expect, test } from '@playwright/test';

const devices = Object.fromEntries(['屏幕灯', '灯带', '主灯', '风扇'].map((name, i) => {
  const alias = 'gaming_room.' + ['monitor_light', 'light_strip', 'bulb_1', 'fan'][i];
  return [alias, { alias, name, room: 'gaming_room', type: i === 3 ? 'fan' : 'light', brightness: 70, color_modes: [], available: true, on: true,
    favorite: true, actions: ['turn_on', 'turn_off', 'toggle'], options: {} }];
}));
const temperature = {
  alias: 'gaming_room.temperature', room: 'gaming_room', type: 'sensor', name: '温度',
  available: true, device_class: 'temperature', unit: '°C', value: 24.5, options: {}, actions: [],
};
const snapshot = {
  type: 'snapshot', ha_connected: true, devices: { ...devices, [temperature.alias]: temperature }, rooms: [{ id: 'gaming_room', name: '游戏室' }],
  scenes: [], schedules: [],
};

test('phone wake refreshes state before accepting a new command on the local network', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let connections = 0;
  const actions: string[] = [];
  let release = () => {};
  const alias = 'gaming_room.monitor_light';
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
  await page.routeWebSocket('**/ws**', ws => {
    ws.onMessage(raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'action') actions.push(msg.alias);
    });
    if (++connections === 1) ws.send(JSON.stringify(snapshot));
    release = () => ws.send(JSON.stringify({ ...snapshot,
      devices: { ...snapshot.devices, [alias]: { ...devices[alias], on: false } },
    }));
  });
  await page.goto('/device/' + alias + '?token=dev-token');
  const power = page.locator('.big-switch');
  await expect(power).toBeEnabled();
  await expect(power).toHaveAttribute('aria-checked', 'true');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expect.poll(() => connections).toBe(2);
  await expect(power).toBeDisabled();
  await power.dispatchEvent('click');
  release();
  await expect(power).toBeEnabled();
  await expect(power).not.toHaveAttribute('aria-checked', 'true');
  expect(actions).toEqual([]);
  await power.click();
  await expect.poll(() => actions).toEqual([alias]);
  await expect(page).toHaveURL(/device\/gaming_room.monitor_light/);
});

test('wall panel waits for fresh state after disconnect and never replays an interrupted toggle', async ({ page }) => {
  let connections = 0;
  let release = () => {};
  const actions: string[] = [];
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'dark'));
  await page.routeWebSocket('**/ws**', ws => {
    connections++;
    ws.onMessage(raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'action') actions.push(msg.alias);
    });
    release = () => ws.send(JSON.stringify(snapshot));
    if (connections === 1) release();
  });
  await page.goto('/?token=dev-token&kiosk=1&room=gaming_room');
  const tile = page.locator('.kiosk-tile').first();
  await expect(tile).toHaveAttribute('data-offline', 'false');
  const originalPosition = await tile.boundingBox();
  await tile.locator('.tile-power-btn').click();
  await expect.poll(() => actions.length).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(tile).toHaveAttribute('data-offline', 'true');
  await expect(tile).not.toHaveAttribute('data-pending');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const notice = page.locator('.kiosk-offline-banner');
  await expect(notice).toContainText('正在连接');
  await expect(notice).not.toContainText('上次同步于');
  await expect(page.locator('.scene-all-off')).toHaveCount(0);
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/wall-sync.png' });
  await expect(page.locator('.reading-cell')).toHaveCount(0);
  await expect(tile.locator('.tile-power-btn')).toBeDisabled();
  expect(await tile.boundingBox()).toEqual(originalPosition);
  await tile.locator('.tile-power-btn').dispatchEvent('click');
  release();
  await expect(notice).toBeHidden();
  await expect(tile).toHaveAttribute('data-offline', 'false');
  await expect(tile).toHaveAttribute('data-on', 'true');
  await expect(page.locator('.reading-cell')).toContainText('24.5');
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/wall-restored.png', animations: 'disabled' });
  expect(await tile.boundingBox()).toEqual(originalPosition);
  expect(actions).toHaveLength(1);
  expect(connections).toBe(2);
});

test('desktop recovery keeps manual automation execution locked through a delayed snapshot', async ({ page }) => {
  let release = () => {};
  let connections = 0;
  await page.routeWebSocket('**/ws**', ws => {
    release = () => ws.send(JSON.stringify(snapshot));
    if (++connections === 1) release();
  });
  await page.goto('/automations?token=dev-token');
  await page.locator('.rule-name').first().click();
  const run = page.getByRole('button', { name: '立即运行' });
  await expect(run).toBeEnabled();
  await run.click();
  const confirm = page.getByRole('button', { name: '确认运行' });
  await expect(confirm).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(confirm).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(page.locator('.recovery')).toContainText('正在连接');
  await expect(run).toBeDisabled();
  release();
  await expect(run).toBeEnabled();
  await expect(page.locator('.recovery')).toBeHidden();
});

test('reloading from cache hides stale readings until a new snapshot replaces them', async ({ page }) => {
  let connections = 0;
  let release = () => {};
  await page.routeWebSocket('**/ws**', ws => {
    if (++connections === 1) ws.send(JSON.stringify(snapshot));
    release = () => ws.send(JSON.stringify({
      ...snapshot,
      devices: { ...devices, [temperature.alias]: { ...temperature, value: 26.8 } },
    }));
  });
  await page.goto('/?token=dev-token&kiosk=1&room=gaming_room');
  const reading = page.locator('.reading-cell');
  await expect(reading).toContainText('24.5');
  await expect.poll(() => page.evaluate(() =>
    localStorage.getItem('ha_last_snapshot_v1')?.includes('gaming_room.temperature'),
  )).toBe(true);
  await page.reload();
  await expect(page.locator('.kiosk-offline-banner')).toContainText('正在连接');
  await expect(reading).toHaveCount(0);
  await expect(page.locator('.kiosk-tile').first()).toHaveAttribute('data-offline', 'true');
  release();
  await expect(reading).toContainText('26.8');
  await expect(page.locator('.kiosk-offline-banner')).toBeHidden();
});
