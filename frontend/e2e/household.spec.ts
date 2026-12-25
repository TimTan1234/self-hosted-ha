import { test, expect } from '@playwright/test';
import { homeSample } from './homeSample';

test('protected power defaults to cancel and sends one confirmed explicit off', async ({ page }) => {
  const alias = 'study.outlet';
  const device = { alias, name: '书房插座', type: 'switch', room: 'study', on: true,
    protect_power: true, actions: ['toggle', 'turn_off', 'turn_on'], available: true, options: {} };
  const requests: string[] = [];
  await page.routeWebSocket('**/ws**', ws => {
    ws.onMessage(data => { if (JSON.parse(data.toString()).type === 'action') requests.push('ws'); });
    ws.send(JSON.stringify({ type: 'snapshot', ha_connected: true, devices: { [alias]: device },
      rooms: [{ id: 'study', name: '书房' }], scenes: [], schedules: [] }));
  });
  await page.route('**/power-off-confirmation', route => {
    requests.push('prepare');
    return route.fulfill({ json: { ticket: 'once' } });
  });
  await page.route('**/actions/*', route => {
    requests.push(route.request().url().split('/').pop() + '-' + route.request().headers()['x-power-confirmation']);
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/device/study.outlet?token=dev-token');
  const toggle = page.getByRole('switch', { name: '书房插座电源', checked: true });
  await toggle.click();
  const review = page.getByRole('alertdialog');
  await expect(review).toContainText('立即断电');
  await expect(review.getByRole('button', { name: '取消' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(review).toBeHidden();
  expect(requests).toEqual([]);
  await toggle.click();
  await review.getByRole('button', { name: '确认断电' }).click();
  await expect.poll(() => requests).toEqual(['prepare', 'turn_off-once']);
});

test('recovery reminder waits for sync and acknowledging never sends a control', async ({ page }) => {
  const due = '2026-12-08T01:00:00+08:00';
  const posts: string[] = [];
  const alias = 'study.lamp';
  const state = { alias, name: '书房灯', type: 'switch', room: 'study', on: true, available: true,
    actions: ['turn_on', 'turn_off'], options: {} };
  let reconnect = () => {};
  await page.routeWebSocket('**/ws**', ws => {
    reconnect = () => ws.send(JSON.stringify({ type: 'connection', ha_connected: true }));
    ws.onMessage(data => { if (JSON.parse(data.toString()).type === 'action') posts.push('ws'); });
    ws.send(JSON.stringify({ type: 'snapshot', ha_connected: false, rooms: [{ id: 'study', name: '书房' }],
      devices: { [alias]: state }, scenes: [], schedules: [{
        id: 'night', name: '睡前', enabled: true, days: [1], at: '23:00',
        then: { device: alias, action: 'turn_on' }, until: null,
        missed_targets: { until: { device: alias, action: 'turn_off' } },
        missed: { until: due },
      }] }));
  });
  await page.route('**/api/schedules/**', route => {
    const request = route.request();
    posts.push(new URL(request.url()).pathname);
    expect(request.postDataJSON()).toEqual({ phase: 'until', due });
    return route.fulfill({ json: {} });
  });
  await page.goto('/?token=dev-token');
  await expect(page.getByText(/Home Assistant 离线/).first()).toBeVisible();
  const panel = page.getByRole('region', { name: '定时待核对' });
  await expect(panel).toBeHidden();
  reconnect();
  await page.locator('.household-review summary').click();
  await expect(panel).toContainText('书房灯');
  await expect(panel.getByRole('link')).toContainText('的结束动作可能没有执行');
  await panel.getByRole('button', { name: '睡前结束动作已核对' }).click();
  await expect(panel).toBeHidden();
  expect(posts).toEqual(['/api/schedules/night/acknowledge']);
});

test('family phone can use a favorite, run sleep, trace a light and pause shared tasks', async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const snapshot = homeSample();
  const alias = 'gaming_room.monitor_light';
  const lamp = snapshot.devices[alias];
  lamp.on = false;
  lamp.favorite_order = 0;
  snapshot.devices['living_room.fan'].favorite_order = 1;
  const auto = {
    id: 'reading', name: '回房开灯', actions: [{ device: alias, action: 'turn_on', params: {} }],
    auto: { enabled: true, triggers: [{ device: 'gaming_room.fan', kind: 'state', to: true }] },
  };
  const schedule = {
    name: '睡前照明', id: 'night', enabled: true, days: [1, 3], at: '22:00',
    then: { scene: 'reading' }, until: { at: '01:00', then: { device: 'living_room.fan', action: 'turn_off' } },
    next_run: '2030-01-01T01:00:00Z',
    next_phases: { at: '2030-01-02T22:00:00Z', until: '2030-01-01T01:00:00Z' },
  };
  const sent: string[] = [];
  let inform = (_event: unknown) => {};
  await page.routeWebSocket('**/ws**', ws => {
    inform = event => ws.send(JSON.stringify(event));
    inform(snapshot);
    ws.onMessage(raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ping') inform({ type: 'pong' });
      if (msg.type !== 'action') return;
      sent.push(msg.alias);
      lamp.on = true;
      inform({ type: 'device_update', alias, state: lamp });
      inform({ type: 'action_result', request_id: msg.request_id, ok: true });
    });
  });
  await page.route('**/api/scenes/sleep/run', route => {
    sent.push('sleep');
    const sleep = snapshot.scenes.find((s: { id: string }) => s.id === 'sleep');
    lamp.on = false;
    inform({ type: 'device_update', alias, state: lamp });
    return route.fulfill({ json: { ok: true, scene: 'sleep', results: sleep.actions.map((a: { device: string }) =>
      ({ alias: a.device, ok: true, action: 'turn_off' })) } });
  });
  await page.route('**/api/activity?limit=1&device=*', route => route.fulfill({ json: [{
    id: 1, ts: '2026-12-20T07:00:00Z', kind: 'action', source: 'auto:reading',
    alias, action: 'turn_on', ok: true, params: {},
  }] }));
  await page.route('**/api/automations', route => route.fulfill({ json: [
    { name: 'night', enabled: true, description: '入夜开灯', target_scenes: ['reading'], next_run: '2030-01-01T23:30:00Z' },
    { name: 'monitor', enabled: true, description: '根据灯光调整风扇', references: [alias] },
    { name: 'other', enabled: true, description: '无关自动化', target_aliases: ['other'] },
  ] }));
  await page.route('**/api/scenes/reading/auto-enabled', route => {
    expect(route.request().method()).toBe('PUT');
    expect(route.request().postDataJSON()).toEqual({ enabled: false });
    sent.push('pause-trigger');
    return route.fulfill({ json: { ...auto, auto: { ...auto.auto, enabled: false } } });
  });
  await page.route('**/api/schedules/night/enabled', route => {
    expect(route.request().postDataJSON()).toEqual({ enabled: false });
    sent.push('pause-schedule');
    return route.fulfill({ json: { ...schedule, enabled: false, next_run: null } });
  });
  await page.goto('/?token=dev-token');
  const power = page.getByRole('button', { name: /^打开屏幕灯，/ });
  await expect(power).toBeVisible();
  await expect(page.locator('.tile-grid .tile').first()).toContainText('屏幕灯');
  const sleepButton = page.getByRole('button', { name: /^睡觉/ });
  await expect(sleepButton).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('home.png') });
  await power.click();
  await expect(page.getByRole('button', { name: /^关闭屏幕灯，/ })).toBeEnabled();
  await sleepButton.click();
  await page.getByRole('button', { name: '执行', exact: true }).click();
  await expect.poll(() => sent).toEqual([alias, 'sleep']);
  await expect(power).toBeEnabled();
  inform({ type: 'scenes', scenes: [...snapshot.scenes, auto] });
  inform({ type: 'schedules', schedules: [schedule] });
  inform({ type: 'device_update', alias, state: { ...lamp, on: true } });
  await page.getByRole('button', { name: /，屏幕灯.*打开详情$/ }).click();
  await page.locator('.detail-top [aria-label=更多]').click();
  const sources = page.getByRole('region', { name: '控制来源' });
  await expect(sources).toContainText('自动场景 · 回房开灯 · 开启');
  await expect(sources).toContainText('入夜开灯');
  await expect(sources).toContainText('下次定时检查');
  await expect(sources).toContainText('用作条件');
  await expect(sources).not.toContainText('无关自动化');
  await sources.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('sources.png') });
  const trigger = sources.getByRole('switch', { name: '场景自动执行 回房开灯' });
  expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await trigger.boundingBox())!.width).toBeGreaterThanOrEqual(44);
  await trigger.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('手动执行和每周定时不受影响。');
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeChecked();
  expect(sent).toEqual([alias, 'sleep']);
  await trigger.click();
  await dialog.getByRole('button', { name: '确认暂停' }).click();
  await expect(trigger).not.toBeChecked();
  await page.keyboard.press('Escape');
  await page.locator('.detail-top [aria-label=定时]').click();
  const weekly = page.getByRole('region', { name: '每周定时' });
  await expect(weekly).toContainText('睡前照明');
  const correctTime = await page.evaluate(iso => new Date(iso).toLocaleTimeString('zh-CN',
    { hour: '2-digit', minute: '2-digit', hour12: false }), schedule.next_phases.at);
  await expect(weekly.locator('.item-meta')).toContainText(correctTime);
  await weekly.getByRole('switch', { name: '定时 睡前照明' }).click();
  await expect(dialog).toContainText('全家的手机和墙屏都会停用。已经打开的设备不会自动关。');
  await dialog.getByRole('button', { name: '确认暂停' }).click();
  await expect(weekly).toContainText('已停用');
  expect(sent).toEqual([alias, 'sleep', 'pause-trigger', 'pause-schedule']);
});
