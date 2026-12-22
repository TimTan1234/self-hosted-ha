import { homeSample } from './homeSample';
import { expect, test } from '@playwright/test';

test('family rooms derive controls and room artwork from the current home configuration', async ({ page }) => {
  const snapshot = homeSample();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(new Date(2026, 11, 16, 22, 36));
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'dark'));
  let send = (_message: object) => {};
  await page.routeWebSocket('**/ws**', ws => {
    send = message => ws.send(JSON.stringify(message));
    send(snapshot);
  });
  const capture = async (name: string) => {
    await expect(page.locator('.room-art')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/' + name + '.png', animations: 'disabled' });
  };
  await page.goto('/room/gaming_room?token=dev-token');
  await expect(page.locator('.room-scene')).toHaveCount(2);
  await expect(page.locator('.room-scenes')).toContainText('关 8 盏灯');
  await expect(page.locator('.room-metrics')).toContainText('24.5°C');
  await capture('family-studio');
  const update = (alias: string, patch: object) => send({
    type: 'device_update', alias, state: { ...snapshot.devices[alias], ...patch },
  });
  update('gaming_room.light_strip', { available: false });
  await expect(page.locator('.desk-strip')).toHaveAttribute('opacity', '0');
  await expect(page.locator('.monitor-bar')).not.toHaveAttribute('opacity', '0');
  update('gaming_room.temperature', { available: false });
  await expect(page.locator('.room-metrics')).not.toContainText('24.5');
  await page.getByRole('link', { name: 'Bedroom-Yi Nuo' }).click();
  await expect(page.locator('.room-metrics')).toContainText('彩灯');
  await expect(page.locator('.room-scene')).toHaveCount(0);
  await capture('family-bedroom');
  await page.locator('.room-metrics button', { hasText: '彩灯' }).click();
  await expect(page.locator('.device-drawer .detail-titles h1')).toHaveText('彩灯');
  await page.keyboard.press('Escape');
  await expect(page.locator('.device-drawer')).toHaveCount(0);
  await page.getByRole('link', { name: 'Bedroom-Poo Yee' }).click();
  await expect(page.locator('.room-metrics')).not.toContainText('彩灯');
  await expect(page.locator('.room-art')).not.toHaveClass(/lit/);
  await capture('family-second-bedroom');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.locator('.room-art .turning')).toHaveCSS('animation-name', 'none');
  await page.clock.setFixedTime(new Date(2026, 11, 17, 11, 24));
  await page.goto('/room/living_room?token=dev-token');
  await page.locator('.rail-theme-btn', { hasText: '浅色' }).click();
  await expect(page.locator('.room-metrics')).toContainText('76%');
  await expect(page.locator('.room-art .air')).toHaveCount(1);
  await expect(page.locator('.device-portrait')).toHaveCount(2);
  await expect(page.locator('.device-portrait button')).toHaveCount(0);
  await capture('family-living');
  await page.locator('.featured-device .tile-open-btn', { hasText: '净化器' }).click();
  await expect(page.locator('.device-drawer .hw-stage-purifier')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.device-drawer')).toHaveCount(0);
  update('living_room.purifier', { on: false });
  await expect(page.locator('.room-art .air')).toHaveCount(0);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(page.locator('.room-header')).toBeInViewport();
  expect(errors).toEqual([]);
});

test('room changes immediately remove cross-room shortcuts and long names keep controls accessible', async ({ page }) => {
  const snapshot = homeSample();
  const actions: string[] = [];
  let update = (_alias: string, _change: object) => {};
  await page.routeWebSocket('**/ws**', ws => {
    ws.onMessage(data => {
      const frame = JSON.parse(data.toString());
      if (frame.type === 'action') actions.push(frame.alias);
    });
    update = (alias, change) => {
      const state = { ...snapshot.devices[alias], ...change };
      ws.send(JSON.stringify({ type: 'device_update', alias, state }));
    };
    ws.send(JSON.stringify(snapshot));
  });
  await page.goto('/room/gaming_room?token=dev-token');
  await expect(page.locator('.room-scene')).toHaveCount(2);
  update('gaming_room.light_strip', { room: 'living_room' });
  await expect(page.locator('.room-scene')).toHaveCount(0);
  await expect(page.locator('.desk-strip')).toHaveAttribute('opacity', '0');
  await page.getByRole('link', { name: 'Bedroom-Yi Nuo' }).click();
  const longName = '床边阅读灯 · Bedroom-Adjustable-Lighting-Left-Hand-Side';
  update('bedroom_yinuo.colour_light', { name: longName });
  const card = page.locator('.featured-device', { hasText: longName });
  await expect(card).toBeVisible();
  for (const width of [1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(card.locator('.tile-power-btn')).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await card.evaluate(el => {
      const image = el.querySelector('.device-portrait')!.getBoundingClientRect();
      const name = el.querySelector('.tile-name')!.getBoundingClientRect();
      return image.bottom <= name.top;
    })).toBe(true);
  }
  await card.locator('.tile-power-btn').click();
  await expect.poll(() => actions).toEqual(['bedroom_yinuo.colour_light']);
});

test('home light inventory and room filters use confirmed local data without sending actions', async ({ page }) => {
  const snapshot = homeSample();
  const actions: string[] = [];
  let update = (_alias: string, _change: object) => {};
  await page.routeWebSocket('**/ws**', ws => {
    ws.onMessage(data => {
      const frame = JSON.parse(data.toString());
      if (frame.type === 'action') actions.push(frame.alias);
    });
    update = (alias, change) => ws.send(JSON.stringify({
      type: 'device_update', alias, state: { ...snapshot.devices[alias], ...change },
    }));
    ws.send(JSON.stringify(snapshot));
  });
  await page.clock.setFixedTime(new Date(2026, 11, 16, 22, 36));
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'dark'));
  const capture = async (name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/' + name + '.png', animations: 'disabled' });
  };
  await page.goto('/?token=dev-token');
  const lightToggle = page.locator('.lights-trigger');
  const list = page.locator('#home-light-list');
  const metrics = page.locator('.env-overview-card');
  await expect(lightToggle).toContainText('10 台运行');
  await expect(page.locator('.room-preview')).toHaveCount(4);
  await expect(page.locator('.mini-model')).toHaveCount(6);
  await capture('home-family-night');
  await lightToggle.click();
  await expect(list.locator('.detail.illuminated')).toHaveCount(10);
  await list.getByRole('button', { name: '全部设备' }).click();
  await expect(list.locator('.detail')).toHaveCount(36);
  await list.getByRole('button', { name: '只看运行和待确认' }).click();
  await capture('home-light-list');
  await list.getByRole('button', { name: /^桌沿灯带/ }).click();
  await expect(page.locator('.device-drawer .detail-titles h1')).toHaveText('桌沿灯带');
  await page.keyboard.press('Escape');
  await expect(list).toBeVisible();
  update('gaming_room.light_strip', { available: false });
  await expect(list.getByRole('button', { name: /^桌沿灯带/ })).toContainText('待确认');
  await expect(lightToggle).toContainText('9 台运行，1 台待确认');
  await page.locator('.room-filter-track').getByRole('button', { name: 'Bedroom-Yi Nuo', exact: true }).click();
  await expect(list).toBeHidden();
  await expect(metrics).not.toContainText('24.5');
  await expect(metrics).toContainText('彩灯');
  await expect(page.locator('.home-horizon .focused-art')).toBeVisible();
  await expect(page.locator('.scene-chip-run')).toHaveCount(0);
  await page.locator('.room-filter-track').getByRole('button', { name: 'Living Room', exact: true }).click();
  await expect(metrics).toContainText('76%');
  await expect(metrics).not.toContainText('Gaming Room');
  await capture('home-living-focus');
  await page.clock.setFixedTime(new Date(2026, 11, 17, 10, 15));
  await page.goto('/?token=dev-token');
  await page.locator('.rail-theme-btn', { hasText: '浅色' }).click();
  await expect(lightToggle).toContainText('10 台运行');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await capture('home-family-day');
  expect(actions).toEqual([]);
});

test('detail studio previews RGB, respects speed steps and displays sampled readings', async ({ page }) => {
  const snapshot = homeSample();
  const devices = snapshot.devices;
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  const now = new Date(2026, 11, 16, 22, 36);
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'dark'));
  const strip = devices['gaming_room.light_strip'];
  strip.actions.push('set_brightness', 'set_color_temp');
  Object.assign(strip, { color_modes: ['rgb', 'color_temp'], min_color_temp_k: 2000, max_color_temp_k: 6500 });
  const fan = devices['gaming_room.fan'];
  fan.actions.push('set_percentage', 'oscillate', 'set_direction', 'set_preset_mode');
  Object.assign(fan, { preset_modes: ['标准', '自然风', '睡眠'], preset_mode: '自然风' });
  Object.assign(devices['gaming_room.moes_power'], {
    unit: 'W', value: 36.4, device_class: 'power', last_changed: now.toISOString(),
  });
  const actions: object[] = [];
  let update = (_alias: string, _patch: object) => {};
  await page.routeWebSocket('**/ws**', ws => {
    ws.send(JSON.stringify(snapshot));
    update = (alias, patch) => ws.send(JSON.stringify({
      type: 'device_update', alias, state: { ...devices[alias], ...patch },
    }));
    ws.onMessage(raw => {
      const msg = JSON.parse(raw.toString());
      if (!msg.action) return;
      actions.push(msg.params);
      ws.send(JSON.stringify({ type: 'action_result', request_id: msg.request_id, ok: true }));
      update(msg.alias, msg.params);
    });
  });
  const capture = async (name: string) => {
    if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/detail-' + name + '.png', animations: 'disabled' });
  };
  await page.goto('/?token=dev-token');
  await page.locator('.lights-trigger').click();
  await page.locator('#home-light-list').getByRole('button', { name: /^桌沿灯带/ }).click();
  const panel = page.locator('.device-drawer');
  await panel.getByLabel('自定义灯光颜色').fill('#bd86ff');
  await expect(panel.locator('.hero-readout')).toHaveText('颜色预览');
  await capture('palette');
  await panel.getByRole('button', { name: '晴空蓝' }).click();
  await expect(panel.locator('.draft-actions')).toContainText('#76C2E0');
  await panel.getByRole('button', { name: '取消', exact: true }).click();
  await expect(panel.locator('.hero-readout')).toHaveText('65%');
  expect(actions).toEqual([]);
  await panel.getByLabel('自定义灯光颜色').fill('#bd86ff');
  await panel.getByRole('button', { name: '应用颜色' }).click();
  await expect.poll(() => actions).toEqual([{ rgb: [189, 134, 255] }]);
  await page.goto('/device/gaming_room.fan?token=dev-token');
  await expect(page.getByText('轻风 25%')).toBeVisible();
  await capture('breeze');
  await page.getByRole('button', { name: '提高风速档位' }).click();
  await expect.poll(() => actions[1]).toEqual({ percentage: 50 });
  update(fan.alias, { percentage: null });
  await expect(page.locator('.slider-val')).toHaveText('—');
  await page.goto('/device/living_room.purifier?token=dev-token');
  await expect(page.locator('.readings')).toContainText('76%');
  await capture('air');
  update('living_room.purifier_filter', { available: false });
  await expect(page.locator('.readings')).not.toContainText('76%');
  await page.route('**/api/devices/*/history**', route => {
    const hours = Number(new URL(route.request().url()).searchParams.get('hours'));
    if (hours === 1) return route.fulfill({ status: 502, json: {} });
    const points = Array.from({ length: 121 }, (_, i) => ({
      t: now.getTime() / 1000 - (120 - i) * hours * 30,
      v: i === 120 ? 36.4 : hours + (i > 88 || i < 8 ? 14 : i > 42 && i < 54 ? 9 : 0)
        + Math.sin(i / 3) + Math.cos(i * 2),
    }));
    return route.fulfill({ json: { points: points.reverse() } });
  });
  await page.goto('/device/gaming_room.moes_power?token=dev-token');
  await expect(page.locator('.uplot canvas')).toBeVisible();
  await expect(page.locator('.stats')).toContainText('36.4W');
  await capture('power');
  await page.locator('.u-over').hover();
  await expect(page.locator('.stats')).not.toContainText('最近采样');
  await page.getByRole('button', { name: '6 小时', exact: true }).click();
  await expect(page.locator('.stats')).toContainText('4.0W');
  await page.getByRole('button', { name: '1 小时', exact: true }).click();
  await expect(page.getByText('重新加载')).toBeVisible();
  expect(errors).toEqual([]);
});

test('insights separates room air, energy and charging without issuing actions', async ({ page }) => {
  const snapshot = homeSample();
  const now = new Date(2026, 11, 16, 22, 36);
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'dark'));
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const devices = snapshot.devices;
  Object.assign(devices['gaming_room.moes_power'], { name: '照明功率', unit: 'W', value: 36.4, device_class: 'power' });
  Object.assign(devices['gaming_room.pc_energy'], { name: '电脑用电', unit: 'kWh', value: 128.62, device_class: 'energy' });
  Object.assign(devices['other.charger_status'], { name: '充电状态', value: 'charging' });
  Object.assign(devices['other.charger_session_energy'], { name: '本次充电', unit: 'kWh', value: 12.38, device_class: 'energy' });
  Object.assign(devices['other.nas_temperature'], { name: 'NAS', unit: '°C', value: 65, device_class: 'temperature' });
  let update = (_alias: string, _patch: object) => {};
  await page.routeWebSocket('**/ws**', ws => {
    ws.send(JSON.stringify(snapshot));
    update = (alias, patch) => ws.send(JSON.stringify({ type: 'device_update', alias, state: { ...devices[alias], ...patch } }));
    ws.onMessage(raw => { if (JSON.parse(raw.toString()).action) errors.push('unexpected command'); });
  });
  let requests = 0;
  await page.route('**/api/devices/*/history**', async route => {
    requests++;
    const url = new URL(route.request().url());
    const alias = url.pathname.split('/')[3]!;
    const hours = Number(url.searchParams.get('hours'));
    const value = devices[alias].value;
    const end = await page.evaluate(() => Date.now());
    const points = Array.from({ length: 97 }, (_, i) => ({
      t: end / 1000 - (96 - i) * hours * 37.5,
      v: i === 96 ? value : alias.endsWith('power')
        ? 4 + (i < 5 || i > 74 ? 32 : i > 31 && i < 49 ? 18 : 0) + Math.sin(i / 3) + Math.sin(i * 5)
        : alias.endsWith('energy') ? value - (96 - i) * .07 : value + Math.sin(i / 14),
    }));
    if (alias.endsWith('pc_energy')) await new Promise(resolve => setTimeout(resolve, 350));
    await route.fulfill({ json: { points } });
  });
  await page.goto('/?token=dev-token');
  await page.getByRole('link', { name: '环境与能源' }).click();
  const center = page.locator('.insights');
  const stats = center.locator('.stats');
  const capture = async (name: string) => {
    await expect(center.locator('.uplot canvas')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/insights-' + name + '.png', animations: 'disabled' });
  };
  await expect(center.locator('.zones')).not.toContainText('其他');
  await expect(center.locator('.metrics')).toContainText('24.5°C');
  await expect(stats).toContainText('36.4W');
  await expect(center.locator('.charging')).toContainText('充电中');
  await capture('night');
  await center.getByRole('button', { name: /电脑用电/ }).click();
  await expect.poll(() => requests).toBe(2);
  await center.getByRole('button', { name: /本次充电/ }).click();
  await expect(stats).toContainText('12.38kWh');
  await page.waitForTimeout(400);
  await expect(stats).not.toContainText('128.62');
  await center.getByRole('button', { name: '6 小时' }).click();
  await expect(center.getByText('6 小时趋势')).toBeVisible();
  await center.getByRole('link', { name: '设备详情' }).click();
  await expect(page.locator('.device-drawer .detail-titles h1')).toHaveText('本次充电');
  await page.keyboard.press('Escape');
  await expect(center.getByText('6 小时趋势')).toBeVisible();
  await expect(stats).toContainText('12.38kWh');
  await center.getByRole('button', { name: /温度/ }).click();
  await expect(stats).toContainText('24.5°C');
  await center.getByRole('button', { name: 'Living Room' }).click();
  await expect(center.locator('.metrics button')).toHaveCount(1);
  await expect(center.locator('.metrics')).not.toContainText('24.5');
  await expect(center.getByRole('button', { name: /PM2.5/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(stats).toContainText('8.0μg/m³');
  update('living_room.pm25', { available: false });
  await expect(center.locator('.metrics')).toContainText('待确认');
  await expect(center.locator('.metrics')).not.toContainText('8μg');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.clock.setFixedTime(new Date(2026, 11, 17, 10, 9));
  await page.reload();
  await page.getByRole('button', { name: '浅色', exact: true }).click();
  await center.getByRole('button', { name: /温度/ }).click();
  await expect(stats).toContainText('24.5°C');
  await capture('day');
  expect(errors).toEqual([]);
});

test('insights keeps HA readings unconfirmed independently of vehicle connectivity', async ({ page }) => {
  const snapshot = homeSample();
  const meter = snapshot.devices['gaming_room.moes_power'];
  Object.assign(meter, { name: '灯具功率', unit: 'W', value: 14, options: { history: false } });
  const vehicle = { ...meter, alias: 'garage.car', type: 'vehicle', name: '家庭用车', soc: 78, charging: null };
  const charger = { ...meter, alias: 'garage.ev', type: 'ev_charger', name: '车库充电桩',
    power_kw: 0, session_energy_kwh: 5, status: 'idle', faults: [] };
  snapshot.devices = { [meter.alias]: meter, [vehicle.alias]: vehicle, [charger.alias]: charger };
  let disconnect = () => {};
  await page.routeWebSocket('**/ws**', ws => {
    ws.send(JSON.stringify(snapshot));
    disconnect = () => ws.send(JSON.stringify({ type: 'connection', ha_connected: false }));
  });
  await page.goto('/insights?token=dev-token');
  const center = page.locator('.insights');
  await expect(center).toContainText('暂无可查看历史的传感器');
  await expect(center).toContainText('14W');
  disconnect();
  await expect(center).not.toContainText('14W');
  await expect(center).toContainText('待确认');
  await expect(center).toContainText('78%');
  await expect(center).toContainText('0 kW');
});

test('one tap on a slider end sends one command, drags end on the final value, same tap works after external change', async ({ page }) => {
  const snapshot = homeSample();
  const light = snapshot.devices['gaming_room.light_strip'];
  Object.assign(light, {
    on: true, brightness: 65, rgb: null, color_temp_k: 4000, color_modes: ['color_temp'],
    min_color_temp_k: 2500, max_color_temp_k: 9000,
    actions: ['turn_on', 'turn_off', 'set_brightness', 'set_color_temp'],
  });
  const sent: Array<{ action: string; params: Record<string, number> }> = [];
  let update = (_alias: string, _patch: object) => {};
  await page.routeWebSocket('**/ws**', ws => {
    ws.send(JSON.stringify(snapshot));
    update = (alias, patch) => ws.send(JSON.stringify({
      type: 'device_update', alias, state: { ...snapshot.devices[alias], ...patch },
    }));
    ws.onMessage(raw => {
      const msg = JSON.parse(raw.toString());
      if (!msg.action) return;
      sent.push({ action: msg.action, params: msg.params });
      ws.send(JSON.stringify({ type: 'action_result', request_id: msg.request_id, ok: true }));
      update(msg.alias, msg.params);
    });
  });
  await page.goto('/device/gaming_room.light_strip?token=dev-token');
  const ct = page.locator('.tick-slider-box').filter({ hasText: '色温' });
  const bri = page.locator('.tick-slider-box').filter({ hasText: '亮度调节' });
  const ctTrack = await ct.locator('.warm-slider-track').boundingBox();
  const briTrack = await bri.locator('.warm-slider-track').boundingBox();
  expect(ctTrack && briTrack).toBeTruthy();
  const ctY = ctTrack!.y + ctTrack!.height / 2;
  const ctSent = () => sent.filter(m => m.action === 'set_color_temp').map(m => m.params.color_temp_k);

  await page.mouse.click(ctTrack!.x + 1, ctY);
  await expect.poll(ctSent, { timeout: 5_000 }).toEqual([2500]);
  await page.waitForTimeout(400);
  expect(ctSent()).toEqual([2500]);

  await page.mouse.click(briTrack!.x + briTrack!.width / 2, briTrack!.y + briTrack!.height / 2);
  await expect.poll(() => sent.filter(m => m.action === 'set_brightness').length, { timeout: 5_000 }).toBe(1);
  await page.waitForTimeout(400);
  const briValue = Number(await bri.getByRole('slider').inputValue());
  expect(sent.filter(m => m.action === 'set_brightness')).toEqual([{ action: 'set_brightness', params: { brightness: briValue } }]);

  await page.mouse.move(ctTrack!.x + ctTrack!.width * 0.5, ctY);
  await page.mouse.down();
  await page.mouse.move(ctTrack!.x + ctTrack!.width * 0.8, ctY, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const finalCt = Number(await ct.getByRole('slider').inputValue());
  expect(ctSent().at(-1)).toBe(finalCt);
  expect(finalCt).toBeGreaterThan(2500);

  update(light.alias, { color_temp_k: 5000 });
  await expect(ct.getByRole('slider')).toHaveValue('5000', { timeout: 5_000 });
  const before = ctSent().length;
  await page.mouse.click(ctTrack!.x + 1, ctY);
  await expect.poll(ctSent, { timeout: 5_000 }).toHaveLength(before + 1);
  expect(ctSent().at(-1)).toBe(2500);
  await page.waitForTimeout(400);
  expect(ctSent()).toHaveLength(before + 1);
});
