import { test, expect } from '@playwright/test';

test('room shortcuts stay local and cross-room scenes need confirmation', async ({ page }) => {
  await page.goto('/?token=dev-token');
  await expect(page.locator('.rail-status:visible')).toContainText('已连接');
  await page.locator('.room-filter-track').getByRole('button', {name:'客厅', exact: true}).waitFor();
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/overview-day.png' });
  await page.locator('.room-filter-track').getByRole('button', { name: '客厅', exact: true }).click();
  await expect(page.locator('.scene-chip-run', { hasText: '回家' })).toHaveCount(1);
  await expect(page.locator('.scene-chip-run', { hasText: '离家' })).toHaveCount(0);
  await page.goto('/room/living_room');
  await expect(page.locator('.room-header h1')).toHaveText('客厅');
  await expect(page.locator('.room-art')).toBeVisible();
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/living-day.png' });
  await page.getByRole('button', { name: '简洁视图' }).click();
  await page.reload();
  await expect(page.locator('.room-art')).toHaveCount(0);
  await page.getByRole('button', { name: '空间视图' }).click();
  await page.goto('/scenes');
  const run = page.getByRole('button', { name: '执行场景 离家', exact: true });
  const sent: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().includes('/scenes/away')) sent.push(req.url());
  });
  await run.click();
  const review = page.locator('.review-panel');
  await expect(review).toContainText('主卧');
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/scene-confirm.png' });
  await review.getByText('取消').click();
  await expect(review).toBeHidden();
  expect(sent).toHaveLength(0);
  await run.click();
  await review.getByRole('button', {name:'确认执行'}).click();
  await expect.poll(() => sent.length).toBe(1);
});

test('game room shows state from a simulated snapshot and disables stale actions', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'dark'));
  const devices = Object.fromEntries(['灯带', '屏幕灯', '风扇', '主灯', '氛围灯', '电脑插座'].map((name, i) => {
    const alias = 'gaming_room.' + ['light_strip','monitor_light','fan','bulb_1','bulb_2','pc_socket'][i];
    return [alias, { alias, name, room: 'gaming_room', type: i === 2 ? 'fan' : i === 5 ? 'switch' : 'light',
      on: i < 2, favorite: i < 3, brightness: i ? 60 : 85, available: true, options: {},
      actions: ['turn_on','turn_off'], color_modes: [], color_temp_k: 3300 }];
  }));
  let disconnect = () => {};
  await page.routeWebSocket('**/ws**', ws => {
    disconnect = () => ws.send(JSON.stringify({type:'connection',ha_connected:false}));
    ws.send(JSON.stringify({ type: 'snapshot', ha_connected: true, devices,
      rooms: [{id:'living_room',name:'客厅'}, {id:'gaming_room',name:'游戏室'}, {id:'bedroom',name:'卧室'}],
      scenes: ['游戏模式','离开游戏室'].map((name,i) => ({ name, id: 'scene' + i,
        actions:[{ device:'gaming_room.light_strip', action:i ? 'turn_off' : 'turn_on', params:{} }] })),
      schedules: [] }));
  });
  await page.goto('/room/gaming_room?token=dev-token');
  await expect(page.locator('.room-header h1')).toHaveText('游戏室');
  await expect(page.locator('.room-art')).toHaveClass(/lit/);
  await expect(page.locator('.scene-chip-run')).toHaveCount(2);
  await expect(page.locator('.scene-chip-run').first()).toBeEnabled();
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/gaming-night.png' });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(page.locator('.room-header')).toBeInViewport();
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  disconnect();
  await expect(page.locator('.scene-chip-run').first()).toBeDisabled();
  await expect(page.locator('.room-art')).not.toHaveClass(/lit/);
});

test('wall panel counts only confirmed changes and keeps exceptions visible', async ({ page }) => {
  const sent: string[] = [];
  const devices = Object.fromEntries(['主灯', '灯带', '台灯', '风扇插座', '落地灯'].map((name, i) => {
    const alias = 'room.socket' + i;
    return [alias, {
      alias, name, room: 'room', type: 'switch', available: i !== 4, on: true,
      actions: ['turn_on', 'turn_off'], options: {},
    }];
  }));
  await page.routeWebSocket('**/ws**', ws => {
    ws.onMessage(raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type !== 'action') return;
      const { alias, request_id } = msg;
      sent.push(alias);
      const ok = alias !== 'room.socket3';
      ws.send(JSON.stringify({ type: 'action_result', request_id, ok, error: ok ? null : 'ha_error' }));
      if (ok) ws.send(JSON.stringify({
        type: 'device_update', alias, state: { ...devices[alias], on: false },
      }));
    });
    ws.send(JSON.stringify({
      type: 'snapshot', ha_connected: true, devices, rooms: [{ id: 'room', name: '测试房间' }],
      scenes: [], schedules: [],
    }));
  });
  await page.goto('/?token=dev-token&kiosk=1&room=room');
  await page.locator('.scene-all-off').click();
  const summary = page.locator('.batch-result');
  await expect(summary).toContainText('已确认关闭 3 台');
  await expect(summary).toContainText('未确认：风扇插座');
  await expect(summary).toContainText('跳过：落地灯');
  expect(sent).toHaveLength(4);
  expect(sent).not.toContain('room.socket4');
  await summary.click();
  await expect(summary).toBeHidden();
});
