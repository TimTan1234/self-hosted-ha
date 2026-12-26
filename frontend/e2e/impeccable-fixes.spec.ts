import { expect, test, type Locator, type Page } from '@playwright/test';
import { homeSample } from './homeSample';

async function setup(page: Page, theme = 'light') {
  await page.addInitScript(t => localStorage.setItem('ha_theme', t), theme);
  await page.routeWebSocket('**/ws**', ws => {
    ws.send(JSON.stringify(homeSample()));
    ws.onMessage(d => { if (JSON.parse(d.toString()).type === 'ping') ws.send('{"type":"pong"}'); });
  });
}

async function switchGeometry(sw: Locator) {
  return sw.evaluate(el => {
    const s = el.getBoundingClientRect();
    const thumb = el.querySelector('[data-slot=switch-thumb]');
    if (!thumb) throw new Error('switch thumb missing');
    const t = thumb.getBoundingClientRect();
    return {
      checked: el.hasAttribute('data-checked'),
      height: s.height,
      insideLeft: t.left - s.left,
      insideRight: s.right - t.right,
    };
  });
}

// Soft checks so both states report, even when one state fails.
function expectThumbInside(g: Awaited<ReturnType<typeof switchGeometry>>) {
  const state = g.checked ? 'on' : 'off';
  expect.soft(g.height, `${state} switch height`).toBeGreaterThanOrEqual(44);
  expect.soft(g.insideLeft, `${state} thumb left edge inside switch`).toBeGreaterThanOrEqual(-0.5);
  expect.soft(g.insideRight, `${state} thumb right edge inside switch`).toBeGreaterThanOrEqual(-0.5);
}

function rule(name: string, enabled: boolean) {
  return {
    name, enabled, description: name, module: 'test', triggers: [],
    target_aliases: [], target_scenes: [], references: [], next_run: null,
    last_run: null, last_result: null, last_error: null, last_duration_ms: null,
    run_count: 0, error_count: 0, skipped_count: 0, load_error: null,
  };
}

test('phone more menu opens, closes on Escape and outside click, and marks the current page', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await setup(page);
  await page.goto('/?token=dev-token');
  await expect(page.locator('.home-header')).toBeVisible();
  const more = page.locator('.mobile-more');
  const summary = more.locator('summary');
  await summary.click();
  await expect(more).toHaveAttribute('open');
  await expect(page.locator('.tab-link[data-active]')).toHaveCount(0);
  await expect(summary).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.keyboard.press('Escape');
  await expect(more).not.toHaveAttribute('open');
  await expect(summary).toBeFocused();
  await summary.click();
  await expect(more).toHaveAttribute('open');
  await page.mouse.click(10, 10);
  await expect(more).not.toHaveAttribute('open');
  await summary.click();
  await expect(more).toHaveAttribute('open');
  await more.locator('.mobile-more-menu').getByRole('link', { name: '设置', exact: true }).click();
  await expect(page).toHaveURL(/\/settings/);
  await expect(more).not.toHaveAttribute('open');
  await expect(more).toHaveAttribute('data-active');
});

test('room switcher moves the selected room to the left and changes its colour', async ({ page }) => {
  await setup(page);
  await page.goto('/room/gaming_room?token=dev-token');
  const track = page.locator('.room-tabs');
  const gaming = track.getByRole('link', { name: '游戏室', exact: true });
  const living = track.getByRole('link', { name: '客厅', exact: true });
  await expect(gaming).toHaveAttribute('aria-current', 'page');
  await living.click();
  await expect(living).toHaveAttribute('aria-current', 'page');
  await expect(gaming).not.toHaveAttribute('aria-current', 'page');
  await expect(track.locator('a').first()).toHaveText('客厅');
  const ink = (loc: Locator) => loc.evaluate(el => getComputedStyle(el).color);
  expect(await ink(living)).not.toBe(await ink(gaming));
});

test('手机键盘离开更多时收起菜单，常用设备关闭后将焦点还给入口', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 683 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setup(page);
  await page.goto('/?token=dev-token');
  const summary = page.locator('.mobile-more summary');
  const menu = page.locator('.mobile-more-menu');
  await summary.press('Enter');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.tab-link').last()).toBeFocused();
  await summary.press('Enter');
  await menu.getByRole('button', { name: '常用设备' }).press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(summary).toBeFocused();
});

test('背景模糊失效时，导航、更多菜单和设备面板仍有底色遮挡后方文字', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?token=dev-token');
  await page.addStyleTag({ content: `
    .bottom-tabbar::before, .mobile-more-menu, .sheet {
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
    }
  ` });
  async function checkSurface(node: Locator, pseudo = '') {
    await expect(node).toBeVisible();
    const alpha = await node.evaluate((el, pseudo) => {
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.fillStyle = getComputedStyle(el, pseudo || null).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data[3] / 255;
    }, pseudo);
    expect(alpha).toBeGreaterThanOrEqual(.95);
  }
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await checkSurface(page.locator('.bottom-tabbar'), '::before');
    await page.locator('.mobile-more summary').click();
    await checkSurface(page.locator('.mobile-more-menu'));
    await page.keyboard.press('Escape');
    await page.locator('.lights-trigger').click();
    const panel = page.getByRole('dialog', { name: '正在运行' });
    await checkSurface(panel);
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  }
});

test('手机上 Tab 遍历设置时焦点保持在底栏上方', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 683 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setup(page);
  await page.goto('/settings?token=dev-token');
  const rows = page.locator('.settings-page .list-row:is(a,button)');
  await expect(rows.last()).toBeVisible();
  await page.locator('main').focus();
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab');
    if (await page.locator('.bottom-tabbar :focus').count()) break;
    const active = page.locator('main :focus');
    await expect(active).toBeInViewport({ ratio: 1 });
    const rect = (await active.boundingBox())!;
    const bar = (await page.locator('.bottom-tabbar').boundingBox())!;
    expect(rect.y + rect.height).toBeLessThanOrEqual(bar.y);
    if (await rows.last().evaluate(node => node === document.activeElement)) break;
  }
  await expect(rows.last()).toBeFocused();
});

test('system theme follows the OS colour scheme in the desktop rail', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.clock.setFixedTime(new Date(2026, 11, 16, 11, 30));
  await page.emulateMedia({ colorScheme: 'light' });
  await setup(page, 'system');
  await page.goto('/?token=dev-token');
  const rail = page.locator('.bottom-tabbar');
  const root = page.locator('html');
  await expect(root).toHaveCSS('background-color', 'rgb(238, 240, 243)');
  await expect(rail).toHaveCSS('color', 'rgb(91, 97, 106)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveCSS('background-color', 'rgb(10, 11, 13)');
  await expect(rail).toHaveCSS('color', 'rgb(163, 168, 176)');
});

test('settings night selector keeps the current choice inside its row', async ({ page }) => {
  await setup(page);
  await page.goto('/settings?token=dev-token');
  const sw = page.getByLabel('夜间调暗', {exact:true});
  await expect(sw).toBeVisible();
  await expect(sw).toHaveValue('0');
  for (const label of ['开','关','自动']) {
    await sw.selectOption({label});
    const row = sw.locator('..');
    await expect(row.locator('.list-end')).toHaveText(label);
    const box = (await row.boundingBox())!;
    const choice = (await row.locator('.list-end').boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(choice.x - box.x).toBeGreaterThanOrEqual(-0.5);
    expect(box.x + box.width - choice.x - choice.width).toBeGreaterThanOrEqual(-0.5);
    await expect(page.locator('html')).toHaveAttribute('data-circadian',label === '开' ? 'night' : label === '关' ? 'day' : /day|night/);
  }
});

test('automation switches keep their thumb inside the switch in both states', async ({ page }) => {
  await setup(page);
  // Fixed rules so both states are present; the switches are not clicked, so no PUT is sent.
  await page.route('**/api/automations', route => route.fulfill({
    json: [rule('switch-on', true), rule('switch-off', false)],
  }));
  await page.goto('/automations?token=dev-token');
  const cards = page.locator('.rule-row');
  await expect(cards).toHaveCount(2);
  const states = new Set<boolean>();
  for (const i of [0, 1]) {
    const g = await switchGeometry(cards.nth(i).locator('[data-slot=switch]'));
    states.add(g.checked);
    expectThumbInside(g);
  }
  expect([...states].sort()).toEqual([false, true]);
});
