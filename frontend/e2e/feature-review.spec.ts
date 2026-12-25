import { expect, test } from '@playwright/test';

test('one acknowledgement per scene and separate countdown review, no device alarm storm while disconnected, and no automatic replay', async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.clock.install();
  const alias = 'study.light';
  const lamp = { alias, name: '台灯', room: 'study', type: 'light', color_modes: [], on: true, actions: ['turn_off'],
    available: false, options: {} };
  const scene = { id: 'night', name: '睡前', actions: [{ device: alias, action: 'turn_off', params: {} }],
    last_run: { id: 15, ok: false, at: '2026-12-07T12:00:00Z', failures: [
      { alias, action: 'turn_off', error: 'timeout' }, { alias, action: 'turn_off', error: 'ha_unavailable' },
    ] } };
  const timer = { id: 'old', device: alias, source: '手机', due: '2026-12-08T01:00:00+08:00',
    status: 'review', reason: '关闭结果未确认，请查看设备。' };
  const operations: string[] = [];
  let send = (_data: unknown) => {};
  await page.routeWebSocket('**/ws**', ws => {
    send = data => ws.send(JSON.stringify(data));
    ws.onMessage(data => { if (JSON.parse(data.toString()).type === 'action') operations.push('command'); });
    send({ type: 'snapshot', ha_connected: false, rooms: [{ id: 'study', name: '书房' }],
      devices: { [alias]: lamp }, scenes: [scene], schedules: [], countdowns: [timer] });
  });
  await page.route('**/api/scenes/**', route => {
    const req = route.request();
    operations.push(new URL(req.url()).pathname);
    expect(req.postDataJSON()).toEqual({ run_id: 15, alias });
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/countdowns/**', route => {
    const req = route.request();
    operations.push(req.method());
    expect(req.headers()['if-match']).toBe('"old"');
    return route.fulfill({ status: 204 });
  });
  await page.goto('/?token=dev-token');
  const review = page.locator('.household-review');
  await expect(page.locator('.recovery')).toHaveCount(1);
  await page.clock.fastForward(6000);
  await expect(review).toHaveCount(0);
  send({ type: 'connection', ha_connected: true });
  await expect(review).toBeVisible();
  await page.clock.fastForward(6000);
  await expect(review.locator('summary')).toContainText('1 项待处理');
  await expect(review.locator('summary')).toContainText('1 台离线');
  await expect(review.locator('summary')).toContainText('睡前未完成');
  await review.locator('summary').click();
  await expect(review.locator('li')).toHaveCount(2);
  await expect(review.getByRole('link', { name: /台灯.*离线/ })).toHaveAttribute('href', '/device/' + alias);
  await expect(review.getByRole('button', { name: /睡前.*已核对/ })).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('review.png') });
  await review.getByRole('button', { name: /睡前.*已核对/ }).click();
  await expect(review).not.toContainText('睡前未完成');
  await review.getByRole('button', { name: /倒计时.*已核对/ }).click();
  await expect(review.getByRole('button', { name: /倒计时.*已核对/ })).toHaveCount(0);
  await expect(review).not.toContainText('没有完成');
  await expect(review).toContainText('离线');
  send({ type: 'device_update', alias, state: { ...lamp, available: true } });
  await expect(review).toBeHidden();
  expect(operations).toEqual(['/api/scenes/night/acknowledge', 'DELETE']);
});

for (const admin of [false, true]) {
  test('checking the hub is read-only and respects role, admin=' + admin, async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const operations: string[] = [];
    let requests = 0;
    await page.route('**/api/me', r => r.fulfill({ json: { name: '终端', person: null, admin } }));
    await page.route('**/api/diagnostics', r => {
      requests++;
      return r.fulfill({ json: { synced: true, has_power_conflict: true, power_conflicts: ['电脑插座保护冲突'],
        backup: { status: 'failed', checked_at: '2026-12-21T01:00:00Z', last_success_at: '2026-12-20T01:00:00Z' } } });
    });
    page.on('request', req => { if (req.method() !== 'GET') operations.push(req.method()); });
    await page.goto('/settings?token=dev-token');
    await page.getByText('诊断',{exact:true}).click();
    const checks = page.locator('.checks');
    await expect(checks).toContainText('断电保护');
    await page.getByRole('button', { name: '重新检查' }).click();
    await expect.poll(() => requests).toBe(2);
    await expect(checks).toHaveAttribute('aria-busy', 'false');
    await expect(checks).toContainText('可访问');
    if (admin) {
      await expect(checks).toContainText('失败');
      await expect(checks).toContainText('2026/12/20');
      await expect(page.getByText('电脑插座保护冲突')).toBeVisible();
      await checks.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('diagnostics.png') });
    } else {
      await expect(checks).toContainText('请联系管理员');
      await expect(page.locator('body')).not.toContainText('电脑插座保护冲突');
      await expect(page.locator('body')).not.toContainText('最近备份');
      await expect(page.getByText('已配对的设备')).toHaveCount(0);
    }
    expect(operations).toEqual([]);
  });
}
