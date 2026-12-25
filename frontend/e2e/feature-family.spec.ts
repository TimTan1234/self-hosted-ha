import { expect, test } from '@playwright/test';

test('admin binds or clears a person and revokes just one of two identically named phones', async ({ page, browser, request }, info) => {
  test.setTimeout(60_000);
  const headers = { Authorization: 'Bearer dev-token' };
  const phones = await Promise.all([0, 1].map(() => browser.newPage({ viewport: { width: 390, height: 844 } })));
  const wall = await browser.newPage();
  const clients = [...phones, wall];
  const privateRequests: string[] = [];
  const issued: { id: number; token: string; name: string; person: string | null }[] = [];
  const pairing = page.locator('.sheet');
  for (const client of clients) {
    client.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (/^\/api\/(tokens|metrics|discovery|power-conflicts|backup-status)/.test(path)) privateRequests.push(path);
    });
  }
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/settings?token=dev-token');
    await page.getByText('已配对的设备').click();
    for (const [name, person] of [['同名手机', '小明'], ['同名手机', '小红'], ['客厅墙板', '']] as const) {
      await pairing.getByRole('button',{name:'新建配对'}).click();
      await pairing.getByLabel('新设备名称').fill(name);
      await pairing.getByLabel('使用者（选填）').fill(person);
      const response = page.waitForResponse(r => r.url().endsWith('/api/tokens') && r.request().method() === 'POST');
      await pairing.getByRole('button', { name: '生成' }).click();
      const token = await (await response).json();
      expect(token.person).toEqual(person || null);
      issued.push(token);
      await expect(page.getByTestId('one-time-token')).toHaveText(token.token);
      await page.getByRole('button', { name: '完成' }).click();
      await expect(page.getByTestId('one-time-token')).toHaveCount(0);
    }
    await Promise.all(clients.map(async (client, i) => {
      const token = issued[i]!;
      await client.goto('/settings?token=' + token.token);
      await expect(client.locator('.settings-page')).toContainText(token.name + ' · ' + (token.person ?? '家庭共用'));
      await expect(client.getByText('已配对的设备')).toHaveCount(0);
    }));
    await wall.goto('/?kiosk=1&room=living_room');
    await expect(wall).toHaveURL(/\/room\/living_room/);
    const first = issued[0]!;
    const row = pairing.locator('.token-item').filter({ hasText: '#' + first.id });
    await row.click();
    await pairing.getByLabel('使用者', { exact: true }).fill('阿明');
    await pairing.getByRole('button', { name: '保存' }).click();
    await expect(row).toContainText('阿明');
    await row.click();
    await pairing.getByLabel('使用者',{exact:true}).clear();
    await pairing.getByRole('button', { name: '保存' }).click();
    await expect(row).toContainText('家庭共用');
    await phones[0]!.reload();
    await expect(phones[0]!.locator('.settings-page')).toContainText('同名手机 · 家庭共用');
    await phones[1]!.goto('/discovery');
    await expect(phones[1]!.getByText('只有管理员可以添加设备')).toBeVisible();
    await phones[1]!.locator('.page-empty button').click();
    await expect(phones[1]!).toHaveURL(/\/settings/);
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('pairing.png') });
    await row.click();
    await pairing.getByText('停用这台设备').click();
    await expect(page.getByRole('alertdialog')).toContainText('#' + first.id);
    await page.getByRole('button', { name: '确认停用' }).click();
    await expect(phones[0]!).toHaveURL(/\/login/);
    await pairing.getByText('已停用').click();
    await expect(row).toBeVisible();
    for (const [i, token] of issued.entries()) {
      const r = await request.get('/api/me', { headers: { Authorization: 'Bearer ' + token.token } });
      expect(r.status()).toBe(i === 0 ? 401 : 200);
      if (i) expect((await r.json()).admin).toBe(false);
    }
    await expect(phones[1]!.locator('.settings-page')).toContainText('同名手机 · 小红');
    await expect(wall).toHaveURL(/\/room\/living_room/);
    expect(privateRequests).toEqual([]);
  } finally {
    for (const client of clients) await client.close();
    for (const token of issued) await request.delete('/api/tokens/' + token.id, { headers });
  }
});
