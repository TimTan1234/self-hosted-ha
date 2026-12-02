import { expect, test, type APIRequestContext } from '@playwright/test';

const BACKEND_URL = 'http://127.0.0.1:8001';
const FAKE_HA_URL = 'http://127.0.0.1:8125';
const DEV_TOKEN = 'dev-token';

interface ApiDevice {
  alias: string;
  name: string;
  room: string;
  type: string;
  favorite: boolean;
  actions: string[];
  available: boolean;
  on?: boolean;
  brightness?: number | null;
  position?: number | null;
}

interface ApiScene {
  id: string;
  name: string;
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

async function getScenes(request: APIRequestContext): Promise<ApiScene[]> {
  const res = await request.get(`${BACKEND_URL}/api/scenes`, {
    headers: { Authorization: `Bearer ${DEV_TOKEN}` },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as ApiScene[];
}

test.describe('Smart Home M3 E2E Smoke & Resilience', () => {
  test.beforeEach(async ({ request }) => {
    await request.post(`${FAKE_HA_URL}/_dev/clear_failures`);
    await request.post(`${FAKE_HA_URL}/_dev/accepting?enabled=1`);
  });

  test.afterEach(async ({ request }) => {
    await request.post(`${FAKE_HA_URL}/_dev/clear_failures`);
    await request.post(`${FAKE_HA_URL}/_dev/accepting?enabled=1`);
  });

  test('login -> home -> toggle light -> detail brightness -> scene -> activity log', async ({
    page,
    request,
  }) => {
    await page.goto('/login');

    const input = page.getByRole('textbox', { name: '访问令牌' });
    await input.fill('invalid-token-123');
    await page.getByRole('button', { name: '连接家庭中枢' }).click();
    await expect(page.getByRole('alert')).toContainText('访问令牌无效');

    await input.fill(DEV_TOKEN);
    await page.getByRole('button', { name: '连接家庭中枢' }).click();
    await page.waitForURL('/');
    await expect(page.locator('.conn-pill:visible, .rail-status:visible').first()).toContainText(
      '已连接',
    );

    const devicesMap = await getDevices(request);
    const devices = Object.values(devicesMap);
    const favLight = devices.find(
      (d) => d.type === 'light' && d.favorite && d.actions.includes('set_brightness'),
    );
    expect(favLight).toBeTruthy();

    const powerBtn = page.getByRole('button', {
      name: new RegExp(`^(开启|关闭)${escapeRegExp(favLight!.name)}$`),
    });
    await expect(powerBtn).toBeVisible();

    const beforePressed = await powerBtn.getAttribute('aria-pressed');
    const expectedAfter = beforePressed === 'true' ? 'false' : 'true';
    await powerBtn.click();
    await expect(powerBtn).toHaveAttribute('aria-pressed', expectedAfter);

    // Ensure the light is ON so detail page slider & stage can settle to a deterministic brightness
    if (expectedAfter === 'false') {
      await powerBtn.click();
      await expect(powerBtn).toHaveAttribute('aria-pressed', 'true');
    }

    // Open device secondary detail page via card body hit area (Mi Home logic)
    await page
      .getByRole('button', {
        name: new RegExp(`^${escapeRegExp(favLight!.name)}，.*进入控制详情$`),
      })
      .click();
    await page.waitForURL(`/device/${encodeURIComponent(favLight!.alias)}`);
    await expect(page.locator('.hw-stage-light svg')).toBeVisible();

    await page.getByRole('button', { name: '阅读 60%' }).click();
    await expect(page.locator('.hero-readout')).toContainText('60%');

    // Return home via back button and verify Energy mock dialog opens & closes
    await page.getByRole('button', { name: '返回' }).click();
    await page.waitForURL('/');
    await page.locator('.energy-card').click();
    await expect(page.getByRole('dialog')).toContainText('本周能耗明细');
    await page.getByRole('button', { name: '关闭窗口' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Verify cover without set_position omits position slider (capability gating)
    const noPosCover = devices.find(
      (d) => d.type === 'cover' && !d.actions.includes('set_position'),
    );
    if (noPosCover) {
      await page.goto(`/device/${encodeURIComponent(noPosCover.alias)}`);
      await expect(page.locator('h1')).toContainText(noPosCover.name);
      await expect(page.getByText('开合度调节')).toHaveCount(0);
    }

    // Execute a scene via /scenes
    const scenes = await getScenes(request);
    expect(scenes.length).toBeGreaterThan(0);
    const targetScene = scenes[0]!;

    await page.goto('/scenes');
    await page.getByRole('button', { name: `执行场景 ${targetScene.name}`, exact: true }).click();
    await expect(page.locator('.toast-card').first()).toContainText('已执行');

    // Verify actions + scene run appear in Activity timeline
    await page.goto('/activity');
    await expect(page.locator('.entry-list')).toContainText(favLight!.name);
    await expect(page.locator('.entry-list')).toContainText(targetScene.name);
  });

  test('two browsers stay in sync and reflect FakeHA physical state changes', async ({
    browser,
    request,
  }) => {
    const devicesMap = await getDevices(request);
    const favSwitchOrLight = Object.values(devicesMap).find(
      (d) =>
        d.favorite &&
        (d.type === 'light' || d.type === 'switch') &&
        d.actions.includes('toggle'),
    );
    expect(favSwitchOrLight).toBeTruthy();

    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    try {
      await pageA.goto(`/?token=${DEV_TOKEN}`);
      await pageB.goto(`/?token=${DEV_TOKEN}`);

      await expect.poll(() => new URL(pageA.url()).searchParams.get('token')).toBeNull();
      await expect(pageA.locator('.conn-pill:visible, .rail-status:visible').first()).toContainText(
        '已连接',
      );
      await expect(pageB.locator('.conn-pill:visible, .rail-status:visible').first()).toContainText(
        '已连接',
      );

      const btnPattern = new RegExp(`^(开启|关闭)${escapeRegExp(favSwitchOrLight!.name)}$`);
      const btnA = pageA.getByRole('button', { name: btnPattern });
      const btnB = pageB.getByRole('button', { name: btnPattern });

      const initialA = await btnA.getAttribute('aria-pressed');
      const toggled = initialA === 'true' ? 'false' : 'true';
      await btnA.click();

      await expect(btnA).toHaveAttribute('aria-pressed', toggled);
      await expect(btnB).toHaveAttribute('aria-pressed', toggled);

      // Simulate physical hardware state change on FakeHA directly
      const statesRes = await request.get(`${FAKE_HA_URL}/_dev/states`);
      const rawStates = (await statesRes.json()) as Array<{
        entity_id: string;
        state: string;
        attributes: Record<string, unknown>;
      }>;

      const candidateState = rawStates.find(
        (s) => s.entity_id.startsWith('light.') || s.entity_id.startsWith('switch.'),
      );
      expect(candidateState).toBeTruthy();

      const beforeSnapshot = await getDevices(request);
      const nextRawState = candidateState!.state === 'on' ? 'off' : 'on';
      await request.post(
        `${FAKE_HA_URL}/_dev/set_state?entity_id=${encodeURIComponent(candidateState!.entity_id)}&state=${nextRawState}`,
      );

      let changedDevice: ApiDevice | undefined;
      await expect
        .poll(async () => {
          const after = await getDevices(request);
          changedDevice = Object.values(after).find(
            (d) =>
              (d.type === 'light' || d.type === 'switch') &&
              beforeSnapshot[d.alias] &&
              d.on !== beforeSnapshot[d.alias]!.on,
          );
          return Boolean(changedDevice);
        })
        .toBe(true);

      await pageA.goto(`/room/${encodeURIComponent(changedDevice!.room)}`);
      await pageB.goto(`/room/${encodeURIComponent(changedDevice!.room)}`);

      const physBtnPattern = new RegExp(`^(开启|关闭)${escapeRegExp(changedDevice!.name)}$`);
      const expectedBool = String(Boolean(changedDevice!.on));
      await expect(pageA.getByRole('button', { name: physBtnPattern })).toHaveAttribute(
        'aria-pressed',
        expectedBool,
      );
      await expect(pageB.getByRole('button', { name: physBtnPattern })).toHaveAttribute(
        'aria-pressed',
        expectedBool,
      );
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });

  test('rolls back on failure and disables/recovers seamlessly across HA outage', async ({
    page,
    request,
  }) => {
    const devicesMap = await getDevices(request);
    const targetDev = Object.values(devicesMap).find(
      (d) => d.favorite && (d.type === 'light' || d.type === 'switch'),
    );
    expect(targetDev).toBeTruthy();

    await page.goto(`/?token=${DEV_TOKEN}`);
    await expect(page.locator('.conn-pill:visible, .rail-status:visible').first()).toContainText(
      '已连接',
    );

    const powerBtn = page.getByRole('button', {
      name: new RegExp(`^(开启|关闭)${escapeRegExp(targetDev!.name)}$`),
    });
    const beforePressed = await powerBtn.getAttribute('aria-pressed');

    // Trigger next HA call failure -> UI must roll back to original state & show error toast
    await request.post(`${FAKE_HA_URL}/_dev/fail_next_call?message=demo%20failure&times=1`);
    await powerBtn.click();

    await expect(page.locator('.toast-card').first()).toContainText('设备执行失败');
    await expect(powerBtn).toHaveAttribute('aria-pressed', beforePressed ?? 'false');

    // Drop HA websocket and refuse reconnects -> UI must show 中枢离线 and disable controls
    await request.post(`${FAKE_HA_URL}/_dev/accepting?enabled=0`);
    await request.post(`${FAKE_HA_URL}/_dev/drop`);

    await expect(page.locator('.system-banner')).toContainText('中枢离线');
    await expect(powerBtn).toBeDisabled();

    // Re-allow HA handshakes -> backend reconnects and UI recovers automatically without reload
    await request.post(`${FAKE_HA_URL}/_dev/accepting?enabled=1`);
    await expect(page.locator('.conn-pill:visible, .rail-status:visible').first()).toContainText(
      '已连接',
      { timeout: 15_000 },
    );
    await expect(powerBtn).toBeEnabled({ timeout: 15_000 });
  });
});
