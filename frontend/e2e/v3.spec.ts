import { expect, test, type APIRequestContext } from '@playwright/test';

const BACKEND_URL = 'http://127.0.0.1:8001';
const FAKE_CHARGER_URL = `http://127.0.0.1:${process.env.PLAYWRIGHT_CHARGER_PORT ?? '8127'}`;
const DEV_TOKEN = 'dev-token';

async function resetFakeCharger(request: APIRequestContext): Promise<void> {
  await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/clear_failures`);
  await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/accepting`, {
    data: { on: true },
  });
  await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/state`, {
    data: {
      status: 'plugged_in',
      connected: true,
      power_kw: 0,
      voltage_v: 230,
      current_a: 0,
      current_limit_a: 16,
      session_energy_kwh: 0,
      charge_duration_s: 0,
      schedule: { active: false, start_at: null, source: null },
      faults: [],
      warnings: [],
      device_info: { duration_limit_hours: null },
    },
  });
  await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/vehicle`, {
    data: {
      enabled: true,
      reading: { soc: 62, range_km: 210, charging: 'not_charging' },
      target_soc: 80,
    },
  });
}

test.describe('Smart Home v3 EV Charger, Vehicle, Automations & Admin Pairing', () => {
  test.beforeEach(async ({ request }) => {
    await resetFakeCharger(request);
  });

  test.afterEach(async ({ request }) => {
    await resetFakeCharger(request);
  });

  test('EV charger swipe-to-confirm, 429 warning toast, current/duration/schedule & offline isolation', async ({
    page,
    request,
  }) => {
    await page.goto(`/?token=${DEV_TOKEN}`);
    await expect(page.locator('.conn-pill:visible, .rail-status:visible').first()).toContainText(
      '已连接',
    );

    // Push live charging reading from FakeCharger -> Home favorite tile reflects charging
    await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/state`, {
      data: {
        status: 'charging',
        power_kw: 3.6,
        current_a: 16,
        current_limit_a: 16,
        session_energy_kwh: 1.5,
        charge_duration_s: 1500,
      },
    });
    const chargerTile = page.locator('.tile[data-type="ev_charger"]');
    await expect(chargerTile).toContainText('3.6 kW');

    // Open charger detail page
    await page
      .getByRole('button', { name: /充电桩.*进入控制详情$/ })
      .click();
    await page.waitForURL('/device/garage.charger');

    // Reset back to plugged_in so swipe shows "右滑开始充电"
    await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/state`, {
      data: { status: 'plugged_in', power_kw: 0, current_a: 0 },
    });
    await expect(page.locator('.swipe-label')).toContainText('右滑开始充电');

    // Capture baseline requests count
    const beforeStatus = (await (await request.get(`${FAKE_CHARGER_URL}/_dev/feyree/status`)).json()) as {
      requests: string[];
    };
    const startCountBefore = beforeStatus.requests.filter((r) => r === 'POST /api/charge/start').length;

    // 1. Simple click on swipe track MUST NOT fire /api/charge/start
    await page.locator('.swipe-track').click();
    await expect(page.locator('.swipe-label')).toContainText('请向右滑到底以确认');
    const afterClickStatus = (await (await request.get(`${FAKE_CHARGER_URL}/_dev/feyree/status`)).json()) as {
      requests: string[];
    };
    expect(
      afterClickStatus.requests.filter((r) => r === 'POST /api/charge/start').length,
    ).toBe(startCountBefore);

    // 2. Trigger 429 on FakeCharger BEFORE sliding -> verify non-red warning toast & no auto-retry
    await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/fail_next`, {
      data: { status: 429, times: 1 },
    });

    const box = await page.locator('.swipe-track').boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.move(box!.x + 24, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width - 12, box!.y + box!.height / 2, { steps: 12 });
    await page.mouse.up();

    const rateToast = page.locator('.toast-card').first();
    await expect(rateToast).toHaveAttribute('data-variant', 'warning');
    await expect(rateToast).toContainText('稍后再试');

    // Ensure no automatic second call happened
    await page.waitForTimeout(400);
    const after429Status = (await (await request.get(`${FAKE_CHARGER_URL}/_dev/feyree/status`)).json()) as {
      requests: string[];
    };
    expect(
      after429Status.requests.filter((r) => r === 'POST /api/charge/start').length,
    ).toBe(startCountBefore + 1);

    // 3. Normal swipe without 429 -> calls /api/charge/start & FakeCharger responds
    await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/clear_failures`);
    await page.mouse.move(box!.x + 24, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width - 12, box!.y + box!.height / 2, { steps: 12 });
    await page.mouse.up();
    await expect
      .poll(async () => {
        const st = (await (await request.get(`${FAKE_CHARGER_URL}/_dev/feyree/status`)).json()) as {
          requests: string[];
        };
        return st.requests.filter((r) => r === 'POST /api/charge/start').length;
      })
      .toBe(startCountBefore + 2);

    // 4. Current limit & duration limit (0 = 不限时)
    await expect(page.getByRole('button', { name: '16 A', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '32 A', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '10 A', exact: true }).click();
    await page.getByRole('button', { name: '不限时', exact: true }).click();

    await expect
      .poll(async () => {
        const st = (await (await request.get(`${FAKE_CHARGER_URL}/_dev/feyree/status`)).json()) as {
          requests: string[];
        };
        return (
          st.requests.includes('POST /api/charge/current') &&
          st.requests.includes('POST /api/charge/duration-limit')
        );
      })
      .toBe(true);

    // 5. Charger outage isolates from HA devices on Home
    await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/accepting`, { data: { on: false } });
    await page.goto('/');
    await expect(page.locator('.tile[data-type="ev_charger"]')).toHaveAttribute(
      'data-disabled',
      'true',
      { timeout: 10_000 },
    );
    await expect(page.locator('.tile[data-type="light"]').first()).toHaveAttribute(
      'data-disabled',
      'false',
    );

    // Charger recovers automatically without reload
    await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/accepting`, { data: { on: true } });
    await expect(page.locator('.tile[data-type="ev_charger"]')).toHaveAttribute(
      'data-disabled',
      'false',
      { timeout: 15_000 },
    );
  });

  test('Vehicle shows "—" when charging === null and sends null target_soc on 不限制', async ({
    page,
    request,
  }) => {
    await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/vehicle`, {
      data: {
        enabled: true,
        reading: { soc: 74, range_km: 268, charging: null },
        target_soc: 85,
      },
    });

    await page.goto(`/?token=${DEV_TOKEN}`);
    await page.goto('/room/garage');
    const carTile = page.locator('.tile[data-type="vehicle"]');
    await expect(carTile).toContainText('74%');
    await expect(carTile).toContainText('268 km');
    await expect(carTile).toContainText('—');
    await expect(carTile).not.toContainText('未充电');

    await page.getByRole('button', { name: /车辆.*进入控制详情$/ }).click();
    await page.waitForURL('/device/garage.car');
    await expect(page.locator('.soc-caption')).toHaveText('—');
    await expect(page.locator('.detail-layout')).not.toContainText('未充电');

    await page.getByRole('switch', { name: '不限制目标电量' }).click();
    await expect
      .poll(async () => {
        const st = (await (await request.get(`${FAKE_CHARGER_URL}/_dev/feyree/status`)).json()) as {
          requests: string[];
        };
        return st.requests.includes('PUT /api/vehicle/target');
      })
      .toBe(true);
    await expect(page.locator('.detail-layout')).toContainText('不限制');
  });

  test('Automations enable/disable persists across reload, manual run requires confirmation, and Activity labels 自动化', async ({
    page,
  }) => {
    await page.goto(`/?token=${DEV_TOKEN}`);
    await page.goto('/automations');

    await expect(page.locator('h1')).toHaveText('自动化规则');
    const firstCard = page.locator('.rule-card').first();
    await expect(firstCard).toBeVisible();

    const sw = firstCard.locator('[role="switch"]');
    const initialChecked = await sw.getAttribute('aria-checked');
    const toggledChecked = initialChecked === 'true' ? 'false' : 'true';
    await sw.click();
    await expect(sw).toHaveAttribute('aria-checked', toggledChecked);

    await page.reload();
    await expect(page.locator('.rule-card').first().locator('[role="switch"]')).toHaveAttribute(
      'aria-checked',
      toggledChecked,
    );

    // Restore initial enabled state
    await page.locator('.rule-card').first().locator('[role="switch"]').click();
    await expect(page.locator('.rule-card').first().locator('[role="switch"]')).toHaveAttribute(
      'aria-checked',
      initialChecked ?? 'true',
    );

    // Manual run requires confirmation dialog
    await page.locator('.rule-card').first().getByRole('button', { name: /立即运行/ }).click();
    await expect(page.getByRole('dialog')).toContainText('确认立即运行该自动化');
    await page.getByRole('button', { name: '确认运行' }).click();
    await expect(page.locator('.toast-card').first()).toBeVisible();

    await page.goto('/activity');
    await expect(page.locator('.entry-list')).toContainText('自动化');
  });

  test('Admin issues one-time device token + QR, second non-admin hides pairing on 403, revoke ends access', async ({
    browser,
  }) => {
    const adminCtx = await browser.newContext();
    const guestCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    const guestPage = await guestCtx.newPage();

    try {
      await adminPage.goto(`/?token=${DEV_TOKEN}`);
      await adminPage.goto('/settings');

      await expect(adminPage.locator('.pairing-section')).toContainText('设备配对与令牌管理');
      await adminPage.getByLabel('新设备名称').fill('E2E平板');
      await adminPage.getByRole('button', { name: '生成配对令牌' }).click();

      const tokenEl = adminPage.getByTestId('one-time-token');
      await expect(tokenEl).toBeVisible();
      const issuedToken = (await tokenEl.textContent())?.trim() ?? '';
      expect(issuedToken.length).toBeGreaterThan(10);
      await expect(adminPage.locator('svg.qr-svg path')).toBeVisible();

      await adminPage.getByRole('button', { name: '我已保存并关闭' }).click();
      await expect(adminPage.getByTestId('one-time-token')).toHaveCount(0);

      // Guest connects via ?token=<newToken>
      await guestPage.goto(`/?token=${encodeURIComponent(issuedToken)}`);
      await expect
        .poll(() => new URL(guestPage.url()).searchParams.get('token'))
        .toBeNull();
      await expect(
        guestPage.locator('.conn-pill:visible, .rail-status:visible').first(),
      ).toContainText('已连接');

      // Non-admin visiting /settings stays logged in and sees NO pairing section
      await guestPage.goto('/settings');
      await expect(guestPage.locator('h1')).toHaveText('系统设置');
      await expect(guestPage.locator('.pairing-section')).toHaveCount(0);

      // Admin revokes with two-step confirm stating disconnect behavior
      await adminPage.getByRole('button', { name: '吊销令牌 E2E平板' }).click();
      await expect(adminPage.getByRole('dialog')).toContainText(
        '吊销后该设备下一次请求失败，已打开的连接会保持到断开。',
      );
      await adminPage.getByRole('button', { name: '确认吊销' }).click();
      await expect(adminPage.locator('.token-list')).toContainText('已吊销');

      // Guest reload hits 401 -> redirects to /login
      await guestPage.goto('/');
      await guestPage.waitForURL((url) => url.pathname === '/login');
    } finally {
      await adminCtx.close();
      await guestCtx.close();
    }
  });
});
