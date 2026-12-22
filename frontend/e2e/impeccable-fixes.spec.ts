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
  await expect(page.locator('.room-filter-track')).toBeVisible();
  const more = page.locator('.mobile-more');
  const summary = more.locator('summary');
  await summary.click();
  await expect(more).toHaveAttribute('open');
  await page.keyboard.press('Escape');
  await expect(more).not.toHaveAttribute('open');
  await expect(summary).toBeFocused();
  await summary.click();
  await expect(more).toHaveAttribute('open');
  // Plain heading, not a button: (100,200) lands on a room tile and navigates.
  await page.locator('h1').first().click();
  await expect(more).not.toHaveAttribute('open');
  await summary.click();
  await expect(more).toHaveAttribute('open');
  await more.locator('.mobile-more-menu').getByRole('link', { name: '设置', exact: true }).click();
  await expect(page).toHaveURL(/\/settings/);
  await expect(more).not.toHaveAttribute('open');
  await expect(more).toHaveAttribute('data-active');
});

test('home room filter marks the selected chip with aria-pressed and a different background', async ({ page }) => {
  await setup(page);
  await page.goto('/?token=dev-token');
  const track = page.locator('.room-filter-track');
  const all = track.getByRole('button', { name: '全部', exact: true });
  const living = track.getByRole('button', { name: 'Living Room', exact: true });
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await living.click();
  await expect(living).toHaveAttribute('aria-pressed', 'true');
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  const bg = (loc: Locator) => loc.evaluate(el => getComputedStyle(el).backgroundColor);
  expect(await bg(living)).not.toBe(await bg(all));
});

test('system theme follows the OS colour scheme in the desktop rail', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: 'light' });
  await setup(page, 'system');
  await page.goto('/?token=dev-token');
  const rail = page.locator('.rail-theme-seg');
  const light = rail.getByRole('button', { name: '浅色', exact: true });
  const dark = rail.getByRole('button', { name: '深色', exact: true });
  await expect(light).toHaveAttribute('aria-pressed', 'true');
  await expect(dark).toHaveAttribute('aria-pressed', 'false');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(dark).toHaveAttribute('aria-pressed', 'true');
  await expect(light).toHaveAttribute('aria-pressed', 'false');
});

test('settings night switch keeps its thumb inside the switch in both states', async ({ page }) => {
  await setup(page);
  await page.goto('/settings?token=dev-token');
  const sw = page.locator('.night-toggle-row [data-slot=switch]');
  await expect(sw).toBeVisible();
  const first = await switchGeometry(sw);
  expectThumbInside(first);
  // Night preview is local UI state only; no request is sent.
  await sw.click();
  await expect.poll(() => sw.evaluate(el => el.hasAttribute('data-checked'))).toBe(!first.checked);
  expectThumbInside(await switchGeometry(sw));
});

test('automation switches keep their thumb inside the switch in both states', async ({ page }) => {
  await setup(page);
  // Fixed rules so both states are present; the switches are not clicked, so no PUT is sent.
  await page.route('**/api/automations', route => route.fulfill({
    json: [rule('switch-on', true), rule('switch-off', false)],
  }));
  await page.goto('/automations?token=dev-token');
  const cards = page.locator('.rule-card');
  await expect(cards).toHaveCount(2);
  const states = new Set<boolean>();
  for (const i of [0, 1]) {
    const g = await switchGeometry(cards.nth(i).locator('[data-slot=switch]'));
    states.add(g.checked);
    expectThumbInside(g);
  }
  expect([...states].sort()).toEqual([false, true]);
});
