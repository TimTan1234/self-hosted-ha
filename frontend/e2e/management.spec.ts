import { expect, test } from '@playwright/test';

test('rule search and status filters recover without changing device state', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'dark'));
  await page.route('**/api/automations', route => route.fulfill({ json: Array.from({ length: 9 }, (_, i) => ({
    name: 'rule_' + i, description: '客厅照明' + i, triggers: ['time sunset'], enabled: true,
  })) }));
  await page.goto('/automations?token=dev-token');
  const rules = page.locator('.rule-row');
  await expect(rules.first()).toBeVisible();
  await expect(rules).toHaveCount(9);
  const count = await rules.count();
  await expect(page.locator('.loading-rows')).toHaveCount(0);
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/automation-center.png' });
  const search = page.getByRole('searchbox', { name: '搜索自动规则' });
  await search.fill(await rules.first().locator('.rule-name span').innerText());
  await expect(rules.first()).toBeVisible();
  await page.getByRole('button', { name: '需关注', exact: true }).click();
  await search.fill('no-rule-by-this-name');
  await expect(rules).toHaveCount(0);
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(rules).toHaveCount(count);
  await expect(search).toHaveValue('');
});

test('desktop settings keep display and hub controls in view', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'light'));
  await page.goto('/settings?token=dev-token');
  await expect(page.locator('#settings-night-switch')).toBeInViewport();
  await expect(page.getByText('已配对的设备')).toBeInViewport();
  await expect(page.getByText('诊断',{exact:true})).toBeVisible();
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/settings-center.png' });
  await page.getByText('诊断',{exact:true}).click();
  await page.getByText('更多数据').click();
  await expect(page.locator('.checks details')).toHaveAttribute('open', '');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
});

test('summary picks the nearest future enabled schedule and expires old times', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-16T08:00:00Z') });
  await page.route('**/api/schedules', route => route.fulfill({
    json: [12, 7, 9, 10].map(hour => ({
      id: String(hour), name: '定时任务' + hour, enabled: hour !== 9,
      at: String(hour).padStart(2, '0') + ':00', days: [0, 1, 2, 3, 4, 5, 6],
      then: { scene: 'home' }, until: null, last_run: null, last_result: null, last_error: null,
      next_run: new Date(Date.UTC(2026, 11, 16, hour)).toISOString(),
    })),
  }));
  await page.goto('/automations?token=dev-token');
  const summary = page.locator('.agenda li').first();
  await expect(summary).toContainText('定时任务10');
  await page.clock.fastForward('02:01:00');
  await expect(summary).toContainText('定时任务12');
});

test('desktop issue list separates unavailable rules from failed executions', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'light'));
  const base = {
    enabled: true, last_run: null, last_result: null, last_error: null, run_count: 0,
    last_duration_ms: null, load_error: null, module: 'test',
  };
  await page.route('**/api/automations', route => route.fulfill({
    json: [
      ...Array.from({ length: 6 }, (_, i) => ({ ...base, name: 'disabled_' + i, enabled: false, triggers: [] })),
      { ...base, name: 'evening_light', description: '傍晚开启客厅落地灯', triggers: ['日落前 15 分钟'] },
      { ...base, name: 'reading', description: '阅读时自动调亮书桌灯', triggers: ['书房照度低于 100 lx'],
        load_error: '找不到书房照度传感器。请检查设备名称和房间配置，恢复连接后再加载规则。' },
      { ...base, name: 'hall_light', description: '夜间无人时关闭走廊灯', triggers: ['连续 5 分钟未检测到活动'],
        last_result: 'error', last_run: new Date().toISOString(), last_error: '走廊灯未响应，设备可能已离线。', run_count: 3 },
    ],
  }));
  await page.goto('/automations?token=dev-token');
  await expect(page.locator('.rule-row')).toHaveCount(9);
  await page.getByRole('button', { name: '需关注', exact: true }).click();
  const issues = page.locator('.rule-row');
  await expect(issues).toHaveCount(2);
  await issues.first().locator('.rule-name').click();
  await expect(page.getByRole('button', { name: '立即运行' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(issues.first().getByRole('switch')).toBeDisabled();
  await issues.last().locator('.rule-name').click();
  await expect(page.getByRole('dialog', { name: '夜间无人时关闭走廊灯' })).toContainText('走廊灯未响应');
  await page.keyboard.press('Escape');
  await expect(page.locator('.loading-rows')).toHaveCount(0);
  await page.getByRole('button', { name: '全部', exact: true }).click();
  await expect(issues.locator('[role=switch][aria-checked=true]:enabled')).toHaveCount(2);
  await expect(issues).toHaveCount(9);
  await page.getByRole('button', { name: '需关注', exact: true }).click();
  if (process.env.HA_UI_PREVIEW) await page.screenshot({ path: 'screenshots/rule-issues.png' });
  await page.getByRole('button', { name: '已启用', exact: true }).click();
  await expect(issues).toHaveCount(2);
  await expect(issues.getByText('无法使用')).toHaveCount(0);
});
