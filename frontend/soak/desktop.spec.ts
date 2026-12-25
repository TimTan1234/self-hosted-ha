import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

import { sampler } from './sampler';

const seconds = Number(process.env.HA_SOAK_SECONDS || 135);
if (!Number.isFinite(seconds) || seconds < 125) throw new Error('HA_SOAK_SECONDS must be at least 125');

test('desktop navigation and idle wall stay responsive through recurring heartbeat checks', async ({ page, browser }, info) => {
  test.setTimeout((seconds + 90) * 1000);
  const wall = await browser.newPage({ baseURL: info.project.use.baseURL });
  const errors: string[] = [];
  const probes = [page, wall].map(current => {
    const stats = { sockets: 0, pongs: 0, actions: 0 };
    current.on('pageerror', error => errors.push(error.message));
    current.on('websocket', ws => {
      if (new URL(ws.url()).pathname !== '/ws') return;
      stats.sockets++;
      ws.on('framereceived', ({ payload }) => {
        if (JSON.parse(payload.toString()).type === 'pong') stats.pongs++;
      });
      ws.on('framesent', ({ payload }) => {
        if (JSON.parse(payload.toString()).type === 'action') stats.actions++;
      });
    });
    return stats;
  });
  await Promise.all([page.goto('/?token=dev-token'), wall.goto('/?token=dev-token&kiosk=1&room=living_room')]);
  const tile = wall.locator('.kiosk-tile').first();
  await expect(tile).toHaveAttribute('data-offline', 'false');
  const box = (await tile.boundingBox())!;
  const screen = wall.locator('.kiosk-screensaver');
  const sampleDesktop = await sampler(page);
  const sampleWall = await sampler(wall);
  const rail = page.locator('.bottom-tabbar');
  const start = Date.now();
  const samples = [];
  let rounds = 0;
  let nextSample = 0;
  do {
    for (const label of ['房间', '环境与能源', '场景', '自动化', '家庭动态', '设置', '首页']) {
      const more = !['首页', '房间'].includes(label);
      if (more) await rail.locator('summary').click();
      const link = rail.getByRole('link', { name: label, exact: true });
      const href = await link.getAttribute('href');
      await link.click();
      await page.waitForURL(url => url.pathname === href);
      if (more) {
        await expect(rail.locator('.mobile-more')).toHaveAttribute('data-active', 'true');
        await rail.locator('summary').click();
        await expect(link).toHaveAttribute('aria-current', 'page');
        await rail.locator('summary').click();
      } else await expect(link).toHaveAttribute('data-active', 'true');
    }
    const running = page.locator('.lights-trigger');
    if (await running.isVisible()) {
      await running.click();
      await expect(page.getByRole('dialog', { name: '正在运行' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: '正在运行' })).toHaveCount(0);
    }
    await page.locator('.tile-open-btn').first().click();
    await expect(page.locator('.device-drawer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.device-drawer')).toHaveCount(0);
    rounds++;
    if (Date.now() >= nextSample) {
      await page.waitForTimeout(350);
      const sample = { seconds: Math.round((Date.now() - start) / 1000), rounds,
        desktop: await sampleDesktop(), wall: await sampleWall(), sleeping: await screen.isVisible() };
      samples.push(sample);
      console.log(JSON.stringify(sample));
      nextSample = Date.now() + 15000;
    }
    await page.waitForTimeout(250);
  } while (Date.now() - start < seconds * 1000);
  await expect(screen).toBeVisible();
  await wall.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(screen).toHaveCount(0);
  await expect(tile).toHaveAttribute('data-offline', 'false');
  await page.waitForTimeout(650);
  const summary = { seconds: Math.round((Date.now() - start) / 1000), rounds, probes,
    desktop: await sampleDesktop(), wall: await sampleWall(), errors };
  console.log('SUMMARY', JSON.stringify(summary));
  const path = info.outputPath('soak.json');
  await writeFile(path, JSON.stringify({ samples, summary }, null, 2));
  await info.attach('measurements', { path, contentType: 'application/json' });
  await wall.close();
  expect(errors).toEqual([]);
  for (const stats of probes) {
    expect(stats.pongs).toBeGreaterThanOrEqual(4);
    expect(stats.sockets).toBe(1);
    expect(stats.actions).toBe(0);
  }
});
