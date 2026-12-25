import { test, expect } from '@playwright/test';
import { homeSample } from './homeSample';

test('phone can turn off one fan in two taps, then find moved and grouped devices', async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const snapshot = homeSample();
  const alias = 'living_room.fan';
  snapshot.devices['living_room.pm25'].parent = 'living_room.purifier';
  snapshot.devices['gaming_room.bulb_1'].parent = 'gaming_room.bulb_2';
  snapshot.devices['gaming_room.bulb_1'].display_as = 'fan';
  const actions: string[] = [];
  let update = (_id: string, _patch: object) => {};
  await page.routeWebSocket('**/ws**', ws => {
    update = (id, patch) => {
      const state = Object.assign(snapshot.devices[id], patch);
      ws.send(JSON.stringify({ type: 'device_update', alias: id, state }));
    };
    ws.onMessage(frame => {
      const msg = JSON.parse(frame.toString());
      if (msg.type !== 'action') return;
      actions.push(msg.alias + '/' + msg.action);
      update(msg.alias, { on: false });
      ws.send(JSON.stringify({ type: 'action_result', request_id: msg.request_id, ok: true }));
    });
    ws.send(JSON.stringify(snapshot));
  });
  await page.goto('/?token=dev-token');
  await page.getByRole('button', { name: /查看全部设备/ }).click();
  const list = page.getByRole('dialog', { name: /正在运行|全部设备/ });
  const living = list.getByRole('region', { name: '客厅' });
  await expect(living.getByRole('button', { name: '关闭风扇' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('all-devices.png') });
  await living.getByRole('button', { name: '关闭风扇' }).click();
  await expect.poll(() => actions).toEqual([alias + '/turn_off']);
  await expect(living.getByRole('button', { name: '关闭风扇' })).toHaveCount(0);
  await expect(living.getByRole('button', { name: '打开风扇' })).toBeVisible();
  await list.getByRole('region', { name: '游戏室' }).getByRole('button', { name: '关闭电脑插座' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click();
  await list.getByRole('button', { name: '全部设备' }).click();
  const search = list.getByRole('searchbox');
  await search.fill('客厅');
  await expect(list.locator('.tile')).toHaveCount(3);
  await expect(list.getByRole('button', { name: /空气净化器.*PM2.5/ })).toBeVisible();
  update(alias, { name: '新风扇', room: 'balcony' });
  await expect(list.locator('.tile')).toHaveCount(2);
  await search.fill('新风扇');
  await expect(list).toContainText('阳台');
  await expect(list.getByRole('button', { name: '打开新风扇' })).toBeVisible();
  await search.fill('顶灯 1');
  await expect(list.getByRole('button', { name: '打开顶灯 1' })).toBeVisible();
  update('gaming_room.bulb_1', { available: false });
  await expect(list.locator('.tile-open-btn')).toHaveAccessibleName(/设备离线/);
  await expect(list.locator('.tile-power-btn')).toBeDisabled();
  expect(actions).toEqual([alias + '/turn_off']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
