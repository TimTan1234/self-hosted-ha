import { test, expect } from '@playwright/test';
import { homeSample } from './homeSample';

for (const scene of [true, false]) {
  const kind = scene ? '场景' : '定时';
  test('two editors retain the older draft until explicit reload · ' + kind, async ({ page, browser, request }) => {
    const other = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const name = '共享' + kind;
    const action = { device: 'kitchen.lights', action: 'turn_off', params: {} };
    const url = '/api/' + (scene ? 'scenes' : 'schedules');
    const path = (scene ? '/scenes' : '/automations') + '?token=dev-token';
    const selector = '#' + (scene ? 'scene' : 'schedule') + '-name-input';
    const headers = { Authorization: 'Bearer dev-token' };
    const data = scene ? { name, actions: [action] }
      : { name, at: '10:00', enabled: false, days: [1], then: action };
    const created = await request.post(url, { headers, data });
    expect(created.status()).toBe(201);
    const item = await created.json();
    try {
      for (const client of [page, other]) {
        await client.goto(path);
        if (scene) await client.getByRole('button', { name: name + '，打开详情' }).click();
        await client.getByRole('button', { name: scene ? '编辑场景' : '编辑定时 ' + name }).click();
        await client.locator(selector).fill(client === page ? '新名称' : '本机草稿');
      }
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await expect(page.locator(selector)).toBeHidden();
      await expect(other.locator(selector)).toHaveValue('本机草稿');
      await other.getByRole('button', { name: '保存', exact: true }).click();
      await expect(other.getByRole('alert')).toContainText('草稿已保留');
      await expect(other.locator(selector)).toHaveValue('本机草稿');
      await other.getByRole('button', { name: '放弃草稿并重新载入' }).click();
      await expect(other.locator(selector)).toHaveValue('新名称');
      await other.locator(selector).fill('双方已核对');
      await other.getByRole('button', { name: '保存', exact: true }).click();
      if (scene) await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: scene ? '双方已核对，打开详情' : '编辑定时 双方已核对' })).toBeVisible();
    } finally {
      await other.close();
      await request.delete(url + '/' + item.id, { headers });
    }
  });
}

test('scope shows three outcomes, partial failure opens just that device without repeating a scene', async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const snapshot = homeSample();
  const alias = 'gaming_room.light_strip';
  snapshot.devices[alias].available = false;
  const sleep = snapshot.scenes.find((s: { id: string }) => s.id === 'sleep');
  sleep.version = 'sleep-version';
  let runs = 0;
  await page.routeWebSocket('**/ws**', socket => socket.send(JSON.stringify(snapshot)));
  await page.route('**/api/scenes/sleep/run', route => {
    const req = route.request();
    expect(req.headers()['if-match']).toBe('"sleep-version"');
    const targets = req.postDataJSON().rooms;
    expect(Object.keys(targets)).toHaveLength(10);
    expect(new Set(Object.values(targets)).size).toBe(3);
    runs++;
    const results = sleep.actions.map(({ device }: { device: string }) => ({
      ok: device !== alias, alias: device, action: 'turn_off', error: device === alias ? 'ha_unavailable' : null,
    }));
    return route.fulfill({ status: 502, json: { ok: false, scene: 'sleep', results } });
  });
  await page.goto('/scenes?token=dev-token');
  await page.getByRole('button', { name: '执行 睡觉' }).click();
  const panel = page.getByRole('alertdialog', { name: /^执行“/ });
  await expect(panel.locator('h3')).toHaveCount(3);
  for (const state of ['将改变', '已符合', '无法确认']) await expect(panel).toContainText(state);
  await page.screenshot({ path: info.outputPath('scope.png') });
  await panel.getByRole('button', { name: '执行' }).click();
  await page.getByRole('button', { name: '睡觉，打开详情' }).click();
  await page.getByRole('link', { name: /桌沿灯带/ }).click();
  await expect(page.locator('.detail-top')).toContainText('桌沿灯带');
  expect(runs).toBe(1);
});
