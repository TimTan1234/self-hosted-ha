import { expect, test, type APIRequestContext } from '@playwright/test';

const BACKEND_URL = 'http://127.0.0.1:8001';
const DEV_TOKEN = 'dev-token';

interface ApiDevice {
  alias: string;
  name: string;
  room: string;
  type: string;
  actions: string[];
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function getDevices(request: APIRequestContext): Promise<Record<string, ApiDevice>> {
  const res = await request.get(`${BACKEND_URL}/api/devices`, {
    headers: { Authorization: `Bearer ${DEV_TOKEN}` },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as Record<string, ApiDevice>;
}

test('Kiosk mode: Wake Lock, 60s idle screensaver, drift toggle & wake-tap absorption', async ({
  page,
  request,
}) => {
  const devicesMap = await getDevices(request);
  const controllable = Object.values(devicesMap).find(
    (d) => (d.type === 'light' || d.type === 'switch') && d.actions.includes('toggle'),
  );
  expect(controllable).toBeTruthy();

  await page.addInitScript(() => {
    const win = window as unknown as {
      __wakeLockCalls?: number;
      __wakeLockReleased?: number;
    };
    win.__wakeLockCalls = 0;
    win.__wakeLockReleased = 0;

    const fakeWakeLock = {
      async request(type: string) {
        if (type === 'screen') {
          win.__wakeLockCalls = (win.__wakeLockCalls ?? 0) + 1;
        }
        return {
          released: false,
          type: 'screen',
          onrelease: null,
          addEventListener() {},
          removeEventListener() {},
          dispatchEvent() {
            return true;
          },
          async release() {
            win.__wakeLockReleased = (win.__wakeLockReleased ?? 0) + 1;
          },
        };
      },
    };

    try {
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: fakeWakeLock,
      });
    } catch {
      // Fallback if non-configurable
    }
  });

  await page.clock.install();
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto(
    `/?token=${DEV_TOKEN}&kiosk=1&room=${encodeURIComponent(controllable!.room)}`,
  );

  // Navigation chrome hidden & room locked with Kiosk scaling
  await expect(page.locator('.side-rail')).toHaveCount(0);
  await expect(page.locator('.bottom-tabbar')).toHaveCount(0);
  await expect(page.locator('.conn-pill').first()).toContainText('已连接');
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.kiosk))
    .toBe('true');

  // Verify Wake Lock requested
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __wakeLockCalls?: number }).__wakeLockCalls ?? 0),
    )
    .toBeGreaterThanOrEqual(1);

  // Verify wall-distance ergonomics: tiles >= 120px tall, corner power button >= 52x52
  const tileBox = await page.locator('.tile').first().boundingBox();
  expect(tileBox?.height ?? 0).toBeGreaterThanOrEqual(120);

  const powerBtn = page.getByRole('button', {
    name: new RegExp(`^(开启|关闭)${escapeRegExp(controllable!.name)}$`),
  });
  await expect(powerBtn).toBeVisible();
  const powerBox = await powerBtn.boundingBox();
  expect(powerBox).not.toBeNull();
  expect(powerBox!.width).toBeGreaterThanOrEqual(52);
  expect(powerBox!.height).toBeGreaterThanOrEqual(52);

  const initialPressed = await powerBtn.getAttribute('aria-pressed');
  const expectedAfterToggle = initialPressed === 'true' ? 'false' : 'true';
  const tapX = powerBox!.x + powerBox!.width / 2;
  const tapY = powerBox!.y + powerBox!.height / 2;

  // Step 61s in 26s increments with brief real waits so real WS ping/pong stays healthy
  await page.clock.fastForward(26_000);
  await page.waitForTimeout(100);
  await page.clock.fastForward(26_000);
  await page.waitForTimeout(100);
  await page.clock.fastForward(9_000);

  const screensaver = page.locator('.kiosk-screensaver');
  await expect(screensaver).toBeVisible();
  await expect(screensaver.locator('.screensaver-clock')).toHaveText(/^\d{2}:\d{2}$/);
  await expect(screensaver.locator('.screensaver-env')).toContainText('°C');

  // Drift control works without dismissing screensaver
  const driftBtn = screensaver.getByRole('button', { name: '暂停漂移' });
  await driftBtn.click();
  await expect(screensaver).toBeVisible();
  await expect(screensaver.getByRole('button', { name: '恢复漂移' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Tap directly over the underlying power button coordinates -> must wake WITHOUT toggling device!
  await page.mouse.click(tapX, tapY);
  await expect(screensaver).toHaveCount(0);
  // Advance past 450ms safety window (page.clock is installed so virtual timers need fastForward)
  await page.clock.fastForward(500);
  await expect(powerBtn).toHaveAttribute('aria-pressed', initialPressed ?? 'false');

  // Next tap after waking toggles the device normally
  await page.mouse.click(tapX, tapY);
  await expect(powerBtn).toHaveAttribute('aria-pressed', expectedAfterToggle);
});
