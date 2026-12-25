import { expect, test, type Page } from '@playwright/test';
import axe from 'axe-core';
import { homeSample } from './homeSample';

const filter = 'living_room.purifier_filter';
const sensor = 'gaming_room.presence';
const lamp = 'gaming_room.light_strip';

async function prepare(page: Page) {
  const snapshot = homeSample();
  Object.assign(snapshot.devices[sensor], { device_class: 'occupancy', occupied: true, active: true });
  Object.assign(snapshot.devices['gaming_room.motion'], { device_class: 'motion', active: true, occupied: null });
  Object.assign(snapshot.devices[filter], { filter_level: 76, filter_threshold: null });
  const sent: string[] = [];
  let update = (_alias: string, _patch: object) => {};
  let connection = (_online: boolean) => {};
  await page.routeWebSocket('**/ws**', ws => {
    update = (alias, patch) => {
      const state = Object.assign(snapshot.devices[alias], patch);
      ws.send(JSON.stringify({ type: 'device_update', alias, state }));
    };
    connection = online => ws.send(JSON.stringify({ type: 'connection', ha_connected: online }));
    ws.onMessage(frame => {
      if (JSON.parse(String(frame)).type === 'action') sent.push(String(frame));
    });
    ws.send(JSON.stringify(snapshot));
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/automations?token=dev-token');
  const panel = page.getByRole('button', { name: '新建', exact: true });
  await expect(panel).toBeVisible();
  return { panel, snapshot, sent, update: (alias: string, patch: object) => update(alias, patch),
    connection: (online: boolean) => connection(online) };
}

async function checkLayout(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.addScriptTag({ content: axe.source });
  const issues = await page.evaluate(async () => {
    const result = await window.axe.run('.sheet', {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    });
    return result.violations.map(v => [v.id, v.nodes.map(n => [n.target, n.failureSummary])]);
  });
  expect(issues).toEqual([]);
}

test('vacancy draft selects actual same-room lights, confirms once and stays editable', async ({ page }, info) => {
  const { panel, update, snapshot, sent } = await prepare(page);
  const writes: object[] = [];
  await page.route('**/api/scenes', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: snapshot.scenes });
    const data = route.request().postDataJSON();
    writes.push(data);
    const created = { ...data, id: 'vacancy', version: '1', order: 30 };
    snapshot.scenes.push(created);
    await route.fulfill({ status: 201, json: created });
  });
  await page.route('**/api/scenes/vacancy', async route => {
    const data = route.request().postDataJSON();
    writes.push(data);
    expect(route.request().headers()['if-match']).toContain('1');
    await route.fulfill({ json: { ...data, id: 'vacancy', version: '2', order: 30 } });
  });
  await panel.press('Enter');
  await page.getByRole('button', { name: '没人时关灯' }).press('Enter');
  const draft = page.getByRole('form', { name: '无人关灯草稿' });
  await expect(draft.getByRole('option')).toHaveCount(1);
  await expect(draft.getByRole('spinbutton')).toHaveValue('10');
  await expect(draft.getByRole('checkbox')).toHaveCount(8);
  await expect(draft).not.toContainText('电脑插座');
  await expect(draft).not.toContainText('彩灯');
  const check = page.getByRole('button', { name: '核对设置' });
  await expect(check).toBeDisabled();
  await draft.getByLabel('场景名称').fill('游戏室无人关灯');
  await draft.getByLabel('桌沿灯带').check();
  await draft.getByRole('spinbutton').fill('0');
  await expect(check).toBeDisabled();
  await draft.getByRole('spinbutton').fill('10');
  await draft.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('vacancy.png') });
  await checkLayout(page);
  await check.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('10 分钟后，关闭桌沿灯带');
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
  await dialog.getByRole('button', { name: '取消' }).press('Enter');
  await check.click();
  update(lamp, { room: 'living_room' });
  await dialog.getByRole('button', { name: '确认保存并启用' }).click();
  await expect(draft).toContainText('请重新核对');
  expect(writes).toEqual([]);
  update(lamp, { room: 'gaming_room' });
  await check.click();
  await dialog.getByRole('button', { name: '确认保存并启用' }).click();
  await expect(draft.getByRole('link', { name: '游戏室无人关灯' })).toHaveCount(0);
  await expect(draft).not.toBeVisible();
  expect(writes).toEqual([{
    name: '游戏室无人关灯', icon: 'mdi:lightbulb-off',
    actions: [{ device: lamp, action: 'turn_off', params: {} }],
    auto: { enabled: true, vacancy_room: 'gaming_room', cooldown_minutes: 0,
      triggers: [{ device: sensor, kind: 'state', to: false, for_minutes: 10 }] },
  }]);
  await page.getByRole('link', { name: '游戏室无人关灯' }).click();
  await page.getByLabel('持续', { exact: true }).fill('15');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toMatchObject({ auto: { vacancy_room: 'gaming_room',
    triggers: [{ device: sensor, to: false, for_minutes: 15 }] } });
  expect(sent).toEqual([]);
});

test('filter reminder is inclusive, clears on replacement, handles a competing edit and can be removed', async ({ page }, info) => {
  const { panel, update, snapshot, sent, connection } = await prepare(page);
  const writes: object[] = [];
  await page.route('**/api/devices/*/filter-reminder', async route => {
    const data = route.request().postDataJSON();
    writes.push(data);
    update(filter, { filter_threshold: data.threshold });
    await route.fulfill({ json: snapshot.devices[filter] });
  });
  await panel.click();
  await page.getByRole('button', { name: '滤芯提醒', exact: true }).click();
  const draft = page.getByRole('form', { name: '滤芯提醒草稿' });
  await expect(draft.getByRole('option')).toHaveCount(1);
  await expect(draft.getByRole('spinbutton')).toHaveValue('10');
  await draft.getByRole('spinbutton').fill('101');
  const check = page.getByRole('button', { name: '核对设置' });
  await expect(check).toBeDisabled();
  await draft.getByRole('spinbutton').fill('10');
  await checkLayout(page);
  await check.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('剩余 10% 或更少时提醒全家。');
  await dialog.getByRole('button', { name: '确认保存并启用' }).click();
  await expect(draft).toHaveCount(0);
  expect(writes).toEqual([{ threshold: 10, previous: null }]);
  await page.goto('/');
  await expect(page.getByRole('region', { name: '常用设备' })).toBeVisible();
  const low = page.getByText('滤芯余量低');
  update(filter, { filter_level: 10.4, value: 10 });
  await expect(low).toHaveCount(0);
  update(filter, { filter_level: 10 });
  await low.click();
  await expect(page.getByText('滤芯 10%')).toBeVisible();
  await page.screenshot({ path: info.outputPath('filter-low.png') });
  connection(false);
  await expect(low).toHaveCount(0);
  connection(true);
  await expect(low).toBeVisible();
  update(filter, { filter_level: 100, value: 100 });
  await expect(low).toHaveCount(0);
  update(filter, { filter_level: 0, value: 0 });
  await low.click();
  await page.locator('.household-review').getByRole('link', { name: /滤芯 0%/ }).click();
  await expect(draft).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await draft.getByRole('spinbutton').fill('5');
  await page.screenshot({ path: info.outputPath('filter-settings.png') });
  await checkLayout(page);
  await check.click();
  update(filter, { filter_threshold: 15 });
  await dialog.getByRole('button', { name: '确认保存' }).click();
  await expect(draft).toContainText('家人已修改');
  await draft.getByRole('button', { name: '重新载入提醒' }).click();
  await expect(draft.getByRole('spinbutton')).toHaveValue('15');
  await draft.getByRole('spinbutton').fill('5');
  await check.click();
  await dialog.getByRole('button', { name: '确认保存' }).click();
  await expect(draft).toHaveCount(0);
  await panel.click();
  await page.getByRole('button', { name: '滤芯提醒', exact: true }).click();
  update(filter, { available: false, filter_level: null });
  await draft.getByRole('button', { name: '关闭提醒' }).click();
  await dialog.getByRole('button', { name: '确认关闭' }).click();
  await expect(draft).toHaveCount(0);
  expect(writes).toEqual([{ threshold: 10, previous: null }, { threshold: 5, previous: 15 },
    { threshold: null, previous: 5 }]);
  expect(sent).toEqual([]);
});
