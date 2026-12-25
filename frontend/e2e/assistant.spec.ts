import { spawn, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import { createServer } from 'node:net';
import { expect, test } from '@playwright/test';

const DEV_TOKEN = 'dev-token';
const SCREENSHOT_DIR = decodeURIComponent(new URL('../screenshots', import.meta.url).pathname);

const MOCK_LIVE_PY = `
import asyncio, base64, json, sys, uvicorn
from contextlib import asynccontextmanager
sys.path.insert(0, "../backend/tests")
from fake_wyoming import FakeWyoming
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocketDisconnect

state = {"handshakes": 0, "audio_frames": 0, "audio_bytes": 0, "texts": [], "tool_responses": []}
active_ws = None
detector = FakeWyoming()

@asynccontextmanager
async def lifespan(_app):
    await detector.start()
    try:
        yield
    finally:
        await detector.stop()

async def ws_live(ws):
    global active_ws
    await ws.accept()
    state["handshakes"] += 1
    active_ws = ws
    try:
        await asyncio.wait_for(ws.receive_text(), 5.0)
        await ws.send_text(json.dumps({"setupComplete": {}}))
        while True:
            raw = await ws.receive_text()
            msg = json.loads(raw)
            ri = msg.get("realtimeInput") or {}
            if "audio" in ri:
                b = base64.b64decode(ri["audio"]["data"])
                state["audio_frames"] += 1
                state["audio_bytes"] += len(b)
            if "text" in ri:
                state["texts"].append(ri["text"])
            tr = msg.get("toolResponse") or {}
            for r in tr.get("functionResponses") or []:
                state["tool_responses"].append(r)
    except WebSocketDisconnect:
        pass
    finally:
        if active_ws is ws:
            active_ws = None

async def get_stats(_req):
    listening = [len(c.audio_bytes()) for c in detector.conns if not c.closed.is_set()]
    return JSONResponse({**state, "connected": active_ws is not None,
                         "wake_uri": detector.uri, "wake_streams": listening})

async def detect(_req):
    await detector.send_detection("hey_jarvis")
    return JSONResponse({"ok": True})

async def post_send(req):
    if active_ws is None:
        return JSONResponse({"ok": False, "error": "no active ws"}, status_code=409)
    body = await req.json()
    if body.get("__close"):
        await active_ws.close(int(body.get("code", 1011)))
        return JSONResponse({"ok": True})
    await active_ws.send_text(json.dumps(body))
    return JSONResponse({"ok": True})

app = Starlette(lifespan=lifespan, routes=[
    Route("/_mock/detect", detect, methods=["POST"]),
    Route("/_mock/stats", get_stats, methods=["GET"]),
    Route("/_mock/send", post_send, methods=["POST"]),
    WebSocketRoute("/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent", ws_live),
])
uvicorn.run(app, host="127.0.0.1", port=int(sys.argv[1]), log_level="warning")
`;

function makePcm24kToneBase64(durationMs: number): string {
  const sampleCount = Math.floor((24000 * durationMs) / 1000);
  const buf = Buffer.alloc(sampleCount * 2);
  for (let i = 0; i < sampleCount; i += 1) {
    const val = Math.round(Math.sin((2 * Math.PI * 330 * i) / 24000) * 8000);
    buf.writeInt16LE(val, i * 2);
  }
  return buf.toString('base64');
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForUrl(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastErr)}`);
}

async function stopProc(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null) return;
  proc.kill('SIGTERM');
  await Promise.race([
    new Promise<void>((resolve) => proc.once('exit', () => resolve())),
    new Promise<void>((resolve) => setTimeout(resolve, 3000)),
  ]);
  if (proc.exitCode === null) {
    proc.kill('SIGKILL');
  }
}

function fc(name: string, args: Record<string, unknown>) {
  return {
    status: 200,
    body: {
      candidates: [
        { content: { role: 'model', parts: [{ functionCall: { name, args } }] } },
      ],
    },
  };
}

function txt(text: string) {
  return {
    status: 200,
    body: {
      candidates: [{ content: { role: 'model', parts: [{ text }] } }],
    },
  };
}

test.describe('§13.13 AI Assistant (Gemini)', () => {
  test('hides AI entry points cleanly without errors when GEMINI_API_KEY is unset', async ({
    page,
    request,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await page.goto(`/?token=${DEV_TOKEN}`);
    await expect(page.locator('.app-shell')).toHaveAttribute('data-conn', 'connected');

    const statusRes = await request.get('http://127.0.0.1:8001/api/assistant/status', {
      headers: { Authorization: `Bearer ${DEV_TOKEN}` },
    });
    expect(statusRes.ok()).toBe(true);
    const statusJson = (await statusRes.json()) as { enabled: boolean };
    expect(statusJson.enabled).toBe(false);

    await expect(page.locator('.assistant-button')).toHaveCount(0);

    await page.goto('/automations');
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await expect(page.getByRole('button', { name: '让 AI 找找习惯' })).toHaveCount(0);
    await expect(page.locator('.suggestion-card')).toHaveCount(0);

    await page.goto('/settings');
    await expect(page.getByText('AI 管家',{exact:true})).toHaveCount(0);

    await page.goto('/?kiosk=1&room=living_room');
    await expect(page.locator('.kiosk-v2')).toBeVisible();
    await expect(page.locator('.kiosk-v2 .assistant-button')).toHaveCount(0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('runs text chat control, 2-browser pending WS confirm, error codes, and AI suggestions -> SceneEditor', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    const geminiQueue: Array<{ status: number; body: unknown }> = [];
    const geminiServer = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => {
        const next = geminiQueue.shift() ?? txt('默认回复');
        res.writeHead(next.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(next.body));
      });
    });

    await new Promise<void>((resolve) => geminiServer.listen(0, '127.0.0.1', resolve));
    const addr = geminiServer.address();
    const mockGeminiPort = typeof addr === 'object' && addr ? addr.port : 0;

    const backendPort = await getFreePort();
    const haPort = await getFreePort();
    const chargerPort = await getFreePort();
    const vitePort = await getFreePort();

    let devProc: ChildProcess | null = null;
    let viteProc: ChildProcess | null = null;

    const ctxA = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    });
    const ctxB = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    });

    try {
      devProc = spawn(
        '../backend/.venv/bin/python',
        [
          '../backend/tests/dev_stack.py',
          '--port',
          String(backendPort),
          '--ha-port',
          String(haPort),
          '--charger-port',
          String(chargerPort),
          '--memory-db',
          '--no-simulate',
        ],
        {
          cwd: new URL('../', import.meta.url),
          env: {
            ...process.env,
            GEMINI_API_KEY: 'test-key-e2e',
            GEMINI_BASE_URL: `http://127.0.0.1:${mockGeminiPort}`,
          },
          stdio: 'pipe',
        },
      );
      await waitForUrl(`http://127.0.0.1:${backendPort}/health`, 25_000);

      viteProc = spawn(
        'node',
        [
          './node_modules/vite/bin/vite.js',
          '--host',
          '127.0.0.1',
          '--port',
          String(vitePort),
          '--strictPort',
        ],
        {
          cwd: new URL('../', import.meta.url),
          env: {
            ...process.env,
            VITE_API_PROXY: `http://127.0.0.1:${backendPort}`,
            VITE_WS_PROXY: `ws://127.0.0.1:${backendPort}`,
          },
          stdio: 'pipe',
        },
      );
      await waitForUrl(`http://127.0.0.1:${vitePort}/login`, 25_000);

      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();

      await pageA.addInitScript(() => window.localStorage.setItem('ha_theme', 'dark'));
      await pageB.addInitScript(() => window.localStorage.setItem('ha_theme', 'light'));

      await pageA.goto(`http://127.0.0.1:${vitePort}/?token=${DEV_TOKEN}`);
      await pageB.goto(`http://127.0.0.1:${vitePort}/?token=${DEV_TOKEN}`);

      await expect(pageA.locator('.assistant-button')).toBeVisible();
      await expect(pageB.locator('.assistant-button')).toBeVisible();

      // 1. Direct text chat -> turn_on bedroom.bed_light
      geminiQueue.push(
        fc('control_device', { alias: 'bedroom.bed_light', action: 'turn_on', params: {} }),
        txt('已为您打开床头灯。'),
      );

      await pageA.locator('.assistant-button').click();
      await expect(pageA.locator('.chat-sheet')).toBeVisible();
      const starter = pageA.locator('.starter-chip').last();
      await expect(starter).toBeVisible();
      if (process.env.HA_UI_PREVIEW) await pageA.screenshot({ path: 'screenshots/assistant-start.png' });
      await starter.click();
      await expect(pageA.locator('#assistant-text-input')).toHaveValue('列出所有场景');
      await expect(pageA.locator('.msg-bubble')).toHaveCount(0);
      await pageA.locator('#assistant-text-input').fill('自定义草稿');
      await expect(starter).toBeDisabled();
      await pageA.locator('#assistant-text-input').fill('打开床头灯');
      await pageA.getByRole('button', { name: '发送文字指令' }).click();

      await expect(pageA.locator('.chat-messages')).toContainText('已为您打开床头灯。');
      await expect(pageA.locator('.action-tag')).toContainText('床头灯 开启');

      const bedLightRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/devices/bedroom.bed_light`,
        { headers: { Authorization: `Bearer ${DEV_TOKEN}` } },
      );
      const bedLight = (await bedLightRes.json()) as { on: boolean };
      expect(bedLight.on).toBe(true);

      // 2. Switch pending action -> appears in Page A chat AND Page B Home top pending strip
      geminiQueue.push(
        fc('control_device', { alias: 'living_room.decor_lights', action: 'turn_off', params: {} }),
        txt('关闭装饰灯已提交，等你确认。'),
      );

      await pageA.locator('#assistant-text-input').fill('关闭装饰灯');
      await pageA.getByRole('button', { name: '发送文字指令' }).click();

      await expect(pageA.locator('.inline-pending-list .pending-card')).toBeVisible();
      await expect(pageB.locator('.pending-section .pending-card')).toBeVisible();
      await expect(pageB.locator('.pending-section .pending-summary')).toContainText('装饰灯');

      await pageA.screenshot({ path: `${SCREENSHOT_DIR}/assistant-chat-1280-dark.png` });

      // Page B confirms -> Page A updates via WS
      await pageB.locator('.pending-section .confirm-btn').click();
      await expect(pageB.locator('.pending-section')).toHaveCount(0);
      await expect(pageA.locator('.inline-pending-list .pending-card')).toHaveAttribute(
        'data-status',
        'confirmed',
      );

      const decorRes = await fetch(
        `http://127.0.0.1:${backendPort}/api/devices/living_room.decor_lights`,
        { headers: { Authorization: `Bearer ${DEV_TOKEN}` } },
      );
      const decor = (await decorRes.json()) as { on: boolean };
      expect(decor.on).toBe(false);

      // 3. Error feedback (two consecutive 429s trigger rate limit after Gemini retry)
      geminiQueue.push(
        { status: 429, body: { error: { code: 429, message: 'rate limit' } } },
        { status: 429, body: { error: { code: 429, message: 'rate limit' } } },
      );
      await pageA.locator('#assistant-text-input').fill('帮我看看耗电');
      await pageA.getByRole('button', { name: '发送文字指令' }).click();
      await expect(pageA.locator('.chat-error')).toContainText('AI 请求过于频繁');

      await pageA.getByRole('button', { name: '关闭对话' }).click();
      await expect(pageA.locator('.chat-sheet')).toHaveCount(0);

      // 4. Kiosk mode AI button visibility (shown in control mode, hidden in edit mode)
      await pageA.goto(`http://127.0.0.1:${vitePort}/?kiosk=1&room=living_room`);
      await expect(pageA.locator('.kiosk-v2 .assistant-button')).toHaveAccessibleName('打开管家');
      await pageA.locator('.ambient-clock').press('Enter');
      await expect(pageA.locator('.kiosk-v2 .assistant-button')).toHaveCount(0);

      // Recommendations require manual history. Assistant calls do not count.
      const history = await pageB.request.post(
        `http://127.0.0.1:${backendPort}/api/devices/bedroom.bed_light/actions/turn_off`,
        { headers: { Authorization: `Bearer ${DEV_TOKEN}` }, data: {} },
      );
      expect(history.ok()).toBe(true);

      // 5. Automations AI suggestions -> Refresh -> Accept -> redirects to SceneEditorSheet
      await pageB.goto(`http://127.0.0.1:${vitePort}/automations`);
      await pageB.getByRole('button', { name: '新建', exact: true }).click();
      await expect(pageB.getByRole('button', { name: '让 AI 找找习惯' })).toBeVisible();

      geminiQueue.push({
        status: 200,
        body: {
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    text: JSON.stringify({
                      suggestions: [
                        {
                          kind: 'scene',
                          title: '睡前一键关灯',
                          reason: '每晚睡前经常手动关闭卧室床头灯',
                          payload: {
                            name: '睡前一键关灯',
                            icon: 'mdi:sleep',
                            actions: [
                              { device: 'bedroom.bed_light', action: 'turn_off', params: {} },
                            ],
                          },
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        },
      });

      await pageB.getByRole('button', { name: '让 AI 找找习惯' }).click();
      await expect(pageB.locator('.suggestion-card')).toBeVisible();
      await expect(pageB.locator('.suggestion-card')).toContainText('睡前一键关灯');

      await pageB.screenshot({ path: `${SCREENSHOT_DIR}/assistant-suggestions-1280-light.png` });

      await pageB.locator('.suggestion-card').getByRole('button', { name: '采用' }).click();
      await pageB.waitForURL(/\/scenes/);
      await expect(pageB.getByRole('dialog', { name: '编辑场景' }).getByRole('heading', { name: '编辑场景' })).toBeVisible();
      await expect(pageB.locator('#scene-name-input')).toHaveValue('睡前一键关灯');

      // 6. Phone touch viewport (390x844, isMobile + hasTouch) -> @ui-sdk sheet presentation aligned edge-to-edge
      const ctxPhone = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        locale: 'zh-CN',
      });
      try {
        const phonePage = await ctxPhone.newPage();
        await phonePage.addInitScript(() => window.localStorage.setItem('ha_theme', 'light'));
        await phonePage.goto(`http://127.0.0.1:${vitePort}/?token=${DEV_TOKEN}`);
        await expect(phonePage.locator('.assistant-button')).toBeVisible();
        await phonePage.locator('.assistant-button').click();

        const sheet = phonePage.locator('.chat-sheet');
        await expect(sheet).toBeVisible();
        await expect(sheet).toHaveAttribute('data-side', 'bottom');
        await expect(phonePage.locator('.assistant-button')).toHaveCount(0);

        const chatBox = await sheet.boundingBox();
        expect(chatBox).not.toBeNull();
        expect(Math.abs(chatBox!.x - 8)).toBeLessThanOrEqual(1);
        expect(chatBox!.width + 16).toBeGreaterThanOrEqual(388);
        expect(chatBox!.x + chatBox!.width + 8).toBeLessThanOrEqual(391);
        expect(chatBox!.y).toBeGreaterThanOrEqual(60);

        await phonePage.screenshot({ path: `${SCREENSHOT_DIR}/assistant-chat-390-light.png` });

        await phonePage.getByRole('button', { name: '关闭对话' }).click();
        await expect(sheet).toHaveCount(0);

        // Verify the centered logout confirmation
        await phonePage.goto(`http://127.0.0.1:${vitePort}/settings`);
        await phonePage.getByRole('button', { name: '退出登录' }).click();
        const confirmDialog = phonePage.getByRole('alertdialog');
        await expect(confirmDialog).toBeVisible();
        await expect(confirmDialog).toContainText('退出登录？');
        await confirmDialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
        const confirmBox = await confirmDialog.boundingBox();
        expect(confirmBox).not.toBeNull();
        expect(Math.abs(confirmBox!.x + confirmBox!.width / 2 - 195)).toBeLessThanOrEqual(1);
        expect(Math.abs(confirmBox!.width - 390 * .92)).toBeLessThanOrEqual(1);
        expect(confirmBox!.x + confirmBox!.width).toBeLessThanOrEqual(391);
      } finally {
        await ctxPhone.close();
      }
    } finally {
      await ctxA.close();
      await ctxB.close();
      await stopProc(viteProc);
      await stopProc(devProc);
      await new Promise<void>((resolve) => geminiServer.close(() => resolve()));
    }
  });

  test('runs §13.14 Gemini Live voice streaming, barge-in interrupt, pending card, wake word & screensaver wakeup', async ({
    browser,
  }) => {
    test.setTimeout(90_000);

    const mockLivePort = await getFreePort();
    const backendPort = await getFreePort();
    const haPort = await getFreePort();
    const chargerPort = await getFreePort();
    const vitePort = await getFreePort();

    let mockLiveProc: ChildProcess | null = null;
    let devProc: ChildProcess | null = null;
    let viteProc: ChildProcess | null = null;

    const injectFakeMic = () => {
      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: {
          async query(desc: { name?: string }) {
            return { state: desc?.name === 'microphone' ? 'granted' : 'prompt', onchange: null };
          },
        },
      });
      const fakeGetUserMedia = async () => {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0.08;
        const dest = ctx.createMediaStreamDestination();
        osc.frequency.value = 220;
        osc.connect(gain);
        gain.connect(dest);
        osc.start();
        return dest.stream;
      };
      if (navigator.mediaDevices) {
        navigator.mediaDevices.getUserMedia = fakeGetUserMedia;
      } else {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: { getUserMedia: fakeGetUserMedia },
        });
      }
    };

    const ctxA = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
      permissions: ['microphone'],
    });
    const ctxB = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
      permissions: ['microphone'],
    });

    try {
      mockLiveProc = spawn('../backend/.venv/bin/python', ['-c', MOCK_LIVE_PY, String(mockLivePort)], {
        cwd: new URL('../', import.meta.url),
        stdio: 'pipe',
      });
      const mockRoot = `http://127.0.0.1:${mockLivePort}/_mock`;
      await waitForUrl(mockRoot + '/stats', 20_000);
      const { wake_uri } = await (await fetch(mockRoot + '/stats')).json();

      devProc = spawn(
        '../backend/.venv/bin/python',
        [
          '../backend/tests/dev_stack.py',
          '--port',
          String(backendPort),
          '--ha-port',
          String(haPort),
          '--charger-port',
          String(chargerPort),
          '--memory-db',
          '--no-simulate',
        ],
        {
          cwd: new URL('../', import.meta.url),
          env: {
            ...process.env,
            GEMINI_API_KEY: 'test-key-live',
            GEMINI_BASE_URL: `http://127.0.0.1:${mockLivePort}`,
            WAKEWORD_URI: wake_uri,
            GEMINI_LIVE_URL: `ws://127.0.0.1:${mockLivePort}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`,
            ALLOWED_ORIGINS: `http://127.0.0.1:${vitePort}`,
          },
          stdio: 'pipe',
        },
      );
      await waitForUrl(`http://127.0.0.1:${backendPort}/health`, 25_000);

      viteProc = spawn(
        'node',
        [
          './node_modules/vite/bin/vite.js',
          '--host',
          '127.0.0.1',
          '--port',
          String(vitePort),
          '--strictPort',
        ],
        {
          cwd: new URL('../', import.meta.url),
          env: {
            ...process.env,
            VITE_API_PROXY: `http://127.0.0.1:${backendPort}`,
            VITE_WS_PROXY: `ws://127.0.0.1:${backendPort}`,
          },
          stdio: 'pipe',
        },
      );
      await waitForUrl(`http://127.0.0.1:${vitePort}/login`, 25_000);

      const getMockStats = async () => {
        const res = await fetch(`http://127.0.0.1:${mockLivePort}/_mock/stats`);
        return (await res.json()) as {
          connected: boolean;
          handshakes: number;
          audio_frames: number;
          audio_bytes: number;
          wake_streams: number[];
          texts: string[];
          tool_responses: Array<{ id: string; name: string; response: unknown }>;
        };
      };

      const sendMockFrame = async (payload: unknown) => {
        const res = await fetch(`http://127.0.0.1:${mockLivePort}/_mock/send`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        expect(res.ok).toBe(true);
      };

      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();
      await pageA.addInitScript(injectFakeMic);
      await pageA.addInitScript(() => window.localStorage.setItem('ha_theme', 'dark'));
      await pageB.addInitScript(injectFakeMic);
      await pageB.addInitScript(() => window.localStorage.setItem('ha_theme', 'light'));

      await pageA.goto(`http://127.0.0.1:${vitePort}/?token=${DEV_TOKEN}`);
      await expect(pageA.locator('.assistant-button')).toBeVisible();

      // 1. Tap start Live -> connects, streams real AudioWorklet 16 kHz PCM frames
      await pageA.locator('.assistant-button').click();
      await expect(pageA.locator('.chat-sheet')).toBeVisible();
      await pageA.locator('.live-voice-btn').click();
      await expect(pageA.locator('.live-bar')).toHaveAttribute('data-state', 'listening');
      await expect.poll(async () => (await getMockStats()).audio_frames).toBeGreaterThanOrEqual(1);

      const clientId = await pageA.evaluate(() => window.localStorage.getItem('ha_assistant_client_id'));
      expect(clientId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);

      // 2. Partial user speech + direct tool execution (bedroom.bed_light) + audio speaking + barge-in interrupt
      await sendMockFrame({
        serverContent: { inputTranscription: { text: '打开' } },
      });
      await sendMockFrame({
        serverContent: { inputTranscription: { text: '床头灯' } },
      });
      await expect(pageA.locator('.chat-messages')).toContainText('打开床头灯');

      await sendMockFrame({
        toolCall: {
          functionCalls: [
            {
              id: 'call-1',
              name: 'control_device',
              args: { alias: 'bedroom.bed_light', action: 'turn_on', params: {} },
            },
          ],
        },
      });
      await expect.poll(async () => (await getMockStats()).tool_responses.length).toBe(1);
      await expect(pageA.locator('.action-tag')).toContainText('床头灯 开启');

      await sendMockFrame({
        serverContent: {
          outputTranscription: { text: '好的，已为您打开床头灯。' },
          modelTurn: {
            parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: makePcm24kToneBase64(1400) } }],
          },
        },
      });
      await expect(pageA.locator('.live-bar')).toHaveAttribute('data-state', 'speaking');

      // Interrupt while speaking -> flushes playback & returns to listening
      await sendMockFrame({ serverContent: { interrupted: true } });
      await expect(pageA.locator('.live-bar')).toHaveAttribute('data-state', 'listening');

      // 3. Pending confirmation action (plug/decor_lights) appears in chat
      await sendMockFrame({
        toolCall: {
          functionCalls: [
            {
              id: 'call-2',
              name: 'control_device',
              args: { alias: 'living_room.decor_lights', action: 'turn_off', params: {} },
            },
          ],
        },
      });
      await expect.poll(async () => (await getMockStats()).tool_responses.length).toBe(2);
      await sendMockFrame({
        serverContent: {
          outputTranscription: { text: '关闭装饰灯已提交，等你确认。' },
          turnComplete: true,
        },
      });
      await expect(pageA.locator('.inline-pending-list .pending-card')).toBeVisible();
      await expect(pageA.locator('.msg-bubble[data-role="user"]').first()).toContainText('打开床头灯');

      // 4. Test ended(max_duration) via upstream goAway (5 minute limit notice)
      await sendMockFrame({ goAway: {} });
      await expect(pageA.locator('.live-bar')).toHaveAttribute('data-state', 'ended');
      await expect(pageA.locator('.live-bar')).toContainText('对话已达 5 分钟上限');

      // 5. Re-tap mic within 10 min -> continues same conversation with divider + farewell end_session
      await pageA.locator('.live-voice-btn').click();
      await expect(pageA.locator('.live-bar')).toHaveAttribute('data-state', 'listening');
      await expect(pageA.locator('.live-divider')).toHaveText(/^\d{2}:\d{2} 语音对话，不带入上面的内容$/);
      await expect(pageA.locator('.live-divider')).toContainText('不带入上面的内容');
      await pageA.screenshot({ path: `${SCREENSHOT_DIR}/assistant-live-1280-dark.png` });

      await sendMockFrame({
        toolCall: {
          functionCalls: [{ id: 'call-bye', name: 'end_session', args: {} }],
        },
      });
      await expect.poll(async () => (await getMockStats()).tool_responses.length).toBe(3);
      await sendMockFrame({
        serverContent: {
          outputTranscription: { text: '好的，随时叫我。' },
          turnComplete: true,
        },
      });
      await expect(pageA.locator('.live-bar')).toHaveCount(0);
      await expect(pageA.locator('.chat-error')).toHaveCount(0);

      // 6. Same client_id on second tab replaces previous session cleanly without busy error
      await pageA.locator('.live-voice-btn').click();
      await expect(pageA.locator('.live-bar')).toHaveAttribute('data-state', 'listening');
      const pageA2 = await ctxA.newPage();
      await pageA2.addInitScript(injectFakeMic);
      await pageA2.goto(`http://127.0.0.1:${vitePort}/?token=${DEV_TOKEN}`);
      await pageA2.locator('.assistant-button').click();
      await pageA2.locator('.live-voice-btn').click();
      await expect(pageA2.locator('.live-bar')).toHaveAttribute('data-state', 'listening');
      await expect(pageA.locator('.live-bar')).toHaveCount(0);
      await expect(pageA.locator('.chat-error')).toHaveCount(0);
      await pageA2.close();

      await pageA.getByRole('button', { name: '关闭对话' }).click();

      // 7. Configure terminal ID in Settings on Page A and Page B, test wake word + screensaver wake (fresh conversation, no divider)
      await pageA.goto(`http://127.0.0.1:${vitePort}/settings`);
      await pageA.getByText("本机名称").click();
      await pageA.getByRole("textbox",{name:"本机名称"}).fill("kitchen-tablet");
      await pageA.getByRole("button",{name:"保存",exact:true}).click();
      await expect(pageA.locator(".settings-page")).toContainText("kitchen-tablet");

      await pageB.goto(`http://127.0.0.1:${vitePort}/?token=${DEV_TOKEN}&kiosk=1&room=bedroom`);
      await pageB.evaluate(() => window.localStorage.setItem('ha_assistant_terminal_id', 'bedroom-tablet'));
      await pageB.reload();
      await expect(pageB.locator('.kiosk-v2 .assistant-button')).toHaveAccessibleName('打开管家');

      await pageA.clock.install({ time: new Date(2026, 11, 3, 23, 0, 0) });
      await pageA.goto(`http://127.0.0.1:${vitePort}/?kiosk=1&room=living_room`);
      await expect(pageA.locator('.kiosk-v2')).toBeVisible();

      for (let elapsed = 0; elapsed < 121_000; elapsed += 25_000) {
        const step = Math.min(25_000, 121_000 - elapsed);
        await pageA.clock.fastForward(step);
        await pageA.waitForTimeout(50);
      }
      await expect(pageA.locator('.kiosk-screensaver')).toBeVisible();

      const prevHandshakes = (await getMockStats()).handshakes;
      const wakeRes = await fetch(`http://127.0.0.1:${backendPort}/api/assistant/live/wake`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${DEV_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ room: 'living_room', terminal: 'kitchen-tablet' }),
      });
      expect(wakeRes.ok).toBe(true);

      // Matching Page A wakes screensaver & opens Live cleanly with a new conversation (zero divider); non-matching Page B stays idle
      await expect(pageA.locator('.kiosk-screensaver')).toHaveCount(0);
      await expect(pageA.locator('.chat-sheet')).toBeVisible();
      await expect(pageA.locator('.live-bar')).toHaveAttribute('data-state', 'listening');
      await expect(pageA.locator('.live-divider')).toHaveCount(0);
      await expect.poll(async () => (await getMockStats()).handshakes).toBe(prevHandshakes + 1);
      await expect(pageB.locator('.chat-sheet')).toHaveCount(0);

      await pageA.locator('.live-voice-btn').click();
      await expect(pageA.locator('.live-bar')).toHaveCount(0);

      // 8. Browser -> real hub -> local Wyoming. Audio switches to Live only after detection.
      await expect.poll(async () => (await getMockStats()).connected).toBe(false);
      const before = await getMockStats();
      expect(before.wake_streams).toEqual([]);
      await pageB.goto(`http://127.0.0.1:${vitePort}/settings`);
      await pageB.getByRole('switch', { name: '唤醒词' }).click();
      await pageB.getByRole('button', { name: '开启唤醒词' }).click();
      await expect.poll(async () => (await getMockStats()).wake_streams[0] ?? 0).toBeGreaterThan(0);
      expect((await getMockStats()).handshakes).toBe(before.handshakes);
      expect((await getMockStats()).audio_bytes).toBe(before.audio_bytes);
      expect((await fetch(mockRoot + '/detect', { method: 'POST' })).ok).toBe(true);
      await expect(pageB.locator('.live-bar')).toHaveAttribute('data-state', 'listening');
      await expect.poll(async () => (await getMockStats()).audio_bytes).toBeGreaterThan(before.audio_bytes);
      await expect.poll(async () => (await getMockStats()).wake_streams).toEqual([]);
      expect((await getMockStats()).handshakes).toBe(before.handshakes + 1);
      await pageB.locator('.live-voice-btn').click();
      await expect.poll(async () => (await getMockStats()).wake_streams[0] ?? 0).toBeGreaterThan(0);
      await pageB.getByRole('button', { name: '关闭对话' }).click();
      await pageB.getByRole('button', { name: '关闭本机唤醒词' }).click();
      await expect.poll(async () => (await getMockStats()).wake_streams).toEqual([]);
    } finally {
      await ctxA.close();
      await ctxB.close();
      await stopProc(viteProc);
      await stopProc(devProc);
      await stopProc(mockLiveProc);
    }
  });
});
