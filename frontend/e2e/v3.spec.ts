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
    await expect(page.locator('.app-shell')).toHaveAttribute('data-conn', 'connected');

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
      .getByRole('button', { name: /充电桩.*打开详情$/ })
      .click();
    await page.waitForURL('/device/garage.charger');

    // Reset back to plugged_in so swipe shows "开始充电"
    await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/state`, {
      data: { status: 'plugged_in', power_kw: 0, current_a: 0 },
    });
    await expect(page.locator('.swipe-label')).toContainText('开始充电');

    // Capture baseline requests count
    const beforeStatus = (await (await request.get(`${FAKE_CHARGER_URL}/_dev/feyree/status`)).json()) as {
      requests: string[];
    };
    const startCountBefore = beforeStatus.requests.filter((r) => r === 'POST /api/charge/start').length;

    // 1. Simple click on swipe track MUST NOT fire /api/charge/start
    await page.locator('.swipe-track').click();
    await expect(page.locator('.swipe-label')).toContainText('滑到底');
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
    await page.getByRole('button', { name: /^电流上限/ }).click();
    await expect(page.getByRole('button', { name: '16 A', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '32 A', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '10 A', exact: true }).click();
    await page.getByRole('button', { name: /^充电预约与限时/ }).click();
    await page.getByRole('button', { name: '不限', exact: true }).click();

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
      'data-offline',
      'true',
      { timeout: 10_000 },
    );
    await expect(page.locator('.tile[data-type="light"]').first()).toHaveAttribute(
      'data-offline',
      'false',
    );

    // Charger recovers automatically without reload
    await request.post(`${FAKE_CHARGER_URL}/_dev/feyree/accepting`, { data: { on: true } });
    await expect(page.locator('.tile[data-type="ev_charger"]')).toHaveAttribute(
      'data-offline',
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
    const car = page.locator('.garage .hero [role=group]');
    await expect(car).toContainText('74%');
    await expect(car).toHaveAccessibleName(/268 km/);
    await expect(car).toHaveAccessibleName(/—/);
    await expect(car).not.toContainText('未充电');

    await page.locator('.garage [aria-label=更多]').click();
    await page.getByRole('button', { name: '车辆', exact: true }).click();
    await page.waitForURL('/device/garage.car');
    await expect(page.locator('.detail-page .soc-caption')).toHaveText('—');
    await expect(page.locator('.detail-page .garage')).not.toContainText('未充电');

    const detail = page.locator('.detail-page .garage');
    await detail.getByRole('button', { name: /^目标电量/ }).click();
    await detail.getByRole('button', { name: '不限制' }).click();
    await expect
      .poll(async () => {
        const st = (await (await request.get(`${FAKE_CHARGER_URL}/_dev/feyree/status`)).json()) as {
          requests: string[];
        };
        return st.requests.includes('PUT /api/vehicle/target');
      })
      .toBe(true);
    await expect(detail.getByRole('button', { name: '不限制' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('Automations enable/disable persists across reload, manual run requires confirmation, and Activity labels 自动化', async ({
    page,
  }) => {
    await page.goto(`/?token=${DEV_TOKEN}`);
    await page.goto('/automations');

    await expect(page.locator('h1')).toHaveText('自动化');
    const firstCard = page.locator('.rule-row').first();
    await expect(firstCard).toBeVisible();

    const sw = firstCard.locator('[role="switch"]');
    const initialChecked = await sw.getAttribute('aria-checked');
    const toggledChecked = initialChecked === 'true' ? 'false' : 'true';
    await sw.click();
    if (initialChecked === 'true') await page.getByRole('button', { name: '确认暂停' }).click();
    await expect(sw).toHaveAttribute('aria-checked', toggledChecked);

    await page.reload();
    await expect(page.locator('.rule-row').first().locator('[role="switch"]')).toHaveAttribute(
      'aria-checked',
      toggledChecked,
    );

    // Restore initial enabled state
    await page.locator('.rule-row').first().locator('[role="switch"]').click();
    if (toggledChecked === 'true') await page.getByRole('button', { name: '确认暂停' }).click();
    await expect(page.locator('.rule-row').first().locator('[role="switch"]')).toHaveAttribute(
      'aria-checked',
      initialChecked ?? 'true',
    );

    // Two-browser WS sync on /automations
    const secondPage = await page.context().newPage();
    try {
      await secondPage.goto('/automations');
      const swA = page.locator('.rule-row').first().locator('[role="switch"]');
      const swB = secondPage.locator('.rule-row').first().locator('[role="switch"]');
      await expect(swB).toHaveAttribute('aria-checked', initialChecked ?? 'true');
      await swA.click();
      if (initialChecked === 'true') await page.getByRole('button', { name: '确认暂停' }).click();
      await expect(swB).toHaveAttribute('aria-checked', toggledChecked);
      await swA.click();
      if (toggledChecked === 'true') await page.getByRole('button', { name: '确认暂停' }).click();
      await expect(swB).toHaveAttribute('aria-checked', initialChecked ?? 'true');
    } finally {
      await secondPage.close();
    }

    // Manual run requires confirmation dialog
    await page.locator('.rule-row').first().locator('.rule-name').click();
    await page.getByRole('button', { name: '立即运行' }).click();
    await expect(page.getByRole('alertdialog')).toContainText('会跳过触发条件，直接执行一次');
    await page.getByRole('button', { name: '确认运行' }).click();
    await expect(page.locator('.toast-card').first()).toBeVisible();

    await page.goto('/activity');
    await expect(page.locator('.entry-list')).toContainText('自动化');
  });

  test('Device rename syncs across browsers and restores default HA name', async ({
    browser,
    request,
  }) => {
    const devRes = await request.get(`${BACKEND_URL}/api/devices`, {
      headers: { Authorization: `Bearer ${DEV_TOKEN}` },
    });
    const devs = Object.values((await devRes.json()) as Record<string, { alias: string; name: string; type: string }>);
    const target = devs.find((d) => d.type === 'light');
    expect(target).toBeTruthy();

    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    try {
      await pageA.goto(`/?token=${DEV_TOKEN}`);
      await pageB.goto(`/?token=${DEV_TOKEN}`);
      await pageA.goto(`/device/${encodeURIComponent(target!.alias)}`);
      await pageB.goto(`/device/${encodeURIComponent(target!.alias)}`);

      await expect(pageA.locator('.detail-top h1')).toHaveText(target!.name);
      await expect(pageB.locator('.detail-top h1')).toHaveText(target!.name);

      await pageA.locator('.detail-top [aria-label=更多]').click();
      await pageA.getByRole('button', { name: '编辑设备名称' }).click();
      const input = pageA.locator('#device-rename-input');

      // Blank rejected
      await input.fill('   ');
      const save = pageA.locator('.rename-form button[type=submit]');
      await expect(save).toBeDisabled();
      await expect(pageA.locator('#device-rename-error')).toHaveCount(0);

      // Overlong (65 chars) rejected
      await input.fill('名'.repeat(65));
      await expect(save).toBeDisabled();
      await expect(pageA.locator('#device-rename-error')).toContainText('64');

      // Valid rename -> syncs to Browser B within 1s
      await input.fill('测试新主灯');
      await save.click();
      await expect(pageA.locator('.detail-top h1')).toHaveText('测试新主灯');
      await expect(pageB.locator('.detail-top h1')).toHaveText('测试新主灯', { timeout: 2000 });

      // Restore default -> syncs back
      await pageA.getByRole('button', { name: '编辑设备名称' }).click();
      await pageA.getByRole('button', { name: /恢复默认/ }).click();
      await expect(pageA.locator('.detail-top h1')).toHaveText(target!.name);
      await expect(pageB.locator('.detail-top h1')).toHaveText(target!.name, { timeout: 2000 });
    } finally {
      await request.put(`${BACKEND_URL}/api/devices/${encodeURIComponent(target!.alias)}/name`, {
        headers: { Authorization: `Bearer ${DEV_TOKEN}` },
        data: { name: null },
      });
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('Scenes CRUD/reorder, 409 conflict notice & Weekly Schedule run/sync across browsers', async ({
    browser,
    request,
  }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    let createdSceneId: string | null = null;
    let createdScheduleId: string | null = null;

    try {
      await pageA.goto(`/?token=${DEV_TOKEN}`);
      await pageB.goto(`/?token=${DEV_TOKEN}`);
      await pageA.goto('/scenes');
      await pageB.goto('/scenes');

      // Create new scene in Browser A
      await pageA.getByRole('button', { name: '新建场景' }).click();
      await pageA.locator('#scene-name-input').fill('E2E联动场景');
      await pageA.getByRole('button', { name: '创建', exact: true }).click();
      await expect(pageA.locator('.scenes-page .tile-grid')).toContainText('E2E联动场景');
      await expect(pageB.locator('.scenes-page .tile-grid')).toContainText('E2E联动场景', { timeout: 2000 });

      // Capture created scene ID for reliable cleanup
      const scenesResp = await (
        await request.get(`${BACKEND_URL}/api/scenes`, {
          headers: { Authorization: `Bearer ${DEV_TOKEN}` },
        })
      ).json() as Array<{ id: string; name: string }>;
      createdSceneId = scenesResp.find((s) => s.name === 'E2E联动场景')?.id ?? null;
      expect(createdSceneId).toBeTruthy();

      // Run new scene
      await pageA.getByRole('button', { name: '执行 E2E联动场景', exact: true }).click();
      await expect(pageA.locator('.toast-card').first()).toContainText('已执行');

      // Keyboard reorder new scene one step up
      await pageA.getByRole('button', { name: '调整顺序', exact: true }).click();
      const handle = pageA.getByRole('button', { name: '调整顺序 E2E联动场景' });
      await handle.focus();
      await handle.press('Space');
      await handle.press('ArrowLeft');
      await handle.press('Space');
      await expect
        .poll(async () => {
          const list = (await (
            await request.get(`${BACKEND_URL}/api/scenes`, {
              headers: { Authorization: `Bearer ${DEV_TOKEN}` },
            })
          ).json()) as Array<{ id: string }>;
          return list.findIndex((s) => s.id === createdSceneId);
        })
        .toBeLessThan(scenesResp.length - 1);

      // Create weekly schedule referencing E2E联动场景
      await pageA.goto('/automations');
      await pageA.getByRole('button', { name: '新建', exact: true }).click();
      await pageA.getByRole('button', { name: '每周定时', exact: true }).click();
      await pageA.locator('#schedule-name-input').fill('E2E夜间定时');
      await pageA.getByRole('group', { name: '开始动作类型' }).getByRole('button', { name: '场景' }).click();
      await pageA.locator('#sched-then-scene').selectOption(createdSceneId!);
      await pageA.getByRole('button', { name: '创建', exact: true }).click();
      await expect(pageA.locator('.schedule-list')).toContainText('E2E夜间定时');

      const schedsResp = (await (
        await request.get(`${BACKEND_URL}/api/schedules`, {
          headers: { Authorization: `Bearer ${DEV_TOKEN}` },
        })
      ).json()) as Array<{ id: string; name: string }>;
      createdScheduleId = schedsResp.find((s) => s.name === 'E2E夜间定时')?.id ?? null;
      expect(createdScheduleId).toBeTruthy();

      // Attempting to delete referenced scene shows 409 conflict notice listing E2E夜间定时
      await pageA.goto('/scenes');
      await pageA.getByRole('button', { name: 'E2E联动场景，打开详情' }).click();
      await pageA.getByRole('button', { name: '编辑场景' }).click();
      await pageA.getByRole('button', { name: '删除场景', exact: true }).click();
      await pageA.getByRole('button', { name: '确认删除' }).click();
      await expect(pageA.locator('.conflict-box')).toContainText('E2E夜间定时');
      await pageA.getByRole('button', { name: '取消' }).click();

      // Manual run of schedule requires confirmation and updates 上次执行
      await pageA.goto('/automations');
      await pageA.getByRole('button', { name: /编辑定时 E2E夜间定时/ }).click();
      await pageA.getByRole('button', { name: '立即执行定时 E2E夜间定时' }).click();
      await expect(pageA.getByRole('alertdialog')).toContainText('现在执行“E2E夜间定时”？');
      await pageA.getByRole('button', { name: '确认执行' }).click();

      const schedItem = pageA.locator('.schedule-item', { hasText: 'E2E夜间定时' });
      await expect(schedItem).toContainText('成功', { timeout: 5000 });
      await expect(schedItem).not.toContainText('尚未执行');

      // Delete schedule then delete scene cleanly
      await pageA.getByRole('button', { name: '删除定时 E2E夜间定时' }).click();
      await pageA.getByRole('button', { name: '确认删除' }).click();
      for (const name of ['每周定时', '未来 24 小时']) {
        const section = pageA.getByRole('region', { name, exact: true });
        await expect(section.filter({ hasText: 'E2E夜间定时' })).toHaveCount(0);
        await expect(pageA.locator('.automations-page')).not.toContainText('E2E夜间定时');
      }
      createdScheduleId = null;

      await pageA.goto('/scenes');
      await pageA.getByRole('button', { name: 'E2E联动场景，打开详情' }).click();
      await pageA.getByRole('button', { name: '编辑场景' }).click();
      await pageA.getByRole('button', { name: '删除场景', exact: true }).click();
      await pageA.getByRole('button', { name: '确认删除' }).click();
      await expect(pageA.locator('.scenes-page')).not.toContainText('E2E联动场景');
      await expect(pageB.locator('.scenes-page')).not.toContainText('E2E联动场景', { timeout: 2000 });
      createdSceneId = null;
    } finally {
      if (createdScheduleId) {
        await request.delete(`${BACKEND_URL}/api/schedules/${encodeURIComponent(createdScheduleId)}`, {
          headers: { Authorization: `Bearer ${DEV_TOKEN}` },
        });
      }
      if (createdSceneId) {
        await request.delete(`${BACKEND_URL}/api/scenes/${encodeURIComponent(createdSceneId)}`, {
          headers: { Authorization: `Bearer ${DEV_TOKEN}` },
        });
      }
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('Admin issues one-time device token + QR, paired terminal sees no admin controls, revoke ends access', async ({
    browser,
  }) => {
    const adminCtx = await browser.newContext();
    const guestCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    const guestPage = await guestCtx.newPage();

    try {
      await adminPage.goto(`/?token=${DEV_TOKEN}`);
      await adminPage.goto('/settings');

      await adminPage.getByText('已配对的设备').click();
      await expect(adminPage.getByRole('dialog')).toContainText('已配对的设备');
      await adminPage.getByRole('button',{name:'新建配对'}).click();
      await adminPage.getByLabel('新设备名称').fill('E2E平板');
      await adminPage.getByRole('button', { name: '生成' }).click();

      const tokenEl = adminPage.getByTestId('one-time-token');
      await expect(tokenEl).toBeVisible();
      const issuedToken = (await tokenEl.textContent())?.trim() ?? '';
      expect(issuedToken.length).toBeGreaterThan(10);
      await expect(adminPage.locator('svg.qr-frame path')).toBeVisible();

      await adminPage.getByRole('button', { name: '完成' }).click();
      await expect(adminPage.getByTestId('one-time-token')).toHaveCount(0);

      // Guest connects via ?token=<newToken>
      await guestPage.goto(`/?token=${encodeURIComponent(issuedToken)}`);
      await expect
        .poll(() => new URL(guestPage.url()).searchParams.get('token'))
        .toBeNull();
      await expect(guestPage.locator('.app-shell')).toHaveAttribute('data-conn', 'connected');

      // Non-admin visiting /settings stays logged in and sees NO pairing section
      await guestPage.goto('/settings');
      await expect(guestPage.locator('h1')).toHaveText('设置');
      await expect(guestPage.getByText('已配对的设备')).toHaveCount(0);

      // Admin revokes with two-step confirm stating disconnect behavior
      await adminPage.locator('.token-item').filter({hasText:'E2E平板'}).first().click();
      await adminPage.getByText('停用这台设备').click();
      await expect(adminPage.getByRole('alertdialog')).toContainText(
        '停用后立即断开，不能恢复。',
      );
      await adminPage.getByRole('button', { name: '确认停用' }).click();
      await expect(adminPage.locator('.token-list')).toContainText('已停用');

      await guestPage.waitForURL((url) => url.pathname === '/login');
    } finally {
      await adminCtx.close();
      await guestCtx.close();
    }
  });

  test('Device room move syncs across browsers and restores default room', async ({
    browser,
    request,
  }) => {
    const [roomsRes, devRes] = await Promise.all([
      request.get(`${BACKEND_URL}/api/rooms`, {
        headers: { Authorization: `Bearer ${DEV_TOKEN}` },
      }),
      request.get(`${BACKEND_URL}/api/devices`, {
        headers: { Authorization: `Bearer ${DEV_TOKEN}` },
      }),
    ]);
    const rooms = (await roomsRes.json()) as Array<{ id: string; name: string }>;
    const devs = Object.values(
      (await devRes.json()) as Record<string, { alias: string; name: string; room: string; type: string }>,
    );
    const target = devs.find((d) => d.type === 'light') ?? devs[0];
    expect(target).toBeTruthy();
    const destRoom = rooms.find((r) => r.id !== target!.room);
    const originRoom = rooms.find((r) => r.id === target!.room);
    expect(destRoom).toBeTruthy();
    expect(originRoom).toBeTruthy();

    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    try {
      await pageA.goto(`/?token=${DEV_TOKEN}`);
      await pageB.goto(`/?token=${DEV_TOKEN}`);
      await pageA.goto(`/device/${encodeURIComponent(target!.alias)}`);
      await pageB.goto(`/room/${encodeURIComponent(destRoom!.id)}`);

      await expect(pageB.locator('.room-page')).not.toContainText(target!.name);

      // Browser A moves device to destRoom -> Browser B sees it in destRoom within 2s
      await pageA.locator('.detail-top [aria-label=更多]').click();
      await pageA.locator('#device-room-select').selectOption(destRoom!.id);
      const resetRoomBtn = pageA.locator('.meta-control[data-meta="room"] button.meta-reset-btn');
      await expect(resetRoomBtn).toHaveText(`恢复默认（${originRoom!.name}）`);
      await expect(pageB.locator('.room-page')).toContainText(target!.name, { timeout: 2000 });

      // Old room no longer lists the moved device
      await pageB.goto(`/room/${encodeURIComponent(originRoom!.id)}`);
      await expect(pageB.locator('.room-page')).not.toContainText(target!.name);

      // Click 恢复默认（<origin>） -> Browser B moves back within 2s
      await pageB.goto(`/room/${encodeURIComponent(destRoom!.id)}`);
      await expect(pageB.locator('.room-page')).toContainText(target!.name);
      await resetRoomBtn.click();
      await expect(resetRoomBtn).toHaveCount(0);
      await expect(pageB.locator('.room-page')).not.toContainText(target!.name, { timeout: 2000 });
    } finally {
      await request.put(`${BACKEND_URL}/api/devices/${encodeURIComponent(target!.alias)}/room`, {
        headers: { Authorization: `Bearer ${DEV_TOKEN}` },
        data: { room: null },
      });
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('Device display_as renders fan icon with light controls and syncs across browsers', async ({
    browser,
    request,
  }) => {
    const devRes = await request.get(`${BACKEND_URL}/api/devices`, {
      headers: { Authorization: `Bearer ${DEV_TOKEN}` },
    });
    const devs = Object.values(
      (await devRes.json()) as Record<string, { alias: string; name: string; type: string; on?: boolean }>,
    );
    const target = devs.find((d) => d.type === 'light');
    expect(target).toBeTruthy();

    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    try {
      await pageA.goto(`/?token=${DEV_TOKEN}`);
      await pageB.goto(`/?token=${DEV_TOKEN}`);
      await pageA.goto(`/device/${encodeURIComponent(target!.alias)}`);
      await pageB.goto(`/device/${encodeURIComponent(target!.alias)}`);

      await expect(pageA.locator('.detail-controls[data-type=light] .detail-main svg')).toBeVisible();
      await expect(pageB.locator('.detail-controls[data-type=light] .detail-main svg')).toBeVisible();

      // Switch display_as to fan -> both browsers show fan icon, hide light model selector & fake fan speed controls
      const more = pageA.locator('.detail-top [aria-label=更多]');
      await more.click();
      await pageA.locator('#device-display-select').selectOption('fan');
      await expect(pageA.locator('#device-display-select')).toHaveValue('fan');
      await pageA.keyboard.press('Escape');
      await expect(pageA.locator('.detail-controls[data-type=fan] .detail-main svg')).toBeVisible();
      await expect(pageB.locator('.detail-controls[data-type=fan] .detail-main svg')).toBeVisible({ timeout: 2000 });
      await expect(pageA.locator('.detail-controls[data-type=light] .detail-main svg')).toHaveCount(0);
      await expect(pageB.locator('.detail-controls[data-type=light] .detail-main svg')).toHaveCount(0);
      await expect(pageA.getByRole('button', { name: '更换灯具模型' })).toHaveCount(0);
      await expect(pageA.locator('.detail-controls [aria-label=风速档位]')).toHaveCount(0);

      // Power toggle continues to work while displayed as fan and syncs across browsers
      const powerBtnA = pageA.locator('.detail-controls :is(.power, .big-switch)');
      const powerBtnB = pageB.locator('.detail-controls :is(.power, .big-switch)');
      const state = await powerBtnA.getAttribute('role') === 'switch' ? 'aria-checked' : 'aria-pressed';
      const wasPressed = (await powerBtnA.getAttribute(state)) === 'true';
      await powerBtnA.click();
      await expect(powerBtnA).toHaveAttribute(state, wasPressed ? 'false' : 'true');
      await expect(powerBtnB).toHaveAttribute(state, wasPressed ? 'false' : 'true', {
        timeout: 2000,
      });

      // Restore original power state
      await powerBtnA.click();
      await expect(powerBtnA).toHaveAttribute(state, wasPressed ? 'true' : 'false');

      // Restore default display -> returns to light icon on both browsers
      await more.click();
      const resetDisplayBtn = pageA.locator('.meta-control[data-meta="display"] button.meta-reset-btn');
      await expect(resetDisplayBtn).toHaveText('恢复默认');
      await resetDisplayBtn.click();
      await expect(pageA.locator('.detail-controls[data-type=light] .detail-main svg')).toBeVisible();
      await expect(pageB.locator('.detail-controls[data-type=light] .detail-main svg')).toBeVisible({ timeout: 2000 });
      await expect(resetDisplayBtn).toHaveCount(0);
    } finally {
      await request.put(`${BACKEND_URL}/api/devices/${encodeURIComponent(target!.alias)}/display`, {
        headers: { Authorization: `Bearer ${DEV_TOKEN}` },
        data: { display_as: null },
      });
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('Scene auto-trigger syncs 自动 badge across browsers and preserves auto on rename-only save', async ({
    browser,
    request,
  }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    let createdSceneId: string | null = null;

    try {
      await pageA.goto(`/?token=${DEV_TOKEN}`);
      await pageB.goto(`/?token=${DEV_TOKEN}`);
      await pageA.goto('/scenes');
      await pageB.goto('/scenes');

      // Browser A creates a scene with auto trigger: outdoor.backyard_motion = false (无人) for 10 minutes
      await pageA.getByRole('button', { name: '新建场景' }).click();
      await pageA.locator('#scene-name-input').fill('离开房间自动关灯');

      await pageA.getByRole('switch', { name: '启用自动执行' }).click();
      await pageA.locator('#scene-auto-trig-0-device').selectOption('outdoor.backyard_motion');
      await pageA.locator('#scene-auto-trig-0-to').selectOption('__bool_false__');
      await pageA.locator('#scene-auto-trig-0-for').fill('10');
      await pageA.getByRole('button', { name: '创建', exact: true }).click();

      // Browser A and Browser B both display the scene with 自动 badge & summary within 1-2s
      const cardA = pageA.locator('.scenes-page .tile', { hasText: '离开房间自动关灯' });
      const cardB = pageB.locator('.scenes-page .tile', { hasText: '离开房间自动关灯' });
      await expect(cardA).toBeVisible();
      await expect(cardB).toBeVisible({ timeout: 2000 });
      await expect(cardB.getByRole('img', { name: '自动执行' })).toBeVisible();
      await cardB.locator('.tile-open-btn').click();
      await expect(pageB.getByRole('dialog')).toContainText('10 分钟');

      // Verify auto rules NEVER appear on /automations
      await pageB.goto('/automations');
      await expect(pageB.locator('h1')).toHaveText('自动化');
      await expect(pageB.locator('.automations-page')).not.toContainText('离开房间自动关灯');
      await pageB.goto('/scenes');

      const scenesResp = (await (
        await request.get(`${BACKEND_URL}/api/scenes`, {
          headers: { Authorization: `Bearer ${DEV_TOKEN}` },
        })
      ).json()) as Array<{
        id: string;
        name: string;
        auto?: { enabled: boolean; triggers: Array<{ for_minutes?: number }> } | null;
      }>;
      const created = scenesResp.find((s) => s.name === '离开房间自动关灯');
      expect(created?.auto?.enabled).toBe(true);
      expect(created?.auto?.triggers[0]?.for_minutes).toBe(10);
      createdSceneId = created?.id ?? null;

      // Browser A edits ONLY the scene name -> auto config must stay intact
      await cardA.locator('.tile-open-btn').click();
      await pageA.getByRole('button', { name: '编辑场景' }).click();
      await pageA.locator('#scene-name-input').fill('离开房间自动关灯2');
      await pageA.getByRole('button', { name: '保存', exact: true }).click();

      const renamedCardB = pageB.locator('.scenes-page .tile', { hasText: '离开房间自动关灯2' });
      await expect(renamedCardB).toBeVisible({ timeout: 2000 });
      await expect(renamedCardB.getByRole('img', { name: '自动执行' })).toBeVisible();

      const afterRenameResp = (await (
        await request.get(`${BACKEND_URL}/api/scenes`, {
          headers: { Authorization: `Bearer ${DEV_TOKEN}` },
        })
      ).json()) as Array<{ id: string; auto?: { enabled: boolean } | null }>;
      const updated = afterRenameResp.find((s) => s.id === createdSceneId);
      expect(updated?.auto?.enabled).toBe(true);
    } finally {
      if (createdSceneId) {
        await request.delete(`${BACKEND_URL}/api/scenes/${encodeURIComponent(createdSceneId)}`, {
          headers: { Authorization: `Bearer ${DEV_TOKEN}` },
        });
      }
      await ctxA.close();
      await ctxB.close();
    }
  });
});
