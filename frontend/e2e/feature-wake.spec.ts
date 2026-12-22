import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';

const headers = { Authorization: 'Bearer dev-token' };
const toggle = (page: Page) => page.getByRole('switch', { name: '唤醒词（仅本机）' });
const listening = (page: Page) => page.locator('.wake-indicator').filter({ hasText: '正在聆听唤醒词' });

type TestMic = { attempts: number; tracks: MediaStreamTrack[] };
type TestWindow = Window & { mic: TestMic };
async function mic(page: Page) {
  return page.evaluate(() => {
    const { attempts, tracks } = (window as unknown as TestWindow).mic;
    return { attempts, live: tracks.filter(t => t.readyState === 'live').length };
  });
}

async function prepare(page: Page, opts: { configured?: boolean; deny?: boolean; available?: boolean } = {}) {
  const status = {
    enabled: true, name: '管家', daily_limit: 100, requests_today: 0, speaker_playback: false,
    wakeword_enabled: opts.configured !== false, live_quota_available: true,
  };
  await page.route('**/api/assistant/status', route => route.fulfill({ json: status }));
  await page.route('**/api/assistant/pending', route => route.fulfill({ json: [] }));
  await page.addInitScript(deny => {
    const mic: TestMic = { attempts: 0, tracks: [] };
    (window as unknown as TestWindow).mic = mic;
    navigator.mediaDevices.getUserMedia = async () => {
      mic.attempts++;
      if (deny) throw new DOMException('denied', 'NotAllowedError');
      const context = new AudioContext();
      const osc = context.createOscillator();
      const dest = context.createMediaStreamDestination();
      osc.connect(dest);
      osc.start();
      const track = dest.stream.getAudioTracks()[0]!;
      const stop = track.stop.bind(track);
      track.stop = () => {
        stop();
        void context.close();
      };
      mic.tracks.push(track);
      return dest.stream;
    };
  }, Boolean(opts.deny));

  const wake: WebSocketRoute[] = [];
  const live: WebSocketRoute[] = [];
  const control: string[] = [];
  const wakeBytes: number[] = [];
  const liveBytes: number[] = [];
  await page.routeWebSocket('**/ws/assistant/wake*', socket => {
    wake.push(socket);
    socket.onMessage(frame => {
      if (typeof frame !== 'string') { wakeBytes.push(frame.length); return; }
      const json = JSON.parse(frame);
      control.push(json.type);
      if (json.type === 'hello') {
        socket.send(JSON.stringify({ type: 'status', wakeword: opts.available === false ? 'unavailable' : 'ok' }));
      }
    });
  });
  await page.routeWebSocket('**/ws/assistant/live*', socket => {
    live.push(socket);
    socket.onMessage(frame => {
      if (typeof frame !== 'string') { liveBytes.push(frame.length); return; }
      if (JSON.parse(frame).type === 'start') {
        socket.send(JSON.stringify({ type: 'ready', model: 'demo', conversation_id: 'fake' }));
      }
    });
  });
  return { wake, live, control, wakeBytes, liveBytes, status };
}

async function enable(page: Page) {
  await toggle(page).click();
  const consent = page.getByRole('alertdialog');
  await expect(consent).toContainText('家中 NAS');
  await expect(consent).toContainText('Gemini');
  expect(await mic(page)).toEqual({ attempts: 0, live: 0 });
  await consent.getByRole('button', { name: '开启唤醒词' }).click();
}

async function visible(page: Page, show: boolean) {
  await page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, show ? 'visible' : 'hidden');
}

test('only an opted-in device shares one real Web Audio stream between wake and Live', async ({ page }, info) => {
  const { wake, live, control, wakeBytes, liveBytes } = await prepare(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/settings?token=dev-token');
  await expect(toggle(page)).not.toBeChecked();
  await toggle(page).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '取消' }).click();
  await expect(toggle(page)).not.toBeChecked();
  expect(wake).toHaveLength(0);
  await enable(page);
  await expect(listening(page)).toBeVisible();
  await expect.poll(() => wakeBytes.length).toBeGreaterThan(1);
  expect(wakeBytes[0]).toBe(1280);
  expect(live).toHaveLength(0);
  await toggle(page).evaluate(el => el.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: info.outputPath('wake-phone.png') });
  wake[0]!.send('{"type":"wake"}');
  wake[0]!.send('{"type":"wake"}');
  await expect(page.locator('.live-bar')).toHaveAttribute('data-state', 'listening');
  await expect.poll(() => liveBytes.length).toBeGreaterThan(1);
  const paused = wakeBytes.length;
  expect(control).toEqual(['hello', 'pause']);
  expect(live).toHaveLength(1);
  expect(await mic(page)).toEqual({ attempts: 1, live: 1 });
  live[0]!.send('{"type":"ended","reason":"farewell"}');
  await expect(listening(page)).toBeVisible();
  await expect.poll(() => wakeBytes.length).toBeGreaterThan(paused);
  expect(control.at(-1)).toBe('resume');
  expect(await mic(page)).toEqual({ attempts: 1, live: 1 });
  await visible(page, false);
  await expect.poll(() => control.at(-1)).toBe('pause');
  expect((await mic(page)).live).toBe(0);
  await visible(page, true);
  await expect(listening(page)).toBeVisible();
  await expect.poll(() => control.at(-1)).toBe('resume');
  expect(await mic(page)).toEqual({ attempts: 2, live: 1 });
  await toggle(page).click();
  await expect(toggle(page)).not.toBeChecked();
  expect((await mic(page)).live).toBe(0);
  await page.reload();
  await expect(toggle(page)).not.toBeChecked();
  expect((await mic(page)).attempts).toBe(0);
});

test('unconfigured and denied microphones never loop through permission prompts', async ({ page }) => {
  const { status, wake } = await prepare(page, { configured: false, deny: true });
  await page.goto('/settings?token=dev-token');
  await expect(page.getByText('后端未启用唤醒词')).toBeVisible();
  await expect(toggle(page)).toHaveCount(0);
  expect(wake).toHaveLength(0);
  status.wakeword_enabled = true;
  await page.reload();
  await enable(page);
  await expect(page.getByRole('alert').filter({ hasText: '麦克风权限被拒绝' })).toBeVisible();
  await expect(toggle(page)).not.toBeChecked();
  await visible(page, false);
  await visible(page, true);
  expect(await mic(page)).toEqual({ attempts: 1, live: 0 });
  await page.reload();
  await expect(toggle(page)).not.toBeChecked();
  expect((await mic(page)).attempts).toBe(0);
});

test('NAS outage releases audio, transport reconnects and revoking the pairing stops capture', async ({ page, request }) => {
  const res = await request.post('/api/tokens', { headers, data: { name: '唤醒词验收' } });
  const { token, id } = await res.json();
  const opts = { available: false };
  const { wake } = await prepare(page, opts);
  try {
    await page.goto('/settings?token=' + token);
    await enable(page);
    await expect(page.locator('.wake-indicator')).toContainText('暂不可用');
    expect((await mic(page)).attempts).toBe(0);
    opts.available = true;
    await wake[0]!.close();
    await expect(listening(page)).toBeVisible();
    expect(wake).toHaveLength(2);
    wake[1]!.send('{"type":"status","wakeword":"unavailable"}');
    await expect(page.locator('.wake-indicator')).toContainText('暂不可用');
    expect((await mic(page)).live).toBe(0);
    wake[1]!.send('{"type":"status","wakeword":"ok"}');
    await expect(listening(page)).toBeVisible();
    await request.delete('/api/tokens/' + id, { headers });
    await expect(page).toHaveURL(/\/login/);
    expect((await mic(page)).live).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem('ha_wake_word_enabled'))).toBeNull();
  } finally {
    await request.delete('/api/tokens/' + id, { headers });
  }
});

test('night screensaver discloses listening, wakes once and stops at quota', async ({ page }, info) => {
  const { wake, live, status } = await prepare(page);
  await page.goto('/settings?token=dev-token');
  await enable(page);
  await expect(listening(page)).toBeVisible();
  await page.clock.install({ time: new Date(2026, 11, 21, 23, 0) });
  await page.goto('/?kiosk=1&room=living_room');
  await expect(page.locator('.kiosk-v2 .wake-indicator')).toContainText('正在聆听唤醒词');
  await page.screenshot({ path: info.outputPath('wake-kiosk.png') });
  await expect(page.locator('.kiosk-assistant-btn')).toBeInViewport({ ratio: 1 });
  for (let n = 0; n < 6; n++) {
    await page.clock.fastForward(21_000);
    await page.waitForTimeout(60);
  }
  await expect(page.locator('.kiosk-screensaver .wake-indicator')).toContainText('正在聆听唤醒词');
  await page.screenshot({ path: info.outputPath('wake-night.png') });
  wake.at(-1)!.send('{"type":"wake"}');
  await expect(page.locator('.kiosk-screensaver')).toHaveCount(0);
  await expect(page.locator('.live-bar')).toHaveAttribute('data-state', 'listening');
  status.live_quota_available = false;
  live[0]!.send('{"type":"ended","reason":"quota"}');
  await expect(page.locator('.live-bar')).toContainText('用完');
  await page.getByRole('button', { name: '关闭对话' }).click();
  await expect(page.locator('.kiosk-v2 .wake-indicator')).toContainText('额度已用完');
  expect((await mic(page)).live).toBe(0);
  await expect(page.locator('.kiosk-edit-btn')).toBeEnabled();
});
