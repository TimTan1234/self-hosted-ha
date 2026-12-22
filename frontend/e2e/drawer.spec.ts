import { expect, test } from '@playwright/test';

test('light drawer preserves home filter, supports precise control and restores focus', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.goto('/?token=dev-token');
  const living = page.locator('.room-filter-track').getByRole('button', { name: '客厅', exact: true });
  await living.click();
  const opener = page.locator('.tile-open-btn', { hasText: '吸顶灯' }).first();
  await opener.click();
  const panel = page.locator('.device-drawer');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.detail-titles h1')).toHaveText('吸顶灯');
  await panel.getByRole('button', { name: '阅读 60%' }).click();
  await expect(panel.locator('.hero-readout')).toContainText('60%');
  await expect(panel.locator('.status-pill')).toHaveText('在线');
  await panel.getByRole('button', { name: '提高亮度调节' }).click();
  await expect(panel.locator('.hero-readout')).toContainText('61%');
  await expect(panel.locator('.status-pill')).toHaveText('在线');
  if (process.env.HA_UI_PREVIEW) await page.screenshot({path: 'screenshots/light-drawer.png'});
  await panel.getByRole('button', { name: '编辑设备名称' }).click();
  await expect(page.locator('#device-rename-input')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#device-rename-input')).toHaveCount(0);
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(living).toHaveAttribute('aria-pressed', 'true');
  await expect(opener).toBeFocused();
  expect(errors).toEqual([]);
});

test('wall panel opens climate controls and restores the room', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ha_theme', 'dark'));
  await page.goto('/?token=dev-token&kiosk=1&room=living_room');
  const adjust = page.getByRole('button', { name: '调节空调', exact: true });
  await expect(adjust).toBeVisible();
  await page.waitForLoadState('networkidle');
  if (process.env.HA_UI_PREVIEW) await page.screenshot({path: 'screenshots/wall-control.png'});
  await adjust.click();
  await expect(page.locator('.device-drawer .climate-split')).toBeVisible();
  await page.goBack();
  await expect(adjust).toBeVisible();
  await expect(page.locator('.device-drawer')).toHaveCount(0);
});

test('room remains visible behind drawer and a fresh detail URL is standalone', async ({ page }) => {
  await page.goto('/room/bedroom?token=dev-token');
  const open = page.locator('.tile-open-btn', { hasText: '床头灯' }).first();
  await open.click();
  await expect(page.locator('.device-drawer')).toBeVisible();
  await expect(page.locator('.room-header h1')).toHaveText('主卧');
  const link = page.url();
  await page.locator('.device-veil').click({ position: { x: 40, y: 50 } });
  await expect(page.locator('.device-drawer')).toHaveCount(0);
  await expect(page).toHaveURL(/room\/bedroom$/);
  await page.goto(link);
  await expect(page.locator('.detail-titles h1')).toHaveText('床头灯');
  await expect(page.locator('.device-drawer')).toHaveCount(0);
});
