import { expect, test, type APIRequestContext } from '@playwright/test';
import { makeGradientPng } from './pngFixture';

const BACKEND_URL = 'http://127.0.0.1:8001';
const DEV_TOKEN = 'dev-token';

interface ApiDevice {
  alias: string;
  name: string;
  room: string;
  type: string;
  actions: string[];
  on?: boolean;
}

interface WallpaperItem {
  id: string;
  name: string;
  url: string;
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

async function cleanupWallpapers(request: APIRequestContext): Promise<void> {
  const res = await request.get(`${BACKEND_URL}/api/wallpapers`, {
    headers: { Authorization: `Bearer ${DEV_TOKEN}` },
  });
  if (!res.ok()) return;
  const list = (await res.json()) as WallpaperItem[];
  for (const w of list) {
    await request.delete(`${BACKEND_URL}/api/wallpapers/${encodeURIComponent(w.id)}`, {
      headers: { Authorization: `Bearer ${DEV_TOKEN}` },
    });
  }
}

test('Kiosk v2: tap toggle, body tap detail, clean header, Wake Lock & wake-tap absorption', async ({
  page,
  request,
}) => {
  await request.delete(`${BACKEND_URL}/api/kiosk/living_room`, {
    headers: { Authorization: `Bearer ${DEV_TOKEN}` },
  });

  const devicesMap = await getDevices(request);
  const target = devicesMap['living_room.ceiling_light'] ?? Object.values(devicesMap).find(
    (d) => d.room === 'living_room' && (d.type === 'light' || d.type === 'switch'),
  );
  expect(target).toBeTruthy();

  await page.addInitScript(() => {
    const win = window as unknown as { __wakeLockCalls?: number };
    win.__wakeLockCalls = 0;
    try {
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          async request(type: string) {
            if (type === 'screen') win.__wakeLockCalls = (win.__wakeLockCalls ?? 0) + 1;
            return {
              released: false,
              type: 'screen',
              onrelease: null,
              addEventListener() {},
              removeEventListener() {},
              dispatchEvent() {
                return true;
              },
              async release() {},
            };
          },
        },
      });
    } catch {
      // Ignore non-configurable fallback
    }
  });

  await page.clock.install({ time: new Date(2026, 11, 3, 14, 0, 0) });
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto(
    `/?token=${DEV_TOKEN}&kiosk=1&room=${encodeURIComponent(target!.room)}`,
  );

  // Navigation chrome hidden, no 墙面终端 or 已连接 when healthy
  await expect(page.getByRole('navigation', { name: '主导航' })).toHaveCount(0);
  await expect(page.locator('.bottom-tabbar')).toHaveCount(0);
  await expect(page.locator('.kiosk-v2')).toBeVisible();
  await expect(page.locator('.kiosk-v2')).not.toContainText('墙面终端');
  await expect(page.locator('.kiosk-v2')).not.toContainText('已连接');
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.kiosk))
    .toBe('true');

  // Verify Wake Lock requested
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __wakeLockCalls?: number }).__wakeLockCalls ?? 0),
    )
    .toBeGreaterThanOrEqual(1);

  // Ergonomics: edit button & tiles >= 52px / >= 120px tall
  const editBox = await page.locator('.ambient-clock').boundingBox();
  expect(editBox?.height ?? 0).toBeGreaterThanOrEqual(52);

  const tileBtn = page.locator('.kiosk-tile', { hasText: target!.name });
  await expect(tileBtn).toBeVisible();
  const tileBox = await tileBtn.boundingBox();
  expect(tileBox?.height ?? 0).toBeGreaterThanOrEqual(120);

  const power = tileBtn.locator('.tile-power-btn');
  const initialOn = await power.getAttribute('aria-pressed');
  const expectedAfterTap = initialOn === 'true' ? 'false' : 'true';
  const tapX = tileBox!.x + tileBox!.width / 2;
  const tapY = tileBox!.y + tileBox!.height / 2;

  // Step 121s in <=25s increments (default idle_s = 120s) to trigger screensaver cleanly
  for (let elapsed = 0; elapsed < 121_000; elapsed += 25_000) {
    const step = Math.min(25_000, 121_000 - elapsed);
    await page.clock.fastForward(step);
    await page.waitForTimeout(60);
  }

  const screensaver = page.locator('.kiosk-screensaver');
  await expect(screensaver).toBeVisible();
  await expect(screensaver.locator('.screensaver-clock')).toHaveText(/^\d{2}:\d{2}$/);
  await expect(screensaver).not.toHaveClass(/saver-enter-active/);
  expect(await screensaver.evaluate(el=>el.getAnimations({ subtree:true }).length)).toBe(0);

  // Wake tap over tile coordinates wakes screensaver WITHOUT toggling the device
  await page.mouse.click(tapX, tapY);
  await expect(screensaver).toHaveCount(0);
  await page.clock.fastForward(500);
  await expect(power).toHaveAttribute('aria-pressed', initialOn ?? 'false');

  // Single short tap toggles the device
  await power.click();
  await expect(power).toHaveAttribute('aria-pressed', expectedAfterTap);

  // Restore original state before detail check
  await power.click();
  await expect(power).toHaveAttribute('aria-pressed', initialOn ?? 'false');

  // Tap on tile body enters device detail without toggling
  await page.mouse.move(tapX, tapY);
  await page.mouse.down();

  await page.mouse.up();
  await page.waitForURL(new RegExp(`/device/${escapeRegExp(target!.alias)}`));
});

test('Kiosk v2 edit mode: remove device, add cross-room device & reading, sync to second tablet & reset default', async ({
  browser,
  request,
}) => {
  await request.delete(`${BACKEND_URL}/api/kiosk/living_room`, {
    headers: { Authorization: `Bearer ${DEV_TOKEN}` },
  });

  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    await pageA.setViewportSize({ width: 1280, height: 800 });
    await pageB.setViewportSize({ width: 1280, height: 800 });

    await pageA.goto(`/?token=${DEV_TOKEN}&kiosk=1&room=living_room`);
    await pageB.goto(`/?token=${DEV_TOKEN}&kiosk=1&room=living_room`);

    await expect(pageA.locator('.kiosk-v2')).toContainText('吸顶灯');
    await expect(pageB.locator('.kiosk-v2')).toContainText('装饰灯');
    await expect(pageB.locator('.kiosk-v2')).not.toContainText('床头灯');

    // Enter edit mode on Tablet A
    await pageA.locator('.ambient-clock').press('Enter');
    await expect(pageA.locator('.kiosk-editbar')).toBeVisible();

    // Remove 装饰灯
    await pageA.getByRole('button', { name: '移除设备 装饰灯' }).click();

    // Add cross-room device 床头灯 (from bedroom)
    await pageA.getByRole('button', { name: '添加设备' }).click();
    await pageA.getByRole('button', { name: /床头灯/ }).click();

    // Add outdoor temperature reading
    await pageA.getByRole('button', { name: '读数' }).click();
    await pageA.getByRole('button', { name: /室外温度/ }).click();

    // Save layout -> Tablet B syncs within 1-2s via WS kiosk message
    await pageA.getByRole('button', { name: '完成' }).click();
    await expect(pageA.locator('.kiosk-editbar')).toHaveCount(0);

    await expect(pageB.locator('.devices-grid')).not.toContainText('装饰灯', { timeout: 2000 });
    await expect(pageB.locator('.devices-grid')).toContainText('床头灯', { timeout: 2000 });
    await expect(pageB.getByRole('button', { name: /室外温度.*打开详情/ })).toBeVisible({ timeout: 2000 });

    // Restore default on Tablet A with confirmation -> Tablet B reverts
    await pageA.locator('.ambient-clock').press('Enter');
    await pageA.getByRole('button', { name: '恢复默认' }).click();
    await expect(pageA.getByRole('alertdialog', { name: '恢复默认布局？' })).toContainText('这个房间所有墙屏的布局和屏保都会还原。');
    await pageA.getByRole('button', { name: '确认恢复' }).click();

    await expect(pageB.locator('.devices-grid')).toContainText('装饰灯', { timeout: 2000 });
    await expect(pageB.locator('.devices-grid')).not.toContainText('床头灯', { timeout: 2000 });
  } finally {
    await request.delete(`${BACKEND_URL}/api/kiosk/living_room`, {
      headers: { Authorization: `Bearer ${DEV_TOKEN}` },
    });
    await ctxA.close();
    await ctxB.close();
  }
});

test('Kiosk v2 wallpaper upload, signed URL slideshow & night_dim warm clock', async ({
  page,
  request,
}) => {
  await cleanupWallpapers(request);
  await request.delete(`${BACKEND_URL}/api/kiosk/living_room`, {
    headers: { Authorization: `Bearer ${DEV_TOKEN}` },
  });

  const wp1 = makeGradientPng(160, 100, [240, 178, 122], [35, 24, 32]);
  const wp2 = makeGradientPng(160, 100, [92, 168, 185], [22, 34, 42]);

  try {
    await page.clock.install({ time: new Date(2026, 11, 3, 14, 0, 0) });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/?token=${DEV_TOKEN}&kiosk=1&room=living_room`);
    await expect(page.locator('.kiosk-v2')).toBeVisible();

    await page.locator('.ambient-clock').press('Enter');
    await page.getByRole('button', { name: '屏保' }).click();

    await page.getByRole('button', { name: '照片' }).click();
    await page.getByLabel('无人操作').selectOption('30');
    await page.getByLabel('换一张').selectOption('15');

    // Upload 2 photos using the hidden file input
    await page.locator('input[type="file"]').setInputFiles([
      { name: 'sunset.png', mimeType: 'image/png', buffer: wp1 },
      { name: 'ocean.png', mimeType: 'image/png', buffer: wp2 },
    ]);

    await expect(page.locator('.photos img')).toHaveCount(2, { timeout: 5000 });
    const firstImgSrc = await page.locator('.photos img').first().getAttribute('src');
    expect(firstImgSrc).toMatch(/^\/api\/wallpapers\/.+\?exp=\d+&sig=/);
    expect(firstImgSrc).not.toContain('token=');

    await page.getByRole('button', { name: '关闭', exact:true }).click();
    await page.getByRole('button', { name: '完成' }).click();
    await expect(page.locator('.kiosk-editbar')).toHaveCount(0);

    // Idle 31s -> wallpaper screensaver activates
    await page.clock.fastForward(20_000);
    await page.waitForTimeout(60);
    await page.clock.fastForward(11_000);

    const saver = page.locator('.kiosk-screensaver');
    await expect(saver).toBeVisible();
    await expect(saver).toHaveAttribute('data-mode', 'wallpaper');
    await expect(saver.locator('.wallpaper-stage')).toHaveAttribute('data-count','2');
    await expect(saver.locator('img[alt="sunset.png"]')).toBeVisible();
    const activeSrc1 = await saver.locator('img[alt="sunset.png"]').getAttribute('src');
    expect(activeSrc1).not.toContain('token=');

    // Advance 15s + settle crossfade -> transitions to second wallpaper ocean.png
    await page.clock.fastForward(15_200);
    await expect(saver.locator('img[alt="ocean.png"]')).toBeVisible();
    const activeSrc2 = await saver.locator('img[alt="ocean.png"]').getAttribute('src');
    expect(activeSrc2).not.toBe(activeSrc1);
    expect(activeSrc2).not.toContain('token=');

    // Wake and test night_dim hour (23:30)
    await saver.click();
    await expect(saver).toHaveCount(0);

    // Advance clock by 9h30m to 23:30 so circadian refresh marks isNight = true
    await page.clock.setSystemTime(new Date(2026, 11, 3, 23, 30, 0));
    await page.clock.fastForward(61_000);
    await page.clock.fastForward(20_000);
    await page.waitForTimeout(60);
    await page.clock.fastForward(11_000);

    await expect(saver).toBeVisible();
    await expect(saver).toHaveAttribute('data-night', 'true');
    await expect(saver).toHaveAttribute('data-mode', 'clock');
    await expect(saver.locator('img.wallpaper-img')).toHaveCount(0);
    await expect(saver.locator('.screensaver-clock')).toHaveText(/^23:3\d$/);
  } finally {
    await request.delete(`${BACKEND_URL}/api/kiosk/living_room`, {
      headers: { Authorization: `Bearer ${DEV_TOKEN}` },
    });
    await cleanupWallpapers(request);
  }
});
