import { execFileSync } from 'node:child_process';
import { defineConfig } from '@playwright/test';

function pickFreePort(): string {
  const out = execFileSync(
    process.execPath,
    [
      '-e',
      'const n=require("net"),s=n.createServer();s.listen(0,"127.0.0.1",()=>{process.stdout.write(String(s.address().port));s.close();});',
    ],
    { encoding: 'utf8' },
  ).trim();
  return out || '8127';
}

const CHARGER_PORT =
  process.env.PLAYWRIGHT_CHARGER_PORT ??
  (process.env.PLAYWRIGHT_CHARGER_PORT = pickFreePort());

export default defineConfig({
  testDir: './e2e',
  timeout: 35_000,
  expect: {
    timeout: 10_000,
  },
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4176',
    viewport: { width: 1280, height: 800 },
    locale: 'zh-CN',
  },
  webServer: [
    {
      command:
        `../backend/.venv/bin/python ../backend/tests/dev_stack.py --port 8001 --ha-port 8125 --charger-port ${CHARGER_PORT} --memory-db --no-simulate`,
      url: 'http://127.0.0.1:8001/health',
      reuseExistingServer: false,
      timeout: 20_000,
    },
    {
      command:
        'VITE_API_PROXY=http://127.0.0.1:8001 VITE_WS_PROXY=ws://127.0.0.1:8001 node ./node_modules/vite/bin/vite.js --host 127.0.0.1 --port 4176 --strictPort',
      url: 'http://127.0.0.1:4176/login',
      reuseExistingServer: false,
      timeout: 20_000,
    },
  ],
});
