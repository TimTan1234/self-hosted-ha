import { expect, test } from '@playwright/test';

const headers = { Authorization: 'Bearer dev-token' };
const alias = 'kitchen.lights';
const path = '/device/' + alias + '?token=dev-token';
const fakeState = 'http://127.0.0.1:8125/_dev/set_state?entity_id=light.kitchen_lights&state=';

test('two phones share one countdown and confirm extensions and cancellation', async ({ page, browser, request }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const other = await browser.newPage({ viewport: { width: 390, height: 844 } });
  expect((await request.post(fakeState + 'on')).ok()).toBeTruthy();
  const here = page.getByRole('region', { name: '倒计时关闭' });
  const there = other.getByRole('region', { name: '倒计时关闭' });
  try {
    await Promise.all([page.goto(path), other.goto(path)]);
    await Promise.all([page, other].map(p => p.locator('.detail-top [aria-label=定时]').click()));
    await here.getByRole('button', { name: '30 分钟后关闭' }).click();
    await expect(there.getByRole('status')).toContainText('dev 设置');
    const original = await there.locator('time').getAttribute('datetime');
    await there.getByRole('button', { name: '延长 15 分钟' }).click();
    await expect(other.getByRole('alertdialog')).toContainText('由 dev 设置。');
    await other.getByRole('button', { name: '确认更改' }).click();
    await expect(here.locator('time')).not.toHaveAttribute('datetime', original!);
    const extended = await here.locator('time').getAttribute('datetime');
    expect(Date.parse(extended!) - Date.parse(original!)).toBe(15 * 60_000);
    await here.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('countdown.png') });
    await other.goto('/automations');
    await expect(other.getByRole('region', { name: '未来 24 小时' })).toContainText('倒计时 · dev');
    await here.getByRole('button', { name: '取消倒计时', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click();
    await expect(here.locator('time')).toHaveAttribute('datetime', extended!);
    await here.getByRole('button', { name: '取消倒计时', exact: true }).click();
    await page.getByRole('button', { name: '确认取消倒计时' }).click();
    await expect(here.getByRole('button', { name: '15 分钟后关闭' })).toBeVisible();
    await expect(other.getByRole('region', { name: '未来 24 小时' }).filter({ hasText: '倒计时 · dev' })).toHaveCount(0);
    await expect(other.locator('.automations-page')).not.toContainText('倒计时 · dev');
    expect(await (await request.get('/api/countdowns', { headers })).json()).toEqual([]);
  } finally {
    await other.close();
    await request.post(fakeState + 'off');
  }
});

test('skip a complete interval, then undo before its first action', async ({ page, request }) => {
  const name = '明天早灯';
  const target = { device: alias, action: 'turn_on', params: {} };
  const clock = (minutes: number) => new Date(Date.now() + (480 + minutes) * 60_000).toISOString().slice(11, 16);
  const created = await request.post('/api/schedules', { headers, data: {
    name, at: clock(60), enabled: true, days: [1, 2, 3, 4, 5, 6, 7], then: target,
    until: { at: clock(90), then: { ...target, action: 'turn_off' } },
  } });
  expect(created.status()).toBe(201);
  const item = await created.json();
  try {
    await page.goto('/automations?token=dev-token');
    const agenda = page.getByRole('region', { name: '未来 24 小时' });
    await expect(agenda).toContainText('开始 · ' + name);
    await expect(agenda).toContainText('结束 · ' + name);
    await page.getByRole('button', { name: '编辑定时 ' + name }).click();
    await expect(page.getByRole('dialog', { name: '编辑定时' })).toBeVisible();
    await page.getByRole('button', { name: '跳过下一次 ' + name }).click();
    await expect(page.getByRole('alertdialog')).toContainText('这一次的开始和结束都不执行，之后照常。');
    await page.getByRole('button', { name: '确认跳过' }).click();
    await expect(agenda.filter({ hasText: name })).toHaveCount(0);
    await expect(page.locator('.automations-page')).not.toContainText('开始 · ' + name);
    await expect(page.locator('.automations-page')).not.toContainText('结束 · ' + name);
    await page.goto(path);
    await page.locator('.detail-top [aria-label=定时]').click();
    await expect(agenda).toHaveCount(0);
    await page.getByRole('button', { name: '编辑定时 ' + name }).click();
    await page.getByRole('button', { name: '撤销跳过 ' + name }).click();
    await expect(page.getByText('撤销跳过“' + name + '”？', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '确认撤销' }).click();
    await expect(page.locator('#schedule-name-input')).toBeHidden();
    await page.goto('/automations');
    await expect(agenda).toContainText('开始 · ' + name);
    await expect(agenda).toContainText('结束 · ' + name);
    await page.getByRole('button', { name: '编辑定时 ' + name }).click();
    await expect(page.getByRole('button', { name: '跳过下一次 ' + name })).toBeVisible();
  } finally {
    await request.delete('/api/schedules/' + item.id, { headers });
  }
});

test('manual schedule approval cannot apply a scene edited on another phone', async ({ page, browser, request }) => {
  const other = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const name = '临时手动核对';
  const scene = await (await request.post('/api/scenes', { headers, data: {
    name, actions: [{ device: alias, action: 'turn_off', params: {} }],
  } })).json();
  const item = await (await request.post('/api/schedules', { headers, data: {
    name, then: { scene: scene.id }, enabled: false, days: [1], at: '21:15',
  } })).json();
  const path = '/api/schedules/' + item.id;
  try {
    await Promise.all([
      page.goto('/automations?token=dev-token'),
      other.goto('/scenes?token=dev-token'),
    ]);
    await page.getByRole('button', { name: '编辑定时 ' + name }).click();
    const open = page.getByRole('button', { name: '立即执行定时 ' + name });
    await open.click();
    await expect(page.getByRole('alertdialog')).toContainText('厨房');
    await other.getByRole('button', { name: name + '，打开详情' }).click();
    await other.getByRole('button', { name: '编辑场景' }).click();
    await other.locator('#scene-name-input').fill('家人已改');
    await other.getByRole('button', { name: '保存', exact: true }).click();
    await expect(other.locator('#scene-name-input')).toBeHidden();
    // The open confirmation keeps the name and scope that the first person saw.
    await expect(page.getByRole('alertdialog')).not.toContainText('家人已改');
    const run = page.waitForResponse(res => res.url().endsWith(path + '/run'));
    await page.getByRole('button', { name: '确认执行' }).click();
    expect((await run).status()).toBe(412);
    await expect(page.locator('.toast-card').first()).toContainText('家人已修改');
    const list = await (await request.get('/api/schedules', { headers })).json();
    expect(list.find((s: { id: string }) => s.id === item.id).last_run).toBeNull();
    await open.click();
    await expect(page.getByRole('alertdialog')).toContainText('家人已改');
    await page.getByRole('button', { name: '确认执行' }).click();
    await expect(page.locator('.schedule-item').filter({ hasText: name })).toContainText('成功');
  } finally {
    await other.close();
    await request.delete(path, { headers });
    await request.delete('/api/scenes/' + scene.id, { headers });
  }
});
