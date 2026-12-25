import { test, expect } from '@playwright/test';
import { homeSample } from './homeSample';

test('shared favorites save in a single request and reject a second phone’s stale draft', async ({ page, browser, request }) => {
  const second = await browser.newPage({ viewport: { width: 375, height: 810 } });
  const headers = { Authorization: 'Bearer dev-token' };
  type Pin = { alias: string; name: string; favorite: boolean; favorite_order: number | null; parent?: string };
  async function pins(): Promise<Pin[]> {
    const data: Record<string, Pin> = await (await request.get('/api/devices', { headers })).json();
    return Object.values(data).filter(d => d.favorite && !(d.parent && data[d.parent]))
      .sort((a, b) => (a.favorite_order ?? Infinity) - (b.favorite_order ?? Infinity));
  }
  const initial = await pins();
  expect(initial.length).toBeGreaterThanOrEqual(2);
  const writes: string[] = [];
  try {
    for (const client of [page, second]) {
      client.on('request', req => {
        if (req.method() === 'PUT' && req.url().includes('favorite')) writes.push(new URL(req.url()).pathname);
      });
      await client.goto('/?token=dev-token');
      await client.locator('.mobile-more summary').click();
      await client.getByRole('button', { name: '常用设备', exact: true }).click();
      await expect(client.getByRole('radio', { name: '家庭共享' })).toBeChecked();
    }
    await second.getByRole('button', { name: '上移 ' + initial[1].name }).click();
    await page.getByRole('button', { name: '移出常用 ' + initial[0].name }).click();
    await page.getByRole('button', { name: '保存' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(second.locator('.tile-name')).toHaveCount(initial.length - 1);
    await second.getByRole('button', { name: '保存' }).click();
    await expect(second.getByRole('alert')).toContainText('家庭常用设备已变化');
    expect((await pins()).map(d => d.alias)).toEqual(initial.slice(1).map(d => d.alias));
    expect(writes).toEqual(['/api/devices/favorites']);
  } finally {
    await second.close();
    const previous = (await pins()).map(d => d.alias);
    const aliases = initial.map(d => d.alias);
    const reset = await request.put('/api/devices/favorites', { headers, data: { aliases, previous } });
    expect(reset.ok()).toBe(true);
  }
});

test('personal favorites stay on one phone and can follow the latest shared order again', async ({ page, browser }, info) => {
  const second = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const snapshot = homeSample();
  const a = 'living_room.fan';
  const b = 'gaming_room.monitor_light';
  const extra = 'gaming_room.bulb_1';
  for (const item of Object.values<any>(snapshot.devices)) {
    item.favorite = [a, b].includes(item.alias);
    item.favorite_order = item.alias === a ? 0 : 1;
  }
  const changes: string[] = [];
  const refresh = new Set<() => void>();
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    for (const phone of [page, second]) {
      phone.on('request', req => { if (req.url().includes('/favorite')) changes.push(req.url()); });
      await phone.routeWebSocket('**/ws**', ws => {
        const send = () => ws.send(JSON.stringify(snapshot));
        refresh.add(send);
        ws.onClose(() => { refresh.delete(send); });
        ws.send(JSON.stringify(snapshot));
      });
      await phone.goto('/?token=dev-token');
    }
    const home = page.getByRole('region', { name: /常用设备/ });
    const other = second.getByRole('region', { name: '常用设备' });
    const tiles = home.locator('.tile-name');
    await expect(tiles).toHaveText([/风扇/, /屏幕灯/]);
    const edit = home.locator('.tile-open-btn').first();
    const dialog = page.getByRole('dialog', { name: '常用设备' });
    const local = dialog.getByRole('radio', { name: '仅本机' });
    const shared = dialog.getByRole('radio', { name: '家庭共享' });
    await edit.click({ delay: 600 });
    await shared.focus();
    await page.keyboard.press('ArrowRight');
    await expect(local).toBeChecked();
    await expect(local).toHaveCSS('height', '44px');
    await dialog.getByRole('button', { name: '上移 屏幕灯' }).click();
    const search = dialog.getByRole('searchbox');
    await search.fill('living room');
    await expect(dialog.getByRole('button', { name: '添加 顶灯 1', exact: true })).toHaveCount(0);
    await search.fill('顶灯');
    await dialog.getByRole('button', { name: '添加 顶灯 1', exact: true }).click();
    await search.clear();
    await page.screenshot({ path: info.outputPath('local-order.png') });
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(page.getByRole('region', { name: '本机常用设备' })).toBeVisible();
    await expect(tiles).toHaveText([/屏幕灯/, /风扇/, /顶灯 1/]);
    await page.reload();
    await expect(tiles).toHaveText([/屏幕灯/, /风扇/, /顶灯 1/]);
    await expect(other.locator('.tile-name')).toHaveText([/风扇/, /屏幕灯/]);
    await edit.click({ delay: 600 });
    await shared.click();
    snapshot.devices[a].favorite = false;
    snapshot.devices[extra].favorite = true;
    for (const send of refresh.values()) send();
    await expect(dialog.getByRole('region', { name: '常用设备排序' })).toContainText('顶灯 1');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(edit).toBeFocused();
    await expect(tiles).toHaveCount(3);
    await edit.click({ delay: 600 });
    await shared.click();
    await dialog.getByRole('button', { name: '恢复家庭共享' }).click();
    await expect(tiles).toHaveText(await other.locator('.tile-name').allTextContents());
    await expect(tiles).toHaveCount(2);
    expect(changes).toEqual([]);
  } finally {
    await second.close();
  }
});
