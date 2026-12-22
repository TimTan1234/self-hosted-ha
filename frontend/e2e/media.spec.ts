import { expect, test } from '@playwright/test';
import { homeSample } from './homeSample';

test('media by capability on phone and desktop, without power shortcuts or stale commands', async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const snapshot = homeSample();
  const screen = 'gaming_room.tv';
  const speaker = 'gaming_room.speaker';
  Object.assign(snapshot.devices[screen], {
    favorite: true, favorite_order: 0, state: 'playing', playing: true, title: '夜晚的雨声',
    volume: 35, actions: ['play', 'pause', 'play_pause', 'set_volume'],
  });
  Object.assign(snapshot.devices[speaker], {
    favorite: true, favorite_order: 1, state: 'idle', volume: null, actions: ['set_volume'],
  });
  const sent: string[] = [];
  let update = (_alias: string, _patch: object) => {};
  let connected = (_enabled: boolean) => {};
  await page.routeWebSocket('**/ws**', ws => {
    update = (alias, patch) => {
      const state = Object.assign(snapshot.devices[alias], patch);
      ws.send(JSON.stringify({ type: 'device_update', alias, state }));
    };
    connected = enabled => ws.send(JSON.stringify({ type: 'connection', ha_connected: enabled }));
    ws.onMessage(frame => {
      const { type, request_id, alias, action, params } = JSON.parse(String(frame));
      if (type !== 'action') return;
      sent.push(alias + '/' + action + (params?.volume == null ? '' : '/' + params.volume));
      if (action === 'set_volume') update(alias, { volume: params.volume });
      else update(alias, { state: action === 'pause' ? 'paused' : 'playing', playing: action !== 'pause' });
      ws.send(JSON.stringify({ type: 'action_result', request_id, ok: true }));
    });
    ws.send(JSON.stringify(snapshot));
  });
  await page.goto('/?token=dev-token');
  const home = page.getByRole('region', { name: '常用设备' });
  const tile = home.locator('article').filter({ hasText: '电视' });
  await expect(tile).toContainText('音量 35%');
  const all = page.getByRole('button', { name: /全屋设备/ });
  await all.click();
  const list = page.getByRole('region', { name: '全屋设备清单' });
  await expect(list.getByRole('button', { name: '暂停电视' })).toBeVisible();
  await expect(list.getByRole('button', { name: /关闭.*电视/ })).toHaveCount(0);
  await all.click();
  await expect(home.getByRole('button', { name: '播放音箱' })).toHaveCount(0);
  await tile.getByRole('button', { name: '暂停电视' }).click();
  await expect(tile).toContainText('已暂停');
  await tile.getByRole('button', { name: /进入控制详情/ }).click();
  const controls = page.getByRole('region', { name: '影音控制' });
  await expect(controls).toContainText('夜晚的雨声');
  await controls.getByRole('button', { name: '播放电视' }).click();
  await expect(controls).toContainText('播放中');
  await controls.getByRole('button', { name: '降低音量' }).click();
  const slider = controls.getByRole('slider', { name: '音量' });
  await expect(slider).toHaveValue('34');
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('35');
  await page.screenshot({ path: info.outputPath('playing-phone.png') });
  await expect.poll(() => sent).toEqual([
    screen + '/pause', screen + '/play', screen + '/set_volume/34', screen + '/set_volume/35',
  ]);
  connected(false);
  await expect(controls).toContainText('等待设备同步');
  await expect(controls.getByRole('button')).toHaveCount(0);
  connected(true);
  update(screen, { state: 'paused', playing: false, actions: ['pause', 'play_pause'], volume: 20 });
  await expect(controls).toContainText('当前音量 20%');
  await expect(controls.getByRole('button')).toHaveCount(0);
  await expect(controls.getByRole('slider')).toHaveCount(0);
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await home.getByRole('button', { name: /音箱.*进入控制详情/ }).click();
  await expect(controls).toContainText('未上报当前音量');
  await expect(controls.getByRole('slider')).toHaveCount(0);
  const input = controls.getByRole('spinbutton');
  await input.fill('130');
  await controls.getByRole('button', { name: '设置音量' }).click();
  expect(sent).toHaveLength(4);
  await input.fill('0');
  await controls.getByRole('button', { name: '设置音量' }).click();
  await expect(slider).toHaveValue('0');
  expect(sent.slice(4)).toEqual([speaker + '/set_volume/0']);
  await page.screenshot({ path: info.outputPath('volume-desktop.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
