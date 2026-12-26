import { enableSpatial } from './spatial';
import { expect, test, type Page, type APIRequestContext } from '@playwright/test';

const api = `http://127.0.0.1:${process.env.PLAYWRIGHT_CHARGER_PORT ?? '8127'}/_dev/feyree`;
const url = '/room/garage?token=dev-token';
const canvas = (page: Page) => page.locator('.garage canvas');
const frames = async (page: Page) => Number(await canvas(page).getAttribute('data-frames'));

async function reset(request: APIRequestContext) {
  await request.post(api + '/clear_failures');
  await request.post(api + '/accepting', { data: { on: true } });
  await request.post(api + '/state', { data: {
    status: 'plugged_in', connected: true, power_kw: 0, current_a: 0, current_limit_a: 16,
    schedule: { active: false, start_at: null, source: null }, faults: [], warnings: [],
    device_info: { duration_limit_hours: null },
  } });
  await request.post(api + '/vehicle', { data: {
    enabled: true, reading: { soc: 72, range_km: 362, charging: 'not_charging' }, target_soc: 80,
  } });
}

async function command(request: APIRequestContext, key: string, action: () => Promise<void>, data: object, endpoint = 'state') {
  async function count() {
    const status = await (await request.get(api + '/status')).json();
    return status.requests.filter((entry: string) => entry === key).length;
  }
  const before = await count();
  await action();
  await expect.poll(count).toBe(before + 1);
  expect((await request.post(api + '/' + endpoint, { data })).ok()).toBe(true);
}

async function startCharging(page: Page, request: APIRequestContext) {
  await command(request, 'POST /api/charge/start', () => swipe(page, '开始充电'),
    { status: 'charging', power_kw: 7.1, current_a: 16 });
}

async function swipe(page: Page, label: string) {
  await expect(page.locator('.swipe-label')).toHaveText(label);
  const box = (await page.locator('.swipe-track').boundingBox())!;
  await page.mouse.move(box.x + 24, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 12, box.y + box.height / 2, { steps: 12 });
  await page.mouse.up();
}

test.beforeEach(async ({ request }) => {
  test.setTimeout(120_000);
  await reset(request);
});
test.afterEach(async ({ request }) => reset(request));

test.describe('车库舞台', () => {
  test.beforeEach(async ({ page }) => {
    await enableSpatial(page);
  });

  async function open(page: Page) {
    await page.goto(url);
    await expect.poll(() => frames(page), { timeout: 60000 }).toBeGreaterThan(0);
  }

  test('目标电量从 80% 慢拖到 95%，松手后只发一次', async ({ page, request }) => {
    const actions: unknown[] = [];
    page.on('websocket', ws => ws.on('framesent', ({payload}) => {
      const msg = JSON.parse(payload.toString());
      if (msg.type === 'action') actions.push([msg.alias, msg.action, msg.params]);
    }));
    await open(page);
    await page.getByRole('radio', { name: '卡片视图' }).click();
    await expect(page.locator('.beam')).toBeVisible();
    const target = page.getByRole('button', { name: /^目标电量/ });
    await expect(target).toHaveAccessibleName('目标电量 到 80%');
    await target.click();
    const track = page.locator('.target-row .value-track');
    await expect(track).toBeVisible();
    const box = (await track.boundingBox())!;
    const move = (soc: number) => page.mouse.move(box.x + box.width * (soc - 50) / 50, box.y + box.height / 2);
    await command(request, 'PUT /api/vehicle/target', async () => {
      await move(80);
      await page.mouse.down();
      for (let soc = 81; soc <= 95; soc++) {
        await move(soc);
        await page.waitForTimeout(40);
      }
      await expect(target).toHaveAccessibleName('目标电量 到 95%');
      expect(actions).toEqual([]);
      await page.mouse.up();
      await expect.poll(() => actions).toEqual([['garage.car', 'set_target_soc', { target_soc: 95 }]]);
    }, { target_soc: 95 }, 'vehicle');
    expect((await (await request.get(api + '/status')).json()).vehicle.target_soc).toBe(95);
    await expect(page.getByRole('button', { name: '不限制' })).toBeEnabled();
    await expect(target).toHaveText(/到\s*95\s*%/);
    expect(actions).toHaveLength(1);
  });

  test('切换视图并操作车辆与充电桩', async ({ page, request }) => {
    await open(page);
    await page.getByRole('radio', { name: '卡片视图' }).click();
    await expect(page.locator('.beam')).toBeVisible();
    await page.getByRole('radio', { name: '3D 视图' }).click();
    await expect(canvas(page)).toBeVisible();
    await startCharging(page, request);
    await command(request, 'POST /api/charge/stop', () => swipe(page, '停止充电'),
      { status: 'plugged_in', power_kw: 0, current_a: 0 });
    await expect(page.locator('.swipe-label')).toHaveText(/开始充电|继续充电/);
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true });
    await button(/^电流上限/).click();
    await command(request, 'POST /api/charge/current', () => button('10 A').click(),
      { current_limit_a: 10 });
    await expect(button('10 A')).toHaveAttribute('aria-pressed', 'true');
    await button(/^充电预约与限时/).click();
    await command(request, 'POST /api/charge/duration-limit', () => button('2 小时').click(),
      { device_info: { duration_limit_hours: 2 } });
    await expect(button('2 小时')).toHaveAttribute('aria-pressed', 'true');
    await command(request, 'POST /api/charge/schedule', () => button('30 分钟后').click(),
      { schedule: { active: true, start_at: new Date(Date.now() + 1800000).toISOString(), source: 'user:phone' } });
    await command(request, 'DELETE /api/charge/schedule', () => button('取消预约').click(),
      { schedule: { active: false, start_at: null, source: null } });
    await expect(button('30 分钟后')).toBeVisible();
    await button(/^目标电量/).click();
    await command(request, 'PUT /api/vehicle/target', () => button('不限制').click(),
      { target_soc: null }, 'vehicle');
    await expect(button('不限制')).toHaveAttribute('aria-pressed', 'true');
  });

  test('浅色墙屏跨过 22 点时地面跟随夜间模式', async ({ page }) => {
    await page.clock.install({ time: new Date(2026, 11, 24, 21, 59, 0) });
    await page.addInitScript(() => localStorage.setItem('ha_theme', 'light'));
    await page.goto('/?token=dev-token&kiosk=1&room=garage');
    await expect.poll(() => frames(page), { timeout: 60000 }).toBeGreaterThan(0);
    const ground = () => canvas(page).evaluate((el: HTMLCanvasElement) => {
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.drawImage(el, el.width * .4, el.height * .8, 1, 1, 0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data[1];
    });
    await expect(page.locator('html')).toHaveAttribute('data-circadian', 'day');
    expect(await ground()).toBeGreaterThan(150);
    await page.clock.fastForward(61000);
    await expect(page.locator('html')).toHaveAttribute('data-circadian', 'night');
    await expect.poll(ground, { timeout: 30000 }).toBeLessThan(100);
  });

  test('其他设备与读数只在三维视图收进弹层', async ({ page }) => {
    await page.routeWebSocket('**/ws**', ws => {
      const server = ws.connectToServer();
      server.onMessage(raw => {
        const snapshot = JSON.parse(raw.toString());
        if (snapshot.type === 'snapshot') {
          const devices = Object.values(snapshot.devices) as { type: string; room: string }[];
          const lamps = devices.filter(d => d.type === 'light').slice(0, 3);
          const sensor = devices.find(d => d.type === 'sensor')!;
          for (const device of [...lamps, sensor]) device.room = 'garage';
        }
        ws.send(JSON.stringify(snapshot));
      });
    });
    await open(page);
    await page.getByRole('button', { name: '其他设备', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: '其他设备' });
    await expect(sheet.locator('.tile')).toHaveCount(3);
    await expect(sheet.locator('.readings button')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await page.getByRole('radio', { name: '卡片视图' }).click();
    await expect(page.locator('.garage .tile')).toHaveCount(3);
    await expect(page.locator('.garage .readings button')).toHaveCount(1);
    await expect(page.locator('.garage .other')).toHaveCount(0);
  });

  test('故障与离线禁用启动', async ({ page, request }) => {
    await open(page);
    await request.post(api + '/state', { data: { status: 'fault', faults: ['err_cp'] } });
    await expect(page.locator('.garage')).toHaveAttribute('data-state', 'fault', { timeout: 15000 });
    await expect(page.locator('.swipe-track')).toHaveCount(0);
    await request.post(api + '/accepting', { data: { on: false } });
    await expect(page.locator('.garage')).toHaveAttribute('data-state', 'offline', { timeout: 15000 });
    await expect(page.locator('.swipe-track')).toHaveCount(0);
  });

  test('静止、充电和后台帧数', async ({ page, request }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await open(page);
    await expect(page.locator('.garage')).toHaveAttribute('data-state','plugged',{timeout:15000});
    await expect.poll(async () => {
      const before = await frames(page);
      await page.waitForTimeout(2000);
      return before > 0 && before === await frames(page);
    }, { timeout: 30000 }).toBe(true);
    const initial = await frames(page);
    await page.waitForTimeout(3000);
    expect(await frames(page)).toBe(initial);
    await request.post(api + '/state', { data: { status: 'charging', power_kw: 7.1, current_a: 16 } });
    await expect(page.locator('.garage')).toHaveAttribute('data-state', 'charging', { timeout: 15000 });
    const start = await frames(page);
    await page.waitForTimeout(2000);
    const count = await frames(page) - start;
    expect(count).toBeGreaterThanOrEqual(2);
    expect(count).toBeLessThanOrEqual(62);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const hidden = await frames(page);
    await page.waitForTimeout(2000);
    expect(await frames(page)).toBe(hidden);
  });

  test('第二次丢失画面回退卡片，仍能启动', async ({ page, request }) => {
    await open(page);
    const before = await canvas(page).evaluate((el: HTMLCanvasElement) => new Promise<number>(resolve => {
      const ext = el.getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
      el.addEventListener('webglcontextlost', () => {
        resolve(Number(el.dataset.frames));
        setTimeout(() => ext.restoreContext(), 200);
      }, { once: true });
      ext.loseContext();
    }));
    await expect.poll(() => frames(page), { timeout: 60000 }).toBeGreaterThan(before);
    await canvas(page).evaluate((el: HTMLCanvasElement) => el.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
    await expect(page.locator('.beam')).toBeVisible();
    await startCharging(page, request);
    await expect(page.locator('.swipe-label')).toHaveText('停止充电');
    await page.reload();
    await expect(page.getByRole('radio', { name: '卡片视图' })).toBeChecked();
  });

  test('拖拽车体区域可自由旋转并触发重绘', async ({ page }) => {
    await open(page);
    const zIndex = await canvas(page).evaluate(el => getComputedStyle(el).zIndex);
    expect(zIndex).not.toBe('-1');
    const before = await frames(page);
    await page.mouse.move(640, 420);
    await page.mouse.down();
    await page.mouse.move(460, 420, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => frames(page)).toBeGreaterThan(before);
  });

  test('首页 HTML 只临时回退', async ({ page }) => {
    const errors: Error[] = [];
    page.on('pageerror', e => errors.push(e));
    await page.route(url => url.pathname.endsWith('.bin') && !url.searchParams.has('import'), route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
    await page.goto(url);
    await expect(page.getByRole('radio', { name: '卡片视图' })).toBeChecked();
    await expect(page.locator('.beam')).toBeVisible();
    await page.unrouteAll();
    await open(page);
    expect(errors).toEqual([]);
  });

  test('从首页往返车库复用同一块画布，再次静止后停止绘制', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/?token=dev-token');
    const nav = page.getByRole('navigation', { name: '主导航' });
    const garageTab = nav.getByRole('link', { name: '车库', exact: true });
    const homeTab = nav.getByRole('link', { name: '首页', exact: true });
    await expect(garageTab).toBeVisible();
    await garageTab.click();
    await expect.poll(() => frames(page), { timeout: 60000 }).toBeGreaterThan(0);
    await canvas(page).evaluate(el => { (el as HTMLCanvasElement & { __garageMark?: string }).__garageMark = 'reused'; });
    const firstFrames = await frames(page);

    await homeTab.click();
    await expect(page.locator('.home-page')).toBeVisible();
    await expect(canvas(page)).toHaveCount(0);

    await garageTab.click();
    await expect(canvas(page)).toBeVisible();
    expect(await canvas(page).evaluate(el => (el as HTMLCanvasElement & { __garageMark?: string }).__garageMark)).toBe('reused');
    await expect.poll(() => frames(page), { timeout: 30000 }).toBeGreaterThan(firstFrames);

    await expect.poll(async () => {
      const before = await frames(page);
      await page.waitForTimeout(1600);
      return before === await frames(page);
    }, { timeout: 30000 }).toBe(true);
  });

  test('登场中数字和操控栏立即可操作', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(url);
    const target = page.getByRole('button', { name: /^目标电量/ });
    await expect(page.locator('.garage .soc')).toBeVisible();
    await target.click();
    await expect(target).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.target-row .value-track')).toBeVisible();
    await expect.poll(() => frames(page), { timeout: 60000 }).toBeGreaterThan(0);
  });

  test('车库切到卡片时离场画布透传点击并在淡出后移除，切回 3D 复用同一画布', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await open(page);
    await canvas(page).evaluate(el => { (el as HTMLCanvasElement & { __garageMark?: string }).__garageMark = 'kept'; });
    await page.evaluate(() => {
      const root = document.querySelector('.garage')!;
      const observer = new MutationObserver(() => {
        const leaving = root.querySelector('.garage-canvas.view-leave-active');
        if (!leaving) return;
        (window as Window & { __leavingPE?: string }).__leavingPE = getComputedStyle(leaving).pointerEvents;
        observer.disconnect();
      });
      observer.observe(root, { subtree: true, attributes: true, attributeFilter: ['class'] });
    });

    await page.getByRole('radio', { name: '卡片视图' }).click();
    await expect(page.locator('.beam')).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as Window & { __leavingPE?: string }).__leavingPE)).toBe('none');
    await expect(page.locator('.garage-canvas')).toHaveCount(0);
    await expect(canvas(page)).toHaveCount(0);

    await page.getByRole('radio', { name: '3D 视图' }).click();
    await expect(canvas(page)).toBeVisible();
    expect(await canvas(page).evaluate(el => (el as HTMLCanvasElement & { __garageMark?: string }).__garageMark)).toBe('kept');
    await expect.poll(() => frames(page), { timeout: 30000 }).toBeGreaterThan(0);
  });

  test('车辆详情页切到卡片后离场画布移除，切回 3D 仍正常绘制', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/device/garage.car?token=dev-token');
    await expect.poll(() => frames(page), { timeout: 60000 }).toBeGreaterThan(0);

    await page.getByRole('radio', { name: '卡片视图' }).click();
    await expect(page.locator('.beam')).toBeVisible();
    await expect(page.locator('.garage-canvas')).toHaveCount(0);
    await expect(canvas(page)).toHaveCount(0);

    await page.getByRole('radio', { name: '3D 视图' }).click();
    await expect(canvas(page)).toBeVisible();
    await expect.poll(() => frames(page), { timeout: 60000 }).toBeGreaterThan(0);
  });

  test('切换车库建筑视图可旋转复位并持久化偏好', async ({ page }) => {
    await open(page);
    const group = page.getByRole('radiogroup', { name: '车库模型' });
    test.skip((await group.count()) === 0, '本地未安装 garage.bin');
    for (const option of await group.getByRole('radio').all()) {
      const text = await option.innerText();
      expect(await option.getAttribute('aria-label')).toContain(text.trim());
    }

    await page.getByRole('radio', { name: '车库建筑' }).click();
    await expect(page.getByRole('radio', { name: '车库建筑' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('.garage-room-canvas canvas')).toBeVisible();
    await expect(canvas(page)).toHaveCount(1);
    await expect.poll(() => frames(page), { timeout: 60000 }).toBeGreaterThan(0);

    const before = await frames(page);
    await page.mouse.move(640, 420);
    await page.mouse.down();
    await page.mouse.move(480, 380, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => frames(page)).toBeGreaterThan(before);
    const resetBtn = page.getByRole('button', { name: '复位视角' });
    await expect(resetBtn).toBeVisible();
    await resetBtn.click();
    await expect(resetBtn).toHaveCount(0);

    await page.getByRole('radio', { name: '卡片视图' }).click();
    await expect(page.locator('.beam')).toBeVisible();
    await expect(canvas(page)).toHaveCount(0);

    await page.getByRole('radio', { name: '3D 视图' }).click();
    await expect(page.getByRole('radio', { name: '车库建筑' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('.garage-room-canvas canvas')).toBeVisible();
    await expect.poll(() => frames(page), { timeout: 60000 }).toBeGreaterThan(0);

    await page.getByRole('radio', { name: '车辆模型' }).click();
    await expect(page.getByRole('radio', { name: '车辆模型' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('.garage-room-canvas')).toHaveCount(0);
    await expect(canvas(page)).toHaveCount(1);
    await expect.poll(() => frames(page), { timeout: 60000 }).toBeGreaterThan(0);
  });
});

test('软件显卡不加载三维资源', async ({ page }) => {
  const assets: string[] = [];
  page.on('request', r => {
    const url = new URL(r.url());
    if (/\/spatial[/-]|three.*\.js/.test(url.pathname) ||
        (url.pathname.endsWith('.bin') && !url.searchParams.has('import'))) assets.push(r.url());
  });
  await page.goto(url);
  await expect(page.locator('.beam')).toBeVisible();
  await expect(page.getByRole('radio', { name: '3D 视图' })).toHaveCount(0);
  await expect(canvas(page)).toHaveCount(0);
  expect(assets).toEqual([]);
});
