import { existsSync } from 'node:fs';
import path from 'node:path';
import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { enableSpatial } from './spatial';

const home = '/?token=dev-token';
const living = 'living_room.ceiling_light';
const hvac = 'living_room.hvac';
const spatial = (page: Page) => page.getByRole('radio', { name: '3D 视图' });
const cards = (page: Page) => page.getByRole('radio', { name: '卡片视图' });

async function setup(page: Page, layouts = true, viewport = { width: 390, height: 844 }) {
  await enableSpatial(page);
  await page.setViewportSize(viewport);
  await page.clock.setFixedTime(new Date(2026, 11, 24, 20));
  const devices: Record<string, Record<string, unknown>> = {};
  function add(alias: string, name: string, state: object) {
    devices[alias] = {
      alias, name, room: alias.split('.')[0], available: true, pending: false, favorite: true,
      type: 'light', actions: ['toggle'], options: {}, on: false, brightness: 65, color_modes: [], ...state,
    };
  }
  if (layouts) {
    add(living, '吸顶灯', {});
    add('bedroom.bed_light', '床头灯', { on: true });
    add(hvac, '空调', { type: 'climate', mode: 'off', modes: ['off', 'cool'], target_temp: 20, fan_modes: [], actions: ['set_mode'] });
  }
  for (let i = 0; i < 5; i++) add((i ? 'hall' : 'study') + '.lamp' + i, '台灯' + i, {});
  const rooms = [
    { id: 'living_room', name: '客厅' }, { id: 'bedroom', name: '主卧' },
    { id: 'study', name: '书房' }, { id: 'hall', name: '走廊' }, { id: 'empty', name: '空房间' },
  ];
  const actions: Array<{ alias: string; action: string }> = [];
  const sockets = new Set<WebSocketRoute>();
  await page.context().routeWebSocket('**/ws**', ws => {
    sockets.add(ws);
    ws.onClose(() => { sockets.delete(ws); });
    ws.onMessage(raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'action') actions.push({ alias: msg.alias, action: msg.action });
    });
    ws.send(JSON.stringify({ type: 'snapshot', ha_connected: true, devices, rooms, scenes: [], schedules: [] }));
  });
  await page.goto(home);
  await expect(page.locator('.tile-grid .tile')).toHaveCount(layouts ? 8 : 5);
  return {
    actions,
    update: (alias: string, patch: object) => {
      const state = Object.assign(devices[alias]!, patch);
      for (const ws of sockets) ws.send(JSON.stringify({ type: 'device_update', alias, state }));
    },
  };
}

async function frames(page: Page) {
  return page.locator('canvas[data-frames]').evaluateAll(nodes => nodes.map(n => Number(n.getAttribute('data-frames'))));
}

async function roomFrames(page: Page, id: string) {
  return page.locator(`[data-room="${id}"] canvas[data-frames]`).evaluate(el => Number(el.getAttribute('data-frames')));
}

async function ready(page: Page, count: number) {
  await expect.poll(async () => (await frames(page)).filter(n => n >= 2).length, { timeout: 60000 }).toBe(count);
}

async function waitPicsSettled(page: Page) {
  await expect.poll(() =>
    page.locator('.models .pic').evaluateAll(els => els.reduce((sum, el) => sum + el.getAnimations().length, 0)),
  ).toBe(0);
}

test.beforeEach(() => test.setTimeout(120000));

test('默认卡片不请求模型与渲染代码，选择后返回和刷新保留', async ({ page }) => {
  const downloads: string[] = [];
  page.on('request', req => {
    if (/\.bin\b|\/spatial[/-]|HomeRooms|RoomModel|roomWorker|room3d\.ts|homePlan|three\.js/.test(req.url())) downloads.push(req.url());
  });
  await setup(page);
  await expect(cards(page)).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.tile-grid .tile').last()).toBeInViewport({ ratio: 1 });
  expect(downloads).toEqual([]);
  await spatial(page).click();
  await ready(page, 2);
  await page.clock.setFixedTime(new Date(2026, 11, 24, 20, 0, 1));
  await page.getByRole('button', { name: '放大客厅', exact: true }).click();
  await expect(page).toHaveURL(/\/(?:\?.*)?$/);
  await expect(page.getByRole('link', { name: '客厅', exact: true })).toBeVisible();
  await waitPicsSettled(page);
  await page.getByRole('link', { name: '客厅', exact: true }).click();
  await expect(page).toHaveURL(/\/room\/living_room/);
  await expect(page.locator('.room-stage canvas')).toBeVisible();
  await page.goBack();
  await ready(page, 2);
  await expect(page.getByRole('link', { name: '客厅', exact: true })).toBeVisible();
  await page.reload();
  await ready(page, 2);
  await expect(spatial(page)).toHaveAttribute('aria-checked', 'true');
});

test('键盘遍历模型和胶囊，模型外空白不可点', async ({ page }) => {
  await setup(page);
  await page.locator('.lights-trigger').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(cards(page)).toBeFocused();
  await cards(page).press('ArrowLeft');
  await expect(spatial(page)).toBeFocused();
  await ready(page, 2);
  await page.keyboard.press('Tab');
  await expect(page.locator('.lights-trigger')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: '主卧', exact: true })).toBeFocused();
  const group = page.getByRole('group', { name: '切换房间' });
  await page.keyboard.press('Tab');
  await expect(group.getByRole('button', { name: '放大客厅', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/(?:\?.*)?$/);
  await expect(page.getByRole('link', { name: '客厅', exact: true })).toBeVisible();
  await expect(group.getByRole('button', { name: '放大主卧', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: '书房', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: '走廊', exact: true })).toBeFocused();
  await expect(page.getByRole('link', { name: '空房间' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '放大空房间' })).toHaveCount(0);
  const box = (await page.locator('.cell.big').boundingBox())!;
  await page.mouse.click(box.x + box.width - 2, box.y + 2);
  await expect(page).toHaveURL(/\/(?:\?.*)?$/);
  await expect(page.locator('.models')).toBeVisible();
});

test('灯光变化只重画对应房间', async ({ page }) => {
  const { update } = await setup(page);
  await spatial(page).click();
  await ready(page, 2);
  await page.waitForTimeout(1300);
  const beforeLiving = await roomFrames(page, 'living_room');
  const beforeBedroom = await roomFrames(page, 'bedroom');
  update(living, { on: true });
  await expect.poll(() => roomFrames(page, 'living_room')).toBeGreaterThan(beforeLiving);
  await page.waitForTimeout(1000);
  expect(await roomFrames(page, 'bedroom')).toBe(beforeBedroom);
});

test('空调确认后播放气流，结束后停止绘制', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const { update } = await setup(page);
  await page.goto('/room/living_room?token=dev-token');
  await ready(page, 1);
  await page.waitForTimeout(1300);
  const [before] = await frames(page);
  update(hvac, { mode: 'cool' });
  await expect.poll(async () => (await frames(page))[0], { timeout: 10000 }).toBeGreaterThan(before + 1);
  await page.waitForTimeout(3200);
  const after = await frames(page);
  await page.waitForTimeout(3000);
  expect(await frames(page)).toEqual(after);
});

test('没有匹配布局时隐藏切换', async ({ page }) => {
  await setup(page, false);
  await expect(page.getByRole('radiogroup', { name: '视图' })).toHaveCount(0);
});

test('首页 3D 组件下载失败仅本次显示卡片', async ({ page }) => {
  await setup(page);
  await page.route(/\/HomeRooms(?:-[\w-]+\.js|\.vue)(?:\?.*)?$/, route => route.abort(), { times: 1 });
  await spatial(page).click();
  await expect(cards(page)).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.tile-grid .tile')).toHaveCount(8);
  expect(await page.evaluate(() => localStorage.getItem('ha_home_view'))).toBe('3d');
  await spatial(page).click();
  await ready(page, 2);
});

for (const mode of ['放大', '卡片', '减弱动态', '浏览器已播放返回动画', '后退']) {
  test('从模型进入房间：' + mode, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: mode === '减弱动态' ? 'reduce' : 'no-preference' });
    await page.addInitScript(mode => {
      if (mode === '卡片') localStorage.setItem('ha_view', 'cards');
      if (mode === '浏览器已播放返回动画') {
        window.addEventListener('popstate', event => {
          Object.defineProperty(event, 'hasUAVisualTransition', { value: true });
          requestAnimationFrame(() => {
            document.documentElement.dataset.returnFlight = String(document.querySelectorAll('.flight-overlay canvas').length);
          });
        }, true);
      }
      let count = 0;
      HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
        apply(original, canvas, args) {
          if (args[0] === 'webgl2') document.documentElement.dataset.contexts = String(++count);
          return Reflect.apply(original, canvas, args);
        },
      });
    }, mode);
    await setup(page);
    await spatial(page).click();
    await ready(page, 2);
    const contexts = await page.locator('html').getAttribute('data-contexts');
    expect(Number(contexts)).toBeGreaterThan(0);
    await page.getByRole('button', { name: '放大客厅', exact: true }).click();
    await waitPicsSettled(page);
    const cell = page.getByRole('link', { name: '客厅', exact: true });
    await expect(cell).toBeVisible();
    const original = await cell.locator('canvas').elementHandle();
    await expect(page.locator('html')).toHaveAttribute('data-contexts', contexts!);
    await page.clock.setFixedTime(new Date(2026, 11, 24, 20, 0, 1));
    for (let i = 0; i < 2; i++) {
      if (mode === '后退') {
        await page.evaluate(() => {
          new MutationObserver((_, observer) => {
            const stage = document.querySelector('.room-stage.zooming');
            if (!stage) return;
            observer.disconnect();
            document.documentElement.dataset.turned = String(stage.querySelectorAll('canvas').length);
            history.back();
          }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
        });
        await cell.click();
        await expect(page.locator('html')).toHaveAttribute('data-turned', '1', { timeout: 15000 });
        await page.evaluate(() => { delete document.documentElement.dataset.turned; });
      } else {
        await cell.click();
        await expect(page).toHaveURL(/\/room\/living_room/);
      }
      if (mode === '卡片') {
        await expect(page.locator('.room-page .tile').first()).toBeVisible();
      } else if (mode !== '后退') {
        const marker = page.locator('.room-stage:not(.loading) .marker').first();
        await expect(marker).toHaveCSS('opacity', '1', { timeout: 15000 });
        await marker.click({ trial: true, timeout: 15000 });
        expect(await page.locator('.room-stage canvas').evaluate((el, old) => el === old, original)).toBe(true);
      }
      if (mode !== '后退') await page.goBack();
      await expect(page).toHaveURL(/\/$/);
      await ready(page, 2);
      await expect(page.locator('.flight-overlay canvas')).toHaveCount(0);
      await expect(cell).toBeVisible();
      expect(await cell.locator('canvas').evaluate((el, old) => el === old, original)).toBe(true);
      if (mode === '浏览器已播放返回动画') await expect(page.locator('html')).toHaveAttribute('data-return-flight', '0');
      await expect(page.locator('html')).toHaveAttribute('data-contexts', contexts!);
    }
  });
}

test('首页视图切换立即响应、淡入后无残留动画、连点三次落点正确、减弱动态即时切换', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await setup(page);
  const view3d = spatial(page);
  const runningAnimations = () => page.locator('.bento-main, .models, .pills, .tile-grid, .choose').evaluateAll(els =>
    els.reduce((sum, el) => sum + el.getAnimations().length, 0),
  );

  await view3d.click();
  await expect(view3d).toHaveAttribute('aria-checked', 'true');
  await ready(page, 2);
  await expect(page.locator('.models')).toBeVisible();
  await expect(page.locator('.bento-rooms')).toHaveCount(0);
  await expect(page.locator('.bento-main')).toHaveCSS('opacity', '1');
  await expect.poll(runningAnimations).toBe(0);

  await cards(page).click();
  await expect(cards(page)).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.models')).toHaveCount(0);
  await expect(page.locator('.bento-rooms')).toBeVisible();
  await expect(page.locator('.bento-main')).toHaveCSS('opacity', '1');
  await expect.poll(runningAnimations).toBe(0);

  await view3d.click();
  await cards(page).click();
  await view3d.click();
  await expect(view3d).toHaveAttribute('aria-checked', 'true');
  await ready(page, 2);
  await expect(page.locator('.bento-rooms')).toHaveCount(0);
  await expect(page.locator('.models')).toBeVisible();
  await expect(page.locator('.bento-main')).toHaveCSS('opacity', '1');
  await expect.poll(runningAnimations).toBe(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    const host = document.querySelector('.home-page')!;
    let animated = 0;
    const observer = new MutationObserver(() => {
      for (const el of host.querySelectorAll('.bento-main, .models, .pills, .tile-grid, .choose')) {
        animated += el.getAnimations().length;
      }
    });
    observer.observe(host, { childList: true });
    (window as Window & { __homeMotion?: () => number }).__homeMotion = () => {
      observer.disconnect();
      return animated;
    };
  });
  await cards(page).click();
  await expect(page.locator('.bento-rooms')).toBeVisible();
  await expect(page.locator('.bento-main')).toHaveCSS('opacity', '1');
  await view3d.click();
  await ready(page, 2);
  await expect(page.locator('.models')).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { __homeMotion?: () => number }).__homeMotion?.())).toBe(0);
});

test('宽屏默认 3D 且状态胶囊在第一行，3D 视图无常用设备标题和编辑按钮，点图标可开关', async ({ page }) => {
  await enableSpatial(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.clock.setFixedTime(new Date(2026, 11, 24, 20));
  const devices: Record<string, Record<string, unknown>> = {
    'living_room.ceiling_light': {
      alias: 'living_room.ceiling_light', name: '吸顶灯', room: 'living_room',
      available: true, pending: false, favorite: true, type: 'light',
      actions: ['toggle'], options: {}, on: false, brightness: 65, color_modes: [],
    },
    'bedroom.bed_light': {
      alias: 'bedroom.bed_light', name: '床头灯', room: 'bedroom',
      available: true, pending: false, favorite: true, type: 'light',
      actions: ['toggle'], options: {}, on: true, brightness: 80, color_modes: [],
    },
    'living_room.pm25': {
      alias: 'living_room.pm25', name: 'PM2.5', room: 'living_room',
      available: true, pending: false, favorite: false, type: 'sensor',
      actions: [], options: {}, value: 18, unit: 'μg/m³', device_class: 'pm25',
    },
    'living_room.temperature': {
      alias: 'living_room.temperature', name: '温度', room: 'living_room',
      available: true, pending: false, favorite: false, type: 'sensor',
      actions: [], options: {}, value: 24.5, unit: '°C', device_class: 'temperature',
    },
    'living_room.humidity': {
      alias: 'living_room.humidity', name: '湿度', room: 'living_room',
      available: true, pending: false, favorite: false, type: 'sensor',
      actions: [], options: {}, value: 55, unit: '%', device_class: 'humidity',
    },
  };
  const actions: Array<{ alias: string; action: string }> = [];
  await page.context().routeWebSocket('**/ws**', ws => {
    ws.onMessage(raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'action') actions.push({ alias: msg.alias, action: msg.action });
    });
    ws.send(JSON.stringify({
      type: 'snapshot', ha_connected: true, devices,
      rooms: [{ id: 'living_room', name: '客厅' }, { id: 'bedroom', name: '主卧' }],
      scenes: [], schedules: [],
    }));
  });
  await page.goto(home);
  await expect(spatial(page)).toHaveAttribute('aria-checked', 'true');
  await ready(page, 2);

  // Pills stay on row 1 alongside humidity, in both 3D and card views
  const headerBox = (await page.locator('.home-header').boundingBox())!;
  const humBox = (await page.locator('.home-header .humidity').boundingBox())!;
  const pillsBox = (await page.locator('.home-header .command-pills').boundingBox())!;
  expect(pillsBox.x).toBeGreaterThanOrEqual(humBox.x + humBox.width - 1);
  expect(pillsBox.y).toBeLessThan(headerBox.y + headerBox.height);

  await expect(page.getByRole('heading', { name: '常用设备' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0);

  await page.locator('.tile-grid .tile[data-alias="living_room.ceiling_light"] .tile-power-btn').click();
  await expect.poll(() => actions.some(a => a.alias === 'living_room.ceiling_light')).toBe(true);
});

test('390×844、1280×800、320×568 下房间名完整，状态用 aria-describedby 关联，互换支持减弱动态', async ({ page }) => {
  await enableSpatial(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date(2026, 11, 24, 20));
  const devices: Record<string, Record<string, unknown>> = {
    'living_room.ceiling_light': {
      alias: 'living_room.ceiling_light', name: '吸顶灯', room: 'living_room',
      available: true, pending: false, favorite: true, type: 'light',
      actions: ['toggle'], options: {}, on: false, brightness: 65, color_modes: [],
    },
    'bedroom.bed_light': {
      alias: 'bedroom.bed_light', name: '床头灯', room: 'bedroom',
      available: true, pending: false, favorite: true, type: 'light',
      actions: ['toggle'], options: {}, on: true, brightness: 80, color_modes: [],
    },
  };
  await page.context().routeWebSocket('**/ws**', ws => {
    ws.send(JSON.stringify({
      type: 'snapshot', ha_connected: true, devices,
      rooms: [{ id: 'living_room', name: '客厅' }, { id: 'bedroom', name: '主卧' }],
      scenes: [], schedules: [],
    }));
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(home);
  await ready(page, 2);

  for (const vp of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(vp);
    await expect(page.locator('.models')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const titles = page.locator('.models .hud-title');
    for (const el of await titles.all()) {
      expect(await el.evaluate(n => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
      const box = (await el.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 1);
    }
  }

  // aria-describedby binds status even on narrow phone where visual text is sr-only
  const bigLink = page.getByRole('link', { name: '主卧', exact: true });
  const bigDescId = await bigLink.getAttribute('aria-describedby');
  expect(bigDescId).toBeTruthy();
  await expect(page.locator(`#${bigDescId}`)).toHaveText('1 开启');

  // Reduced motion swaps immediately without long transform animations
  await page.getByRole('button', { name: '放大客厅', exact: true }).click();
  await expect(page.getByRole('link', { name: '客厅', exact: true })).toBeVisible();
  const smallBedroom = page.getByRole('button', { name: '放大主卧', exact: true });
  const smallDescId = await smallBedroom.getAttribute('aria-describedby');
  expect(smallDescId).toBeTruthy();
  await expect(page.locator(`#${smallDescId}`)).toHaveText('1 开启');
});

for (const scenario of [
  {
    name: '缓存和实时同一个房间有人',
    cacheDevices: {
      'living_room.ceiling_light': { on: false },
      'bedroom.bed_light': { on: false },
      'bedroom.presence': { type: 'binary_sensor', device_class: 'presence', active: true, room: 'bedroom', name: '人体感应' },
    },
    liveDevices: {
      'living_room.ceiling_light': { on: false },
      'bedroom.bed_light': { on: false },
      'bedroom.presence': { type: 'binary_sensor', device_class: 'presence', active: true, room: 'bedroom', name: '人体感应' },
    },
    initialBig: '主卧',
    liveBig: '主卧',
  },
  {
    name: '缓存是主卧有人，实时是客厅有人',
    cacheDevices: {
      'living_room.ceiling_light': { on: false },
      'bedroom.bed_light': { on: false },
      'bedroom.presence': { type: 'binary_sensor', device_class: 'presence', active: true, room: 'bedroom', name: '人体感应' },
      'living_room.presence': { type: 'binary_sensor', device_class: 'presence', active: false, room: 'living_room', name: '客厅感应' },
    },
    liveDevices: {
      'living_room.ceiling_light': { on: false },
      'bedroom.bed_light': { on: false },
      'bedroom.presence': { type: 'binary_sensor', device_class: 'presence', active: false, room: 'bedroom', name: '人体感应' },
      'living_room.presence': { type: 'binary_sensor', device_class: 'presence', active: true, room: 'living_room', name: '客厅感应' },
    },
    initialBig: '主卧',
    liveBig: '客厅',
    updateAfterLive: { alias: 'bedroom.presence', patch: { active: true } },
  },
  {
    name: '无人时按开启数量最多重选',
    cacheDevices: {
      'living_room.ceiling_light': { on: false },
      'living_room.hvac': { type: 'climate', mode: 'off', modes: ['off', 'cool'], target_temp: 20, fan_modes: [], actions: ['set_mode'], room: 'living_room', name: '空调' },
      'bedroom.bed_light': { on: true },
    },
    liveDevices: {
      'living_room.ceiling_light': { on: true },
      'living_room.hvac': { type: 'climate', mode: 'cool', modes: ['off', 'cool'], target_temp: 20, fan_modes: [], actions: ['set_mode'], room: 'living_room', name: '空调' },
      'bedroom.bed_light': { on: true },
    },
    initialBig: '主卧',
    liveBig: '客厅',
  },
]) {
  test('缓存快照首屏选房：' + scenario.name, async ({ page }) => {
    await enableSpatial(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.clock.setFixedTime(new Date(2026, 11, 24, 20));
    const rooms = [
      { id: 'living_room', name: '客厅' },
      { id: 'bedroom', name: '主卧' },
    ];
    const buildDevices = (entries: Record<string, Record<string, unknown>>) => {
      const out: Record<string, Record<string, unknown>> = {};
      for (const [alias, patch] of Object.entries(entries)) {
        out[alias] = {
          alias,
          name: alias,
          room: alias.split('.')[0],
          available: true,
          pending: false,
          favorite: true,
          type: 'light',
          actions: ['toggle'],
          options: {},
          on: false,
          brightness: 65,
          color_modes: [],
          ...patch,
        };
      }
      return out;
    };
    const cacheDevices = buildDevices(scenario.cacheDevices);
    const liveDevices = buildDevices(scenario.liveDevices);
    await page.addInitScript((payload) => {
      localStorage.setItem('ha_last_snapshot_v1', payload);
      let picAnims = 0;
      const orig = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        if (this.matches?.('.models .pic')) picAnims += 1;
        return orig.apply(this, args);
      };
      (window as Window & { __picAnims?: () => number }).__picAnims = () => picAnims;
    }, JSON.stringify({
      savedAt: '2026-12-24T19:59:00.000Z',
      haConnected: true,
      rooms,
      devices: cacheDevices,
    }));

    const sockets = new Set<WebSocketRoute>();
    const livePayload = JSON.stringify({
      type: 'snapshot',
      ha_connected: true,
      devices: liveDevices,
      rooms,
      scenes: [],
      schedules: [],
    });
    await page.context().routeWebSocket('**/ws**', (ws) => {
      sockets.add(ws);
      ws.onClose(() => { sockets.delete(ws); });
    });

    await page.goto(home);
    await expect(page.locator('.cell.big')).toHaveAccessibleName(scenario.initialBig, { timeout: 15000 });
    await expect.poll(() => sockets.size).toBeGreaterThan(0);
    await page.waitForTimeout(400);
    for (const ws of sockets) ws.send(livePayload);
    await expect(page.locator('.cell.big')).toHaveAccessibleName(scenario.liveBig, { timeout: 10000 });
    await ready(page, 2);
    expect(await page.evaluate(() => (window as Window & { __picAnims?: () => number }).__picAnims?.())).toBe(0);

    if (scenario.updateAfterLive) {
      const { alias, patch } = scenario.updateAfterLive;
      const state = Object.assign(liveDevices[alias]!, patch);
      for (const ws of sockets) ws.send(JSON.stringify({ type: 'device_update', alias, state }));
      await page.waitForTimeout(300);
      await expect(page.locator('.cell.big')).toHaveAccessibleName(scenario.liveBig);
      for (const ws of sockets) {
        ws.send(JSON.stringify({ type: 'snapshot', ha_connected: true, devices: liveDevices, rooms, scenes: [], schedules: [] }));
      }
      await page.waitForTimeout(300);
      await expect(page.locator('.cell.big')).toHaveAccessibleName(scenario.liveBig);
    }
  });
}

test('互换时每个参与房间最多重画 3 次，未参与房间不重画，连点无残留 z-index', async ({ page }) => {
  await enableSpatial(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.clock.setFixedTime(new Date(2026, 11, 24, 20));
  const hasGaming = existsSync(path.resolve(import.meta.dirname, '../src/assets/rooms/local/gaming_room.bin'));
  const devices: Record<string, Record<string, unknown>> = {
    'bedroom.bed_light': {
      alias: 'bedroom.bed_light', name: '床头灯', room: 'bedroom',
      available: true, pending: false, favorite: true, type: 'light',
      actions: ['toggle'], options: {}, on: true, brightness: 80, color_modes: [],
    },
    'living_room.ceiling_light': {
      alias: 'living_room.ceiling_light', name: '吸顶灯', room: 'living_room',
      available: true, pending: false, favorite: true, type: 'light',
      actions: ['toggle'], options: {}, on: true, brightness: 70, color_modes: [],
    },
  };
  const rooms = [
    { id: 'bedroom', name: '主卧' },
    { id: 'living_room', name: '客厅' },
  ];
  if (hasGaming) {
    devices['gaming_room.moes_light_1'] = {
      alias: 'gaming_room.moes_light_1', name: '壁灯', room: 'gaming_room',
      available: true, pending: false, favorite: true, type: 'light',
      actions: ['toggle'], options: {}, on: true, brightness: 90, color_modes: [],
    };
    rooms.push({ id: 'gaming_room', name: '游戏室' });
  }
  await page.context().routeWebSocket('**/ws**', (ws) => {
    ws.send(JSON.stringify({ type: 'snapshot', ha_connected: true, devices, rooms, scenes: [], schedules: [] }));
  });

  await page.goto(home);
  await ready(page, rooms.length);
  await page.waitForTimeout(1300);

  const beforeBedroom = await roomFrames(page, 'bedroom');
  const beforeLiving = await roomFrames(page, 'living_room');
  const beforeGaming = hasGaming ? await roomFrames(page, 'gaming_room') : 0;

  await page.getByRole('button', { name: '放大客厅', exact: true }).click();
  await expect(page.getByRole('link', { name: '客厅', exact: true })).toBeVisible();
  await waitPicsSettled(page);
  await page.waitForTimeout(450);

  expect((await roomFrames(page, 'bedroom')) - beforeBedroom).toBeLessThanOrEqual(3);
  expect((await roomFrames(page, 'living_room')) - beforeLiving).toBeLessThanOrEqual(3);
  if (hasGaming) {
    expect((await roomFrames(page, 'gaming_room')) - beforeGaming).toBe(0);
  }

  // Rapidly click small tiles without waiting and confirm no stray z-index remains.
  const smallButtons = page.locator('.models .cell.small');
  const smallCount = await smallButtons.count();
  await smallButtons.nth(0).click();
  await smallButtons.nth(Math.min(1, smallCount - 1)).click();
  await waitPicsSettled(page);
  await expect.poll(() =>
    page.locator('.models .cell').evaluateAll(els =>
      els.map(el => (el as HTMLElement).style.zIndex).filter(Boolean),
    ),
  ).toEqual([]);
});

test('手机 390×844 有场景行时小方块底边至少高出底栏 8px', async ({ page }) => {
  await enableSpatial(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date(2026, 11, 24, 20));
  await page.addInitScript(() => localStorage.setItem('ha_home_view', '3d'));
  const devices: Record<string, Record<string, unknown>> = {
    'living_room.ceiling_light': {
      alias: 'living_room.ceiling_light', name: '吸顶灯', room: 'living_room',
      available: true, pending: false, favorite: true, type: 'light',
      actions: ['toggle'], options: {}, on: false, brightness: 65, color_modes: [],
    },
    'bedroom.bed_light': {
      alias: 'bedroom.bed_light', name: '床头灯', room: 'bedroom',
      available: true, pending: false, favorite: true, type: 'light',
      actions: ['toggle'], options: {}, on: true, brightness: 80, color_modes: [],
    },
    'living_room.pm25': {
      alias: 'living_room.pm25', name: 'PM2.5', room: 'living_room',
      available: true, pending: false, favorite: false, type: 'sensor',
      actions: [], options: {}, value: 18, unit: 'μg/m³', device_class: 'pm25',
    },
    'living_room.temperature': {
      alias: 'living_room.temperature', name: '温度', room: 'living_room',
      available: true, pending: false, favorite: false, type: 'sensor',
      actions: [], options: {}, value: 24.5, unit: '°C', device_class: 'temperature',
    },
    'living_room.humidity': {
      alias: 'living_room.humidity', name: '湿度', room: 'living_room',
      available: true, pending: false, favorite: false, type: 'sensor',
      actions: [], options: {}, value: 55, unit: '%', device_class: 'humidity',
    },
  };
  const rooms = [
    { id: 'living_room', name: '客厅' },
    { id: 'bedroom', name: '主卧' },
  ];
  const scenes = [
    { id: 'home', name: '回家', icon: 'home', actions: [] },
    { id: 'sleep', name: '睡眠', icon: 'weather-night', actions: [] },
    { id: 'away', name: '离家', icon: 'logout', actions: [] },
  ];
  await page.context().routeWebSocket('**/ws**', (ws) => {
    ws.send(JSON.stringify({ type: 'snapshot', ha_connected: true, devices, rooms, scenes, schedules: [] }));
  });
  await page.goto(home);
  await expect(page.locator('.scene-strip')).toBeVisible();
  await expect(page.locator('.models .cell.small').first()).toBeVisible();
  await expect(page.locator('.bottom-tabbar')).toBeVisible();

  const layout = await page.evaluate(() => {
    const smalls = [...document.querySelectorAll('.models .cell.small')];
    const maxSmallBottom = Math.max(...smalls.map(el => el.getBoundingClientRect().bottom));
    const tabbarTop = document.querySelector('.bottom-tabbar')!.getBoundingClientRect().top;
    return { maxSmallBottom, tabbarTop, count: smalls.length };
  });
  expect(layout.count).toBeGreaterThanOrEqual(1);
  expect(layout.maxSmallBottom).toBeLessThanOrEqual(layout.tabbarTop - 8);
});
