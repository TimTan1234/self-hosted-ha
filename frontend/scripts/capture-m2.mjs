import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const FRONTEND_DIR = decodeURIComponent(new URL('..', import.meta.url).pathname);
const OUT_DIR = `${FRONTEND_DIR}screenshots/m2`;
const PORT = 4175;
const BASE_URL = `http://127.0.0.1:${PORT}/__gallery`;

async function waitForServer(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for Vite server at ${url}`);
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  const vite = spawn(
    'node',
    ['./node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    {
      cwd: FRONTEND_DIR,
      stdio: 'ignore',
    },
  );

  let browser;
  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1180, height: 960 } });
    const page = await context.newPage();

    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.waitForSelector('#gallery-tiles');
    await page.waitForSelector('#gallery-stages');

    // Dark theme captures
    await page.getByRole('button', { name: '深色' }).click();
    await page.waitForTimeout(250);
    await page.locator('#gallery-tiles').screenshot({ path: `${OUT_DIR}/m2-tiles-dark.png` });
    await page.locator('#gallery-stages').screenshot({ path: `${OUT_DIR}/m2-stages-dark.png` });

    // Light theme captures
    await page.getByRole('button', { name: '浅色' }).click();
    await page.waitForTimeout(250);
    await page.locator('#gallery-tiles').screenshot({ path: `${OUT_DIR}/m2-tiles-light.png` });
    await page.locator('#gallery-stages').screenshot({ path: `${OUT_DIR}/m2-stages-light.png` });

    console.log('CAPTURED_OK');
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    vite.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
