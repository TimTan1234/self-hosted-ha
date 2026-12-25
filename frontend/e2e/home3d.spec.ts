import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { enableSpatial } from './spatial';

const home = '/?token=dev-token';
const living = 'living_room.ceiling_light';
const hvac = 'living_room.hvac';
const spatial = (page: Page) => page.getByRole('radio', { name: '3D 视图' });

async function setup(page: Page, layouts = true) {
  await enableSpatial(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.setFixedTime(new Date(2026,11,24,20));
  const devices: Record<string, Record<string, unknown>> = {};
  function add(alias: string, name: string, state: object) {
    devices[alias] = {
      alias, name, room: alias.split('.')[0], available: true, pending: false, favorite: true,
      type: 'light', actions: ['toggle'], options: {}, on: false, brightness: 65, color_modes: [], ...state,
    };
  }
  if (layouts) {
    add(living, '吸顶灯', {});
    add('bedroom.bed_light', '床头灯', {on:true});
    add(hvac, '空调', { type: 'climate', mode: 'off', modes: ['off','cool'], target_temp: 20, fan_modes: [], actions: ['set_mode'] });
  }
  for (let i=0; i<5; i++) add((i ? 'hall' : 'study') + '.lamp' + i, '台灯' + i, {});
  const rooms = [
    { id:'living_room', name:'客厅' }, { id:'bedroom', name:'主卧' },
    { id:'study', name:'书房' }, { id:'hall', name:'走廊' }, { id:'empty', name:'空房间' },
  ];
  const sockets = new Set<WebSocketRoute>();
  await page.context().routeWebSocket('**/ws**', ws => {
    sockets.add(ws);
    ws.onClose(() => { sockets.delete(ws); });
    ws.send(JSON.stringify({ type:'snapshot', ha_connected:true, devices, rooms, scenes:[], schedules:[] }));
  });
  await page.goto(home);
  await expect(page.locator('.tile-grid .tile')).toHaveCount(layouts ? 8 : 5);
  return (alias: string, patch: object) => {
    const state = Object.assign(devices[alias], patch);
    for (const ws of sockets) ws.send(JSON.stringify({ type:'device_update', alias, state }));
  };
}
async function frames(page: Page) {
  return page.locator('canvas[data-frames]').evaluateAll(nodes => nodes.map(n => Number(n.getAttribute('data-frames'))));
}
async function ready(page: Page, count: number) {
  await expect.poll(async () => (await frames(page)).filter(n => n >= 2).length, { timeout:60000 }).toBe(count);
}
test.beforeEach(() => test.setTimeout(120000));

test('默认卡片不请求模型与渲染代码，选择后返回和刷新保留', async ({page}) => {
  const downloads: string[] = [];
  page.on('request', req => {
    if (/\.bin\b|\/spatial[/-]|HomeRooms|RoomModel|roomWorker|room3d\.ts|homePlan|three\.js/.test(req.url())) downloads.push(req.url());
  });
  await setup(page);
  await expect(page.getByRole('radio', {name:'卡片视图'})).toHaveAttribute('aria-checked','true');
  await expect(page.locator('.tile-grid .tile').last()).toBeInViewport({ratio:1});
  expect(downloads).toEqual([]);
  await spatial(page).click();
  await ready(page,2);
  await page.clock.setFixedTime(new Date(2026, 11, 24, 20, 0, 1));
  await page.getByRole('link',{name:'客厅', exact:true}).click();
  await expect(page).toHaveURL(/\/room\/living_room/);
  await expect(page.locator('.room-stage canvas')).toBeVisible();
  await page.goBack();
  await ready(page,2);
  await page.reload();
  await ready(page,2);
  await expect(spatial(page)).toHaveAttribute('aria-checked','true');
});

test('键盘遍历模型和胶囊，模型外空白不可点', async ({page}) => {
  await setup(page);
  const cards = page.getByRole('radio', {name:'卡片视图'});
  await page.locator('.lights-trigger').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(cards).toBeFocused();
  await cards.press('ArrowLeft');
  await expect(spatial(page)).toBeFocused();
  await ready(page,2);
  await page.keyboard.press('Tab');
  await expect(page.locator('.lights-trigger')).toBeFocused();
  for (const name of ['客厅','主卧','书房','走廊']) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link',{name,exact:true})).toBeFocused();
  }
  await expect(page.getByRole('link',{name:'空房间'})).toHaveCount(0);
  const box = (await page.locator('.cell').first().boundingBox())!;
  await page.mouse.click(box.x+box.width-2,box.y+2);
  await expect(page).toHaveURL(/\/(?:\?.*)?$/);
  await expect(page.locator('.models')).toBeVisible();
});

test('灯光变化只重画对应房间', async ({page}) => {
  const update = await setup(page);
  await spatial(page).click();
  await ready(page,2);
  await page.waitForTimeout(1300);
  const before = await frames(page);
  update(living,{on:true});
  await expect.poll(async () => (await frames(page))[0]).toBeGreaterThan(before[0]);
  await page.waitForTimeout(1000);
  expect((await frames(page))[1]).toBe(before[1]);
});

test('空调确认后播放气流，结束后停止绘制', async ({page}) => {
  await page.emulateMedia({reducedMotion:'no-preference'});
  const update = await setup(page);
  await page.goto('/room/living_room?token=dev-token');
  await ready(page,1);
  await page.waitForTimeout(1300);
  const [before] = await frames(page);
  update(hvac,{mode:'cool'});
  await expect.poll(async () => (await frames(page))[0], {timeout:10000}).toBeGreaterThan(before+1);
  await page.waitForTimeout(3200);
  const after = await frames(page);
  await page.waitForTimeout(3000);
  expect(await frames(page)).toEqual(after);
});

test('没有匹配布局时隐藏切换', async ({page}) => {
  await setup(page,false);
  await expect(page.getByRole('radiogroup',{name:'视图'})).toHaveCount(0);
});

test('首页 3D 组件下载失败仅本次显示卡片', async ({page}) => {
  await setup(page);
  await page.route(/\/HomeRooms(?:-[\w-]+\.js|\.vue)(?:\?.*)?$/, route => route.abort(), { times: 1 });
  await spatial(page).click();
  await expect(page.getByRole('radio', {name:'卡片视图'})).toHaveAttribute('aria-checked','true');
  await expect(page.locator('.tile-grid .tile')).toHaveCount(8);
  expect(await page.evaluate(() => localStorage.getItem('ha_home_view'))).toBe('3d');
  await spatial(page).click();
  await ready(page,2);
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
    const cell = page.getByRole('link', { name: '客厅', exact: true });
    const original = await cell.locator('canvas').elementHandle();
    const contexts = await page.locator('html').getAttribute('data-contexts');
    expect(Number(contexts)).toBeGreaterThan(0);
    await page.clock.setFixedTime(new Date(2026, 11, 24, 20, 0, 1));
    for (let i = 0; i < 2; i++) {
      if (mode === '后退') {
        // The flight takes under half a second, so the page itself turns back in the frame in which it starts.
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
      expect(await cell.locator('canvas').evaluate((el, old) => el === old, original)).toBe(true);
      if (mode === '浏览器已播放返回动画') await expect(page.locator('html')).toHaveAttribute('data-return-flight', '0');
      await expect(page.locator('html')).toHaveAttribute('data-contexts', contexts!);
    }
  });
}

test('首页视图切换立即响应、淡入后无残留动画、连点三次落点正确、减弱动态即时切换', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await setup(page);
  const cards = page.getByRole('radio', { name: '卡片视图' });
  const view3d = spatial(page);
  const runningAnimations = () => page.locator('.models, .pills, .tile-grid, .choose').evaluateAll(els =>
    els.reduce((sum, el) => sum + el.getAnimations().length, 0),
  );

  await view3d.click();
  await expect(view3d).toHaveAttribute('aria-checked', 'true');
  await ready(page, 2);
  await expect(page.locator('.models')).toHaveCSS('opacity', '1');
  await expect.poll(runningAnimations).toBe(0);

  await cards.click();
  await expect(cards).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.tile-grid')).toBeVisible();
  await expect(page.locator('.tile-grid')).toHaveCSS('opacity', '1');
  await expect.poll(runningAnimations).toBe(0);

  await view3d.click();
  await cards.click();
  await view3d.click();
  await expect(view3d).toHaveAttribute('aria-checked', 'true');
  await ready(page, 2);
  await expect(page.locator('.tile-grid')).toHaveCount(0);
  await expect(page.locator('.models')).toHaveCSS('opacity', '1');
  await expect.poll(runningAnimations).toBe(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    const host = document.querySelector('.home-page')!;
    let animated = 0;
    const observer = new MutationObserver(() => {
      for (const el of host.querySelectorAll('.models, .pills, .tile-grid, .choose')) {
        animated += el.getAnimations().length;
      }
    });
    observer.observe(host, { childList: true });
    (window as Window & { __homeMotion?: () => number }).__homeMotion = () => {
      observer.disconnect();
      return animated;
    };
  });
  await cards.click();
  await expect(page.locator('.tile-grid')).toBeVisible();
  await expect(page.locator('.tile-grid')).toHaveCSS('opacity', '1');
  await view3d.click();
  await ready(page, 2);
  await expect(page.locator('.models')).toHaveCSS('opacity', '1');
  expect(await page.evaluate(() => (window as Window & { __homeMotion?: () => number }).__homeMotion?.())).toBe(0);
});
