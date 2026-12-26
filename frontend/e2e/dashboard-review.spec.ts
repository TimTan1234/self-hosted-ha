import { expect, test } from '@playwright/test';
import { homeSample } from './homeSample';

test.use({ isMobile: true, hasTouch: true, reducedMotion: 'reduce', viewport: { width: 320, height: 568 } });

function sensor(id: string, name: string, device_class: string, unit: string, value: string | number) {
  return {
    alias: 'study.' + id, room: 'study', type: 'sensor', name, device_class, unit, value,
    available: true, favorite: true, pending: false, actions: [], options: { history: false },
  };
}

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
  expect(await air.evaluate(el => {
    const link = el.getBoundingClientRect();
    const strip = el.parentElement!.getBoundingClientRect();
    return Math.min(link.top - strip.top, strip.bottom - link.bottom);
  })).toBeGreaterThanOrEqual(4);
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
  const sixHours = page.getByRole('button', { name: '6 小时', exact: true });
  await sixHours.tap();
  await expect(sixHours).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.reading').tap();
  await expect(page).toHaveURL(/\/device\/gaming_room\.pc_energy/);
  await page.goBack();
  await expect(page.locator('.reading')).toHaveAccessibleName(/游戏室 电量 128.6kWh/);
  await expect(sixHours).toHaveAttribute('aria-pressed', 'true');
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

test('小屏上不把电脑温度当作室温，屏蔽无效读数并保留电量单位', async ({ page }) => {
  const list = [
    sensor('cpu_temperature', '电脑温度', 'temperature', '°C', 67),
    sensor('temperature', '室温', 'temperature', '°C', 'unavailable'),
    sensor('humidity', '湿度', 'humidity', '%', 'unknown'),
    sensor('pm25', '颗粒物', 'pm25', 'μg/m³', -1),
    sensor('desk', '书桌温度', 'temperature', '°C', -3.7),
    sensor('energy', '电量', 'energy', 'kWh', 12345.62),
    sensor('lux', '照度', 'illuminance', 'lx', 34567),
  ];
  const devices = Object.fromEntries(list.map(d => [d.alias, d]));
  await page.routeWebSocket('**/ws**', ws => ws.send(JSON.stringify({
    type: 'snapshot', ha_connected: true, devices, rooms: [{ id: 'study', name: '书房' }], scenes: [], schedules: [],
  })));
  await page.goto('/?token=dev-token');
  await expect(page.locator('.home-header h1')).toHaveText('-3.7°');
  await expect(page.locator('.humidity')).toHaveCount(0);
  await expect(page.locator('.tile[data-alias="study.temperature"] .tile-open-btn')).toHaveAccessibleName(/没有读数/);
  await expect(page.locator('.tile[data-alias="study.pm25"] .tile-value')).toHaveText('—');
  const energy = page.locator('.tile[data-alias="study.energy"] .tile-value');
  await expect(energy).toHaveText('12345.6kWh');
  expect(await energy.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await page.locator('.room-portal').tap();
  await expect(page.locator('.room-metrics')).toHaveText('-3.7°');
  await expect(page.locator('main')).not.toContainText(/unknown|unavailable|-1μg/);
  await page.locator('.readings').getByRole('button', { name: /室温.*没有读数/ }).tap();
  await expect(page.locator('.detail-page').getByRole('img', { name: '没有读数' })).toBeVisible();
  await page.goto('/insights');
  await expect(page.locator('.metrics').getByRole('button', { name: /湿度.*没有读数/ })).toBeVisible();
  for (const width of [320, 390, 960]) {
    await page.setViewportSize({ width, height: 680 });
    expect(await page.locator('.metrics button').evaluateAll(buttons => buttons.every(button => {
      const arrow = button.querySelector('svg')!.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      return box.right - arrow.right <= 12 && button.scrollWidth <= button.clientWidth + 1;
    }))).toBe(true);
  }
});

test('房间顶部的四项读数在窄屏和放大文字时完整可见', async ({ page }) => {
  const list = [
    sensor('temperature', '温度', 'temperature', '°C', -12.95),
    sensor('humidity', '湿度', 'humidity', '%', 0),
    sensor('pm25', '颗粒物', 'pm25', 'μg/m³', 137),
    sensor('purifier_filter', '滤芯', 'purifier_filter', '%', 76),
  ];
  await page.routeWebSocket('**/ws**', ws => ws.send(JSON.stringify({
    type: 'snapshot', ha_connected: true, devices: Object.fromEntries(list.map(d => [d.alias, d])),
    rooms: [{ id: 'study', name: '书房' }], scenes: [], schedules: [],
  })));
  await page.goto('/room/study?token=dev-token');
  const metrics = page.locator('.room-metrics');
  await expect(metrics.locator('button')).toHaveCount(4);
  await page.evaluate(() => document.fonts.ready);
  for (const fontSize of [16, 20]) {
    await page.evaluate(size => { document.documentElement.style.fontSize = size + 'px'; }, fontSize);
    const { clipped, rows } = await metrics.evaluate(strip => {
      const items = [...strip.querySelectorAll('button')];
      return {
        clipped: [strip, ...items].some(el => el.scrollWidth > el.clientWidth + 1),
        rows: new Set(items.map(el => el.offsetTop)).size,
      };
    });
    expect(clipped).toBe(false);
    if (fontSize === 16) expect(rows).toBe(1);
  }
  await metrics.getByRole('button', { name: /滤芯 76%/ }).tap();
  await expect(page.locator('.detail-page .detail-value')).toHaveText('76%');
});

test('当前读数缺失时，图表保留历史单位和真实采样时间，排除无效的颗粒物数值', async ({ page }) => {
  const now = Date.parse('2026-12-26T12:30:00Z');
  await page.clock.setFixedTime(new Date(now));
  const air = { ...sensor('air', '细颗粒物', 'pm25', 'μg/m³', 'unknown'), options: { history: true } };
  await page.routeWebSocket('**/ws**', ws => ws.send(JSON.stringify({
    type: 'snapshot', ha_connected: true, devices: { [air.alias]: air },
    rooms: [{ id: 'study', name: '书房' }], scenes: [], schedules: [],
  })));
  const end = now / 1000 - 1800;
  await page.route('**/api/devices/*/history**', route => route.fulfill({ json: {
    points: [{ t: end - 3600, v: -1 }, { t: end - 1800, v: 0 }, { t: end, v: 12 }],
  } }));
  await page.goto('/insights?token=dev-token&sensor=study.air');
  await expect(page.locator('.metrics button')).toHaveText(/^PM2\.5\s*—$/);
  const samples = page.locator('.stats strong');
  await expect(samples).toHaveText(['0μg/m³', '12μg/m³', '12μg/m³']);
  const latest = await page.evaluate(t => new Date(t * 1000).toLocaleTimeString('zh-CN', {
    hour: '2-digit', minute: '2-digit', hour12: false,
  }), end);
  await expect(page.locator('.stats time')).toContainText(latest);
  await page.locator('.reading').tap();
  await expect(page.locator('.detail-page .stats strong')).toHaveText(['0μg/m³', '12μg/m³', '12μg/m³']);
});

test('环境图表在窄屏和宽屏之间切换时跟随容器并保持选定范围', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const temp = { ...sensor('desk', '书桌温度', 'temperature', '°C', 23), options: { history: true } };
  await page.routeWebSocket('**/ws**', ws => ws.send(JSON.stringify({
    type: 'snapshot', ha_connected: true, devices: { [temp.alias]: temp },
    rooms: [{ id: 'study', name: '书房' }], scenes: [], schedules: [],
  })));
  const now = Math.floor(Date.now() / 1000);
  await page.route('**/api/devices/*/history**', route => route.fulfill({ json: {
    points: [{ t: now - 1800, v: 22 }, { t: now - 60, v: 23 }],
  } }));
  await page.goto('/insights?token=dev-token');
  const range = page.getByRole('button', { name: '6 小时', exact: true });
  await range.tap();
  const chart = page.locator('.chart-host .uplot');
  await expect(chart).toBeVisible();
  for (const width of [390, 1280, 320, 1024, 390]) {
    await page.setViewportSize({ width, height: 812 });
    await expect.poll(() => chart.evaluate(plot => ({
      fits: Math.abs(plot.clientWidth - plot.parentElement!.clientWidth) <= 1,
      height: plot.clientHeight,
    }))).toEqual({ fits: true, height: width >= 1024 ? 340 : 230 });
    await expect(range).toHaveAttribute('aria-pressed', 'true');
  }
  expect(errors).toEqual([]);
});
