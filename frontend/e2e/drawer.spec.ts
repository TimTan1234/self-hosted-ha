import { expect, test } from '@playwright/test';

test('light drawer preserves room selection, supports precise control and restores focus', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.goto('/?token=dev-token');
  await page.getByRole('link', { name: '房间', exact: true }).click();
  const living = page.locator('.room-tabs').getByRole('link', { name: '客厅', exact: true });
  await living.click();
  const opener = page.getByRole('button', { name: /吸顶灯.*打开详情/ }).first();
  await opener.click();
  const panel = page.locator('.device-drawer');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.detail-top h1')).toHaveText('吸顶灯');
  await panel.getByRole('button', { name: '阅读 60%' }).click();
  await expect(panel.locator('.detail-value')).toContainText('60%');
  await expect(panel.locator('.detail-top [role=status]')).toHaveText('在线');
  await panel.getByRole('slider', { name: '亮度调节' }).press('ArrowUp');
  await expect(panel.locator('.detail-value')).toContainText('61%');
  await expect(panel.locator('.detail-top [role=status]')).toHaveText('在线');
  if (process.env.HA_UI_PREVIEW) await page.screenshot({path: 'screenshots/light-drawer.png'});
  await panel.locator('.detail-top [aria-label=更多]').click();
  await panel.getByRole('button', { name: '编辑设备名称' }).click();
  await expect(page.locator('#device-rename-input')).toBeVisible();
  await expect(page.locator('.sheet.covered')).toHaveCount(2);
  await expect(page.getByRole('dialog', { name: '编辑设备名称', exact: true }).getByRole('button', { name: '返回', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#device-rename-input')).toHaveCount(0);
  await expect(panel.locator('.sheet-body')).toBeVisible();
  await expect(panel.getByRole('button', { name: '编辑设备名称' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel.locator('.sheet-body')).toBeHidden();
  await expect(panel.locator('.detail-top [aria-label=更多]')).toBeFocused();
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(living).toHaveAttribute('aria-current', 'page');
  await expect(opener).toBeFocused();
  expect(errors).toEqual([]);
});

test('wall panel opens climate controls and restores the room', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'dark'));
  await page.goto('/?token=dev-token&kiosk=1&room=living_room');
  const adjust = page.getByRole('button', { name: /^空调.*打开详情/ });
  await expect(adjust).toBeVisible();
  await page.waitForLoadState('networkidle');
  if (process.env.HA_UI_PREVIEW) await page.screenshot({path: 'screenshots/wall-control.png'});
  await adjust.click();
  await expect(page.locator('.device-drawer .detail-main .side')).toBeVisible();
  await page.goBack();
  await expect(adjust).toBeVisible();
  await expect(page.locator('.device-drawer')).toHaveCount(0);
});

test('room remains visible behind drawer and a fresh detail URL is standalone', async ({ page }) => {
  await page.goto('/room/bedroom?token=dev-token');
  const open = page.getByRole('button', { name: /床头灯.*打开详情/ }).first();
  await open.click();
  await expect(page.locator('.device-drawer')).toBeVisible();
  await expect(page.locator('.room-tabs a[aria-current]')).toHaveText('主卧');
  const link = page.url();
  await page.locator('.sheet-backdrop').click({ position: { x: 40, y: 50 } });
  await expect(page.locator('.device-drawer')).toHaveCount(0);
  await expect(page).toHaveURL(/room\/bedroom$/);
  await page.goto(link);
  await expect(page.locator('.detail-top h1')).toHaveText('床头灯');
  await expect(page.locator('.device-drawer')).toHaveCount(0);
});

test('phone fan speeds scroll to both edges with inset first and last options', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/device/living_room.hvac?token=dev-token');
  const speeds = page.locator('.detail-pills.scroll');
  await expect(speeds).toBeVisible();
  const geometry = await speeds.evaluate(row => {
    const { left, right } = row.getBoundingClientRect();
    const first = row.firstElementChild!.getBoundingClientRect().left;
    row.scrollLeft = row.scrollWidth;
    return { left, right, first, last: Math.round(row.lastElementChild!.getBoundingClientRect().right), moved: row.scrollLeft > 0 };
  });
  expect(geometry).toEqual({ left: 0, right: 390, first: 16, last: 374, moved: true });
});

test('opening a second device during dismissal returns to the room without trapping navigation', async ({ page }) => {
  await page.goto('/room/living_room?token=dev-token');
  const lamp = page.locator('[data-alias="living_room.ceiling_light"] .tile-open-btn');
  const curtain = page.locator('[data-alias="living_room.curtain"] .tile-open-btn');
  const title = page.locator('.device-drawer .detail-top h1');
  await lamp.click();
  await expect(title).toHaveText('吸顶灯');
  await page.keyboard.press('Escape');
  // Avoid Playwright waiting out the closing animation before dispatching the second click.
  await curtain.dispatchEvent('click');
  await expect(title).toHaveText('窗帘');
  await expect(title).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/room\/living_room$/);
  await expect(page.locator('.device-drawer')).toHaveCount(0);
  await lamp.click();
  await expect(title).toHaveText('吸顶灯');
});

test('closing a parent device skips the child history entry and allows reopening', async ({ page }) => {
  const alias = 'living_room.child';
  const child = { alias, name: '阅读灯', room: 'living_room', type: 'light', available: true,
    on: true, actions: ['toggle'], color_modes: [], options: {} };
  const parent = { ...child, alias: 'living_room.parent', name: '组合灯' };
  let attachChild = () => {};
  await page.routeWebSocket('**/ws**', ws => {
    ws.send(JSON.stringify({ type: 'snapshot', ha_connected: true, rooms: [{ id: 'living_room', name: '客厅' }],
      devices: { [alias]: child, [parent.alias]: parent }, scenes: [], schedules: [] }));
    attachChild = () => ws.send(JSON.stringify({ type: 'device_update', alias, state: { ...child, parent: parent.alias } }));
  });
  await page.goto('/room/living_room?token=dev-token');
  const panel = page.locator('.device-drawer');
  const title = panel.locator('.detail-top h1');
  await page.locator('[data-alias="living_room.child"] .tile-open-btn').click();
  await expect(title).toHaveText(child.name);
  attachChild();
  await panel.locator('.detail-top [aria-label=更多]').click();
  await page.getByRole('button', { name: '属于 组合灯' }).click();
  await expect(title).toHaveText(parent.name);
  await panel.locator('.detail-top [aria-label=关闭]').click();
  await expect(page).toHaveURL(/\/room\/living_room$/);
  await expect(panel).toHaveCount(0);
  await page.locator('[data-alias="living_room.parent"] .tile-open-btn').click();
  await expect(title).toHaveText(parent.name);
});

test('#0039 phone sheets retain their background, corners and padding', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/device/living_room.ceiling_light?token=dev-token');
  async function check(title: string) {
    const sheet = page.getByRole('dialog', { name: title, exact: true });
    await expect(sheet).toBeVisible();
    const style = await sheet.evaluate(el => {
      const css = getComputedStyle(el);
      const color = css.backgroundColor;
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return {
        opacity: ctx.getImageData(0, 0, 1, 1).data[3] / 255,
        hasLiquidGlass: css.backgroundImage !== 'none' && css.backdropFilter.includes('blur('),
        radius: Math.min(...[css.borderTopLeftRadius, css.borderTopRightRadius,
          css.borderBottomLeftRadius, css.borderBottomRightRadius].map(parseFloat)),
        padding: Math.min(...[css.paddingLeft, css.paddingRight, css.paddingBottom].map(parseFloat)),
      };
    });
    expect(style.opacity > .6 || style.hasLiquidGlass).toBe(true);
    expect(style.radius).toBeGreaterThanOrEqual(30);
    expect(style.padding).toBeGreaterThanOrEqual(20);
  }
  await page.locator('.detail-top [aria-label=定时]').click();
  await check('定时');
  await page.getByRole('button', { name: '新建定时' }).click();
  await check('新建定时');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '新建定时' })).toBeFocused();
  await page.keyboard.press('Escape');
  await page.locator('.detail-top [aria-label=更多]').click();
  await check('吸顶灯');
  await page.getByRole('button', { name: '编辑设备名称' }).click();
  await check('编辑设备名称');
  await page.keyboard.press('Escape');
  const favorite = page.getByRole('button', { name: '常用设备', exact: true });
  await favorite.click();
  await check('常用设备');
  await page.keyboard.press('Escape');
  await expect(favorite).toBeFocused();
  await page.goto('/?token=dev-token');
  await page.getByRole('button', { name: '离家', exact: true }).press('Shift+Enter');
  await check('离家');
  await page.getByRole('button', { name: '编辑场景' }).click();
  await check('编辑场景');
});
