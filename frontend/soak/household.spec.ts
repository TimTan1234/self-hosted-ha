import { expect, test } from '@playwright/test';

test('three independent clients converge on one lamp after concurrent commands and offline cycles', async ({ browser, request }, info) => {
  test.setTimeout(90000);
  const alias = 'living_room.ceiling_light';
  const lamp = async () => {
    const result = await request.get('/api/devices', { headers: { Authorization: 'Bearer dev-token' } });
    expect(result.ok()).toBe(true);
    return (await result.json())[alias];
  };
  const initial = await lamp();
  const clients = await Promise.all(Array.from({ length: 3 }, () => browser.newPage({ baseURL: info.project.use.baseURL })));
  const [a, b, observer] = clients;
  const actions = [0, 0, 0];
  const errors: string[] = [];
  try {
    await Promise.all(clients.map(async (page, index) => {
      page.on('pageerror', error => errors.push(error.message));
      page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
        if (JSON.parse(payload.toString()).type === 'action') actions[index]++;
      }));
      await page.goto('/device/' + alias + '?token=dev-token');
      await expect(page.locator('.detail-top [role=status]')).toHaveText('在线');
    }));
    const check = async () => {
      await expect.poll(async () => {
        const current = await lamp();
        const display = current.on ? current.brightness + '%' : '关';
        const values = await Promise.all(clients.map(page => page.locator('.detail-value').innerText()));
        return values.every(value => value === display);
      }).toBe(true);
      for (const page of clients) await expect(page.locator('.detail-top [role=status]')).toHaveText('在线');
    };
    for (let i = 0; i < 5; i++) {
      await observer.context().setOffline(true);
      await expect(observer.locator('.detail-pills .power')).toBeDisabled();
      await Promise.all([
        a.getByRole('button', { name: '阅读 60%' }).click(),
        b.getByRole('button', { name: '全亮 100%' }).click(),
      ]);
      await expect(a.locator('.detail-top [role=status]')).toHaveText('在线');
      await expect(b.locator('.detail-top [role=status]')).toHaveText('在线');
      await observer.context().setOffline(false);
      await check();
      await a.locator('.detail-pills .power').click();
      await expect(observer.locator('.detail-value')).toHaveText('关');
      await check();
    }
    expect(actions).toEqual([10, 5, 0]);
    expect(errors).toEqual([]);
    console.log('CONVERGENCE', JSON.stringify({ actions, cycles: 5, errors }));
  } finally {
    await Promise.all(clients.map(page => page.close()));
    const action = initial.on ? 'turn_on' : 'turn_off';
    const restored = await request.post('/api/devices/' + alias + '/actions/' + action, {
      headers: { Authorization: 'Bearer dev-token' },
      data: initial.on && initial.brightness != null ? { brightness: initial.brightness } : {},
    });
    expect(restored.ok()).toBe(true);
  }
});
