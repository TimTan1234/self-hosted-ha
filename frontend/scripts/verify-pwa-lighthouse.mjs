import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const FRONTEND_DIR = path.dirname(
  decodeURIComponent(new URL('../package.json', import.meta.url).pathname),
);
const REPO_ROOT = path.resolve(FRONTEND_DIR, '..');
const BACKEND_PYTHON = path.join(REPO_ROOT, 'backend', '.venv', 'bin', 'python');
const DEV_STACK_SCRIPT = path.join(REPO_ROOT, 'backend', 'tests', 'dev_stack.py');
const VITE_BIN = path.join(FRONTEND_DIR, 'node_modules', 'vite', 'bin', 'vite.js');

const BACKEND_PORT = 8002;
const HA_PORT = 8126;
const CHARGER_PORT = 8128;
const PREVIEW_PORT = 4177;
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
const DEV_TOKEN = 'dev-token';
let nextChargerPort = CHARGER_PORT;

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function waitForHttpOk(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function startDevStack() {
  return spawn(
    BACKEND_PYTHON,
    [
      DEV_STACK_SCRIPT,
      '--port',
      String(BACKEND_PORT),
      '--ha-port',
      String(HA_PORT),
      '--charger-port',
      String(nextChargerPort++),
      '--memory-db',
      '--no-simulate',
    ],
    {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

function startPreviewServer() {
  return spawn(
    process.execPath,
    [VITE_BIN, 'preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'],
    {
      cwd: FRONTEND_DIR,
      env: {
        ...process.env,
        VITE_API_PROXY: `http://127.0.0.1:${BACKEND_PORT}`,
        VITE_WS_PROXY: `ws://127.0.0.1:${BACKEND_PORT}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      resolve();
    }, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function runLighthouse(url, outPath) {
  const chromePath = chromium.executablePath();
  await new Promise((resolve, reject) => {
    const args = [
      '-y',
      'lighthouse',
      url,
      '--only-categories=performance,accessibility,best-practices',
      '--output=json',
      `--output-path=${outPath}`,
      '--quiet',
      '--chrome-flags=--headless=new --no-sandbox --disable-gpu',
    ];
    const child = spawn('npx', args, {
      cwd: FRONTEND_DIR,
      env: {
        ...process.env,
        CHROME_PATH: chromePath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Lighthouse exited ${code} for ${url}: ${stderr}`));
    });
  });

  const raw = JSON.parse(await readFile(outPath, 'utf8'));
  const perf = Math.round((raw.categories.performance.score ?? 0) * 100);
  const a11y = Math.round((raw.categories.accessibility.score ?? 0) * 100);
  const bp = Math.round((raw.categories['best-practices'].score ?? 0) * 100);
  const lcpMs = Math.round(raw.audits['largest-contentful-paint']?.numericValue ?? -1);
  const cls = Number((raw.audits['cumulative-layout-shift']?.numericValue ?? -1).toFixed(4));
  const tbtMs = Math.round(raw.audits['total-blocking-time']?.numericValue ?? -1);

  console.log(
    `[Lighthouse] ${url} -> Performance: ${perf}, Accessibility: ${a11y}, Best Practices: ${bp}, LCP: ${lcpMs}ms, CLS: ${cls}, TBT: ${tbtMs}ms`,
  );

  assert(perf >= 90, `Lighthouse Performance ${perf} < 90 on ${url}`);
  assert(a11y >= 95, `Lighthouse Accessibility ${a11y} < 95 on ${url}`);
  assert(cls >= 0 && cls < 0.1, `Lighthouse CLS ${cls} >= 0.1 on ${url}`);
}

async function main() {
  let backendProc = startDevStack();
  let previewProc = startPreviewServer();
  let browser = null;

  const desktop = process.argv.includes('--desktop');
  const status = desktop ? '.rail-status' : '.conn-pill';
  try {
    await waitForHttpOk(`http://127.0.0.1:${BACKEND_PORT}/health`);
    await waitForHttpOk(`${BASE_URL}/login`);
    console.log('[M4] Isolated backend (8002) and vite preview (4177) ready.');

    // Part A + B: PWA Installability, Service Worker cache rules, Offline Reload & Auto-Reconnect
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: desktop ? { width: 1280, height: 800 } : { width: 375, height: 812 } });
    const page = await context.newPage();

    await page.goto(`${BASE_URL}/?token=${DEV_TOKEN}`, { waitUntil: 'networkidle' });
    await page.locator(status).first().waitFor();
    const connText = await page.locator(status).first().textContent();
    assert(connText?.includes('已连接'), `Expected 已连接 before offline test, got ${connText}`);

    const swScope = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return reg.scope;
    });
    console.log(`[PWA] Service worker ready, scope=${swScope}`);

    // Wait for SW to claim & precache
    await page.waitForTimeout(600);
    const cacheUrls = await page.evaluate(async () => {
      const keys = await caches.keys();
      const urls = [];
      for (const key of keys) {
        const cache = await caches.open(key);
        const reqs = await cache.keys();
        for (const r of reqs) urls.push(r.url);
      }
      return urls;
    });
    assert(cacheUrls.some((u) => u.includes('/icons/icon-192.png')), 'SW cache missing icon-192.png');
    assert(cacheUrls.some((u) => u.includes('/icons/icon-512.png')), 'SW cache missing icon-512.png');
    assert(
      cacheUrls.some((u) => u.includes('/icons/icon-maskable-512.png')),
      'SW cache missing icon-maskable-512.png',
    );
    assert(
      !cacheUrls.some((u) => {
        const p = new URL(u).pathname;
        return p.startsWith('/api/') || p.startsWith('/ws') || p === '/health';
      }),
      `SW must never cache /api/, /ws, or /health: ${JSON.stringify(cacheUrls)}`,
    );

    const cdp = await context.newCDPSession(page);
    const manifestRes = await cdp.send('Page.getAppManifest');
    assert(
      !manifestRes.errors || manifestRes.errors.length === 0,
      `Manifest errors: ${JSON.stringify(manifestRes.errors)}`,
    );
    const installErrors = await cdp.send('Page.getInstallabilityErrors');
    assert(
      installErrors.installabilityErrors.length === 0,
      `Installability errors: ${JSON.stringify(installErrors.installabilityErrors)}`,
    );
    console.log('[PWA] CDP manifest & installability checks passed (0 errors).');

    // Stop backend to simulate real server outage + verify live offline banner & snapshot preservation
    const favTileCountBefore = await page.locator('.tile-grid .tile').count();
    assert(favTileCountBefore > 0, 'Expected favorite device tiles before outage');

    await stopChild(backendProc);
    backendProc = null;

    await page
      .locator('.system-banner')
      .filter({ hasText: '连接中断，正在重连' })
      .waitFor({ timeout: 10_000 });
    assert(
      (await page.locator('.tile-grid .tile').count()) === favTileCountBefore,
      'Device tiles vanished on live disconnect',
    );

    // Reload page while offline (network disabled) -> must serve SW shell + localStorage snapshot!
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page
      .locator('.system-banner')
      .filter({ hasText: '上次同步于' })
      .waitFor({ timeout: 10_000 });
    await page.locator('.tile-grid .tile').first().waitFor({ timeout: 10_000 });
    const offlineTileCount = await page.locator('.tile-grid .tile').count();
    assert(
      offlineTileCount === favTileCountBefore,
      `Offline cached reload rendered ${offlineTileCount} tiles, expected ${favTileCountBefore}`,
    );
    assert(
      (await page.locator('.tile-grid .tile[data-disabled="true"]').count()) === offlineTileCount,
      'Cached device tiles must remain locked until a fresh snapshot',
    );
    console.log(`[PWA] Offline reload rendered ${offlineTileCount} cached tiles with offline banner.`);

    // Restore network + restart backend -> must auto-reconnect WITHOUT reload!
    await context.setOffline(false);
    backendProc = startDevStack();
    await waitForHttpOk(`http://127.0.0.1:${BACKEND_PORT}/health`);
    await page
      .locator(status)
      .filter({ hasText: '已连接' })
      .first()
      .waitFor({ timeout: 15_000 });
    await page.locator('.recovery').waitFor({ state: 'hidden' });
    await page.locator('.tile-grid .tile[data-disabled="false"]').first().waitFor();
    console.log('[PWA] Auto-reconnected without page reload after backend restart.');

    await browser.close();
    browser = null;

    if (process.argv.includes('--pwa-only')) return;
    // Part C: Lighthouse audits (mobile simulation default in Lighthouse CLI)
    await runLighthouse(`${BASE_URL}/login`, '/tmp/lh-login.json');
    await runLighthouse(`${BASE_URL}/?token=${DEV_TOKEN}`, '/tmp/lh-home.json');
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    await stopChild(previewProc);
    await stopChild(backendProc);
  }
}

await main();
