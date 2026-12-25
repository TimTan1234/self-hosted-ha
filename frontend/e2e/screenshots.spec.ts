import { mkdir } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { makeGradientPng } from './pngFixture';

const BACKEND_URL = 'http://127.0.0.1:8001';
const DEV_TOKEN = 'dev-token';
const SCREENSHOT_DIR = decodeURIComponent(new URL('../screenshots', import.meta.url).pathname);

interface ApiDevice {
  alias: string;
  name: string;
  room: string;
  type: string;
  favorite: boolean;
}

async function openThemed(
  page: Page,
  path: string,
  width: number,
  height: number,
  theme: 'dark' | 'light',
): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.goto(`/?token=${DEV_TOKEN}`);
  await page.evaluate((t) => {
    window.localStorage.setItem('ha_theme', t);
  }, theme);
  await page.goto(path, { waitUntil: 'networkidle' });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
    .toBe(theme);
  if (path.startsWith('/device/')) {
    await expect(page.locator('.detail-top h1')).toHaveText(/.+/);
  } else {
    await expect(page.locator('.app-shell')).toHaveAttribute('data-conn', 'connected');
  }
  await page.waitForTimeout(300);
}

test('capture responsive Dark and Light screenshots for M3', async ({ page, request }) => {
  test.setTimeout(120_000);
  await mkdir(SCREENSHOT_DIR, { recursive: true });

  const devicesRes = await request.get(`${BACKEND_URL}/api/devices`, {
    headers: { Authorization: `Bearer ${DEV_TOKEN}` },
  });
  const devices = Object.values((await devicesRes.json()) as Record<string, ApiDevice>);

  const firstLight = devices.find((d) => d.type === 'light');
  const firstClimate = devices.find((d) => d.type === 'climate');
  const firstCover = devices.find((d) => d.type === 'cover');

  // Ensure light is visibly illuminated in detail screenshot
  if (firstLight) {
    await request.post(`${BACKEND_URL}/api/devices/${firstLight.alias}/actions/turn_on`, {
      headers: { Authorization: `Bearer ${DEV_TOKEN}` },
      data: { brightness: 72, color_temp_k: 3400 },
    });
  }

  // Home across 375px / 768px / 1280px in Dark & Light
  await openThemed(page, '/', 375, 812, 'dark');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/home-375-dark.png` });

  await openThemed(page, '/', 375, 812, 'light');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/home-375-light.png` });

  await openThemed(page, '/', 768, 1024, 'dark');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/home-768-dark.png` });

  await openThemed(page, '/', 768, 1024, 'light');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/home-768-light.png` });

  await openThemed(page, '/', 1280, 800, 'dark');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/home-1280-dark.png` });

  await openThemed(page, '/', 1280, 800, 'light');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/home-1280-light.png` });

  // Secondary & view screenshots
  await openThemed(page, '/room', 1280, 800, 'dark');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/room-1280-dark.png` });

  if (firstLight) {
    await openThemed(page, `/device/${encodeURIComponent(firstLight.alias)}`, 1280, 800, 'dark');
    await page.screenshot({ path: `${SCREENSHOT_DIR}/detail-light-1280-dark.png` });

  }

  if (firstClimate) {
    await openThemed(
      page,
      `/device/${encodeURIComponent(firstClimate.alias)}`,
      1280,
      800,
      'dark',
    );
    await page.screenshot({ path: `${SCREENSHOT_DIR}/detail-climate-1280-dark.png` });
  }

  if (firstCover) {
    await openThemed(page, `/device/${encodeURIComponent(firstCover.alias)}`, 375, 812, 'light');
    await page.screenshot({ path: `${SCREENSHOT_DIR}/detail-cover-375-light.png` });
  }

  await openThemed(page, '/scenes', 375, 812, 'dark');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/scenes-375-dark.png` });

  await openThemed(page, '/scenes', 1280, 800, 'light');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/scenes-1280-light.png` });

  await openThemed(page, '/insights', 390, 844, 'dark');
  await expect(page.locator('.insights .metrics')).toBeVisible();
  await page.screenshot({ path: `${SCREENSHOT_DIR}/insights-390-dark.png` });

  await openThemed(page, '/activity', 375, 812, 'dark');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/activity-375-dark.png` });

  await openThemed(page, '/settings', 1280, 800, 'light');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/settings-1280-light.png` });

  // v3 views & device screenshots (Dark & Light)
  await openThemed(page, '/automations', 375, 812, 'dark');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/automations-375-dark.png` });

  await openThemed(page, '/automations', 1280, 800, 'light');
  await page.screenshot({ path: `${SCREENSHOT_DIR}/automations-1280-light.png` });

  const chargerDev = devices.find((d) => d.type === 'ev_charger');
  if (chargerDev) {
    await openThemed(page, `/device/${encodeURIComponent(chargerDev.alias)}`, 375, 812, 'dark');
    await page.screenshot({ path: `${SCREENSHOT_DIR}/detail-evcharger-375-dark.png` });
    await openThemed(page, `/device/${encodeURIComponent(chargerDev.alias)}`, 1280, 800, 'light');
    await page.screenshot({ path: `${SCREENSHOT_DIR}/detail-evcharger-1280-light.png` });
  }

  const vehicleDev = devices.find((d) => d.type === 'vehicle');
  if (vehicleDev) {
    await openThemed(page, `/device/${encodeURIComponent(vehicleDev.alias)}`, 375, 812, 'dark');
    await page.screenshot({ path: `${SCREENSHOT_DIR}/detail-vehicle-375-dark.png` });
    await openThemed(page, `/device/${encodeURIComponent(vehicleDev.alias)}`, 1280, 800, 'light');
    await page.screenshot({ path: `${SCREENSHOT_DIR}/detail-vehicle-1280-light.png` });
  }

  await openThemed(page, '/settings', 375, 812, 'dark');
  await page.getByText('已配对的设备').click();
  await expect(page.getByRole('dialog',{name:'已配对的设备'})).toBeVisible();
  await page.getByRole('dialog',{name:'已配对的设备'}).scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/settings-pairing-375-dark.png` });

  await openThemed(page, '/device/living_room.decor_lights', 390, 844, 'dark');
  const toggle = page.getByRole('switch');
  const checked = await toggle.isChecked();
  await expect(toggle).toBeVisible();
  await page.screenshot({ path: SCREENSHOT_DIR + '/detail-switch.png' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(!checked));
  await page.screenshot({ path: SCREENSHOT_DIR + '/detail-switch-toggled.png' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(checked));

  // Kiosk v2 screenshots (1280x800 dark & light: control, edit, wallpaper screensaver, night)
  const kioskRoomId = firstLight?.room ?? devices[0]?.room ?? 'living_room';
  const wp1 = makeGradientPng(640, 400, [240, 178, 122], [35, 24, 32]);
  const wp2 = makeGradientPng(640, 400, [82, 146, 168], [20, 30, 38]);

  const uploadRes1 = await request.post(`${BACKEND_URL}/api/wallpapers?name=sunset.png`, {
    headers: { Authorization: `Bearer ${DEV_TOKEN}`, 'Content-Type': 'image/png' },
    data: wp1,
  });
  const wpItem1 = (await uploadRes1.json()) as { id: string };
  const uploadRes2 = await request.post(`${BACKEND_URL}/api/wallpapers?name=twilight.png`, {
    headers: { Authorization: `Bearer ${DEV_TOKEN}`, 'Content-Type': 'image/png' },
    data: wp2,
  });
  const wpItem2 = (await uploadRes2.json()) as { id: string };

  try {
    const defaultLayout = (await (
      await request.get(`${BACKEND_URL}/api/kiosk/${encodeURIComponent(kioskRoomId)}`, {
        headers: { Authorization: `Bearer ${DEV_TOKEN}` },
      })
    ).json()) as {
      tiles: string[];
      readings: Array<{ device: string; attr?: string | null }>;
      scenes: string[];
    };

    await request.put(`${BACKEND_URL}/api/kiosk/${encodeURIComponent(kioskRoomId)}`, {
      headers: { Authorization: `Bearer ${DEV_TOKEN}` },
      data: {
        tiles: defaultLayout.tiles,
        readings: [
          { device: 'outdoor.temp', attr: null },
          { device: 'outdoor.humidity', attr: null },
          ...defaultLayout.readings,
        ].slice(0, 6),
        scenes: defaultLayout.scenes,
        screensaver: {
          mode: 'wallpaper',
          wallpapers: [wpItem1.id, wpItem2.id],
          interval_s: 30,
          night_dim: true,
          idle_s: 30,
        },
      },
    });

    await page.clock.install({ time: new Date(2026, 11, 3, 21, 46, 0) });
    await page.setViewportSize({ width: 1280, height: 800 });

    for (const theme of ['dark', 'light'] as const) {
      await page.clock.setSystemTime(new Date(2026, 11, 3, 21, 46, 0));
      await page.goto(`/?token=${DEV_TOKEN}&kiosk=1&room=${encodeURIComponent(kioskRoomId)}`);
      await page.evaluate((t) => {
        window.localStorage.setItem('ha_theme', t);
      }, theme);
      await page.goto(`/?kiosk=1&room=${encodeURIComponent(kioskRoomId)}`, {
        waitUntil: 'networkidle',
      });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
        .toBe(theme);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.dataset.kiosk))
        .toBe('true');
      await expect(page.locator('.kiosk-v2')).toBeVisible();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${SCREENSHOT_DIR}/kiosk-v2-control-1280-${theme}.png` });

      // Edit mode screenshot
      await page.locator('.ambient-clock').press('Enter');
      await expect(page.locator('.kiosk-editbar')).toBeVisible();
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SCREENSHOT_DIR}/kiosk-v2-edit-1280-${theme}.png` });

      await page.getByRole('button', { name: '取消' }).click();
      await expect(page.locator('.kiosk-editbar')).toHaveCount(0);

      // Wallpaper screensaver screenshot (daytime hour)
      await page.clock.setSystemTime(new Date(2026, 11, 3, 14, 20, 0));
      await page.clock.fastForward(61_000);
      await page.clock.fastForward(20_000);
      await page.waitForTimeout(60);
      await page.clock.fastForward(11_000);
      await expect(page.locator('.kiosk-screensaver[data-mode="wallpaper"]')).toBeVisible();
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SCREENSHOT_DIR}/kiosk-v2-wallpaper-1280-${theme}.png` });

      // Night warm clock screenshot (night hour 23:42)
      await page.clock.setSystemTime(new Date(2026, 11, 3, 23, 42, 0));
      await page.clock.fastForward(61_000);
      await expect(page.locator('.kiosk-screensaver[data-night="true"]')).toBeVisible();
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SCREENSHOT_DIR}/kiosk-v2-night-1280-${theme}.png` });

      // Wake up before next theme iteration
      await page.locator('.kiosk-screensaver').click();
      await expect(page.locator('.kiosk-screensaver')).toHaveCount(0);
    }
  } finally {
    await request.delete(`${BACKEND_URL}/api/kiosk/${encodeURIComponent(kioskRoomId)}`, {
      headers: { Authorization: `Bearer ${DEV_TOKEN}` },
    });
    await request.delete(`${BACKEND_URL}/api/wallpapers/${encodeURIComponent(wpItem1.id)}`, {
      headers: { Authorization: `Bearer ${DEV_TOKEN}` },
    });
    await request.delete(`${BACKEND_URL}/api/wallpapers/${encodeURIComponent(wpItem2.id)}`, {
      headers: { Authorization: `Bearer ${DEV_TOKEN}` },
    });
  }
});
