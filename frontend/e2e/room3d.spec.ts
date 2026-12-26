import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { enableSpatial, spatialDevices } from './spatial';

const url = '/room/living_room?token=dev-token';
const wall = '/?token=dev-token&kiosk=1&room=living_room';
const canvas = (page: Page) => page.locator('.room-stage canvas');
const frames = async (page: Page) => Number(await canvas(page).getAttribute('data-frames'));
const marker = (page: Page, name = 'ceiling_light') => page.locator('.marker[data-alias="living_room.' + name + '"]');
const lamp = 'living_room.ceiling_light';

async function setup(page: Page, target = url, extraDevices = false, sceneNames: string[] = [], threeRooms = false) {
  await enableSpatial(page);
  await page.setViewportSize({width:1280,height:800});
  await page.clock.install({time:new Date(2026,11,24,20,0)});
  const devices: Record<string,Record<string,unknown>> = {};
  function add(key: string, type: string, name: string, actions: string[], state: object, room='living_room') {
    const alias = room+'.'+key;
    devices[alias] = {alias,type,name,room,actions,available:true,options:{},pending:false,...state};
  }
  add('ceiling_light','light','吸顶灯',['turn_on','turn_off','toggle','set_brightness'],
    {on:true,brightness:60,color_temp_k:2700,color_modes:['rgb'],rgb:null});
  add('decor_lights','switch','装饰灯',['toggle'],{on:false,protect_power:true});
  add('curtain','cover','窗帘',['open','close','set_position'],{position:100,state:'open'});
  for (const key of ['hvac','ecobee']) add(key,'climate',key === 'hvac' ? '空调' : '温控器',['set_target_temp','set_mode'],
    {mode:'cool',target_temp:21,modes:['cool','off'],fan_modes:[]});
  add('plug','switch','插座',['toggle'],{on:false},'bedroom');
  const rooms = [{id:'living_room',name:'客厅'},{id:'bedroom',name:'主卧'}];
  if (threeRooms) {
    rooms.push({id:'study',name:'书房'});
    for (const room of ['bedroom','study']) add('bed_light','light','台灯',['toggle'],{on:false},room);
    // Only two models ship. Give the study its own layout and reuse the bedroom geometry.
    await page.route(/\/src\/utils\/roomSource\.ts(?:\?|$)/, async route => {
      const response = await route.fetch();
      const body = await response.text() + `
        const bedroom = layouts['../assets/rooms/bedroom.json'];
        layouts['../assets/rooms/study.json'] = {
          ...bedroom, room: 'study', devices: [{ ...bedroom.devices[0], alias: 'study.bed_light' }]
        };
        models['../assets/rooms/study.bin'] = models['../assets/rooms/bedroom.bin'];
      `;
      await route.fulfill({ response, body });
    });
  }
  if (extraDevices) {
    add('speaker','media_player','音箱',[],{state:'off'});
    add('temperature','sensor','温度',[],{value:26.5,unit:'°C'});
    add('humidity','sensor','湿度',[],{value:60,unit:'%'});
    add('pm25','sensor','PM2.5',[],{value:12,unit:'μg/m³'});
    add('purifier_filter','sensor','滤芯',[],{value:85,unit:'%'});
  }
  const scenes = sceneNames.map((name,i) => ({
    id:'scene_'+i, name, actions:[{device:lamp,action:'turn_on',params:{}}],
  }));
  const calls: string[] = [];
  const connections = new Set<WebSocketRoute>();
  function update(alias: string, patch: object) {
    Object.assign(devices[alias],patch);
    for (const ws of connections) ws.send(JSON.stringify({type:'device_update',alias,state:devices[alias]}));
  }
  await page.context().routeWebSocket('**/ws**', ws => {
    connections.add(ws);
    ws.onClose(() => { connections.delete(ws); });
    ws.onMessage(frame => {
      const msg = JSON.parse(frame.toString());
      if (msg.type === 'ping') return ws.send(JSON.stringify({type:'pong'}));
      if (msg.type !== 'action') return;
      const {alias,action,params} = msg;
      calls.push(alias+'/'+action);
      update(alias, {...params,on:action === 'toggle' ? !devices[alias].on : action !== 'turn_off'});
      ws.send(JSON.stringify({type:'action_result',request_id:msg.request_id,ok:true}));
    });
    ws.send(JSON.stringify({type:'snapshot',ha_connected:true,devices,scenes,schedules:[],
      rooms}));
  });
  await page.goto(target);
  return {calls,update};
}
async function ready(page: Page) {
  await expect.poll(() => frames(page),{timeout:60000}).toBeGreaterThan(0);
}
async function hold(page: Page) {
  await marker(page).hover();
  await page.mouse.down();
  await page.waitForTimeout(780);
  await page.mouse.up();
  await expect(marker(page)).toHaveAttribute('aria-current','true');
  await page.waitForTimeout(450);
}
test.beforeEach(() => test.setTimeout(120000));

test('默认墙屏的其他设备包含第 13 台，定制墙屏只列出已选设备', async ({page}) => {
  await enableSpatial(page);
  const { lamp } = spatialDevices();
  const bulbs = Array.from({length:12}, (_, i) => ({...lamp, alias:'living_room.extra_'+i, name:'灯泡'+i}));
  const devices = Object.fromEntries([lamp,...bulbs].map(d => [d.alias,d]));
  const room = 'living_room';
  const layout = {
    room, tiles: Object.keys(devices).slice(0,12), customized: false, readings: [], scenes: [],
    screensaver: {mode:'clock', wallpapers:[], interval_s:60, night_dim:true, idle_s:120},
  };
  let socket: WebSocketRoute;
  await page.route('/api/kiosk/living_room', r => r.fulfill({json:layout}));
  await page.routeWebSocket('**/ws**', ws => {
    socket = ws;
    ws.send(JSON.stringify({type:'snapshot', ha_connected:true, devices, rooms:[{id:room,name:'客厅'}],
      kiosk_layouts:{[room]:layout}, scenes:[], schedules:[]}));
  });
  await page.goto(wall);
  await ready(page);
  await page.getByRole('button',{name:'其他设备'}).click();
  const tiles = page.locator('.sheet .tile');
  await expect(tiles).toHaveCount(12);
  await expect(tiles.last()).toHaveAttribute('data-alias',bulbs[11].alias);
  socket!.send(JSON.stringify({type:'kiosk',room,layout:{...layout,customized:true}}));
  await expect(tiles).toHaveCount(11);
  await expect(tiles.last()).toHaveAttribute('data-alias',bulbs[10].alias);
  await expect(marker(page)).toBeVisible();
});

test('320×480 默认读数只占一行，放大字体后无截断，其他设备和场景仍可操作', async ({page}) => {
  await setup(page,url,true);
  await page.setViewportSize({width:320,height:480});
  await ready(page);
  const readings = page.locator('.room-metrics button');
  await expect(readings).toHaveCount(4);
  expect(await readings.evaluateAll(items => new Set(items.map(el => el.getBoundingClientRect().top)).size)).toBe(1);
  const other = page.getByRole('button',{name:'其他设备'});
  const action = page.getByRole('button',{name:'本房间全关'});
  await expect(action).toBeVisible();
  const a = (await other.boundingBox())!;
  const b = (await action.boundingBox())!;
  expect(a.height).toBeGreaterThanOrEqual(44);
  expect(b.height).toBeGreaterThanOrEqual(44);
  expect(a.y).toBeCloseTo(b.y,0);
  expect(a.x+a.width).toBeLessThan(b.x);
  await page.evaluate(() => { document.documentElement.style.fontSize = '20px'; });
  const strip = page.locator('.room-metrics');
  expect(await strip.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(readings.last()).toBeInViewport({ratio:1});
  await expect(action).toBeInViewport({ratio:1});
  await other.click();
  await expect(page.locator('.sheet .tile[data-alias="living_room.speaker"]')).toBeVisible();
});

test('切换场景排版时四项读数不换行，房间可用高度不突降', async ({page}) => {
  await setup(page,url,true,['工作','休闲','看电影并调暗客厅灯光']);
  await ready(page);
  await expect(page.locator('.room-metrics button')).toHaveCount(4);
  await expect(page.locator('.scene-strip .scene-name')).toHaveCount(3);
  // Measure the same edge as RoomStage. The all-off action only exists while devices are on.
  const scene = page.locator('.scene-strip button').first();
  await expect(scene).toBeVisible();
  for (const width of [430,768]) {
    let previous = 0;
    const heights = width === 430 ? [744,745,799,800,801,832,833,840,841] : [840,841,921,922,953,954];
    for (const height of heights) {
      await page.setViewportSize({width,height});
      const { rows, space } = await scene.evaluate(button => {
        const header = document.querySelector('.room-page header')!;
        const metrics = [...header.querySelectorAll('.room-metrics button')];
        return {
          rows: new Set(metrics.map(el => el.getBoundingClientRect().top)).size,
          space: button.getBoundingClientRect().top - header.getBoundingClientRect().bottom,
        };
      });
      expect(rows).toBe(1);
      expect(space, width+'×'+height).toBeGreaterThanOrEqual(previous);
      previous = space;
    }
  }
  await expect(page.getByRole('button',{name:'本房间全关'})).toBeVisible();
});

test('按布局顺序 Tab，回车只切换一次', async ({page}) => {
  const {calls} = await setup(page);
  await ready(page);
  await page.getByRole('radio',{name:'3D 视图'}).focus();
  for (const key of ['ceiling_light','decor_lights','hvac','ecobee','curtain']) {
    await page.keyboard.press('Tab');
    await expect(marker(page,key)).toBeFocused();
  }
  await marker(page).press('Enter');
  await expect(marker(page)).toHaveAttribute('aria-pressed','false');
  expect(calls).toEqual([lamp+'/turn_off']);
});
test('窗帘、空调、保护开关和长按只选中，Esc 取消',async ({page}) => {
  const {calls} = await setup(page);
  await ready(page);
  for (const key of ['curtain','hvac','decor_lights']) {
    await marker(page,key).click();
    await expect(marker(page,key)).toHaveAttribute('aria-current','true');
  }
  await hold(page);
  await page.locator('.room-dock.controls .tile-open-btn').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('.marker[aria-current]')).toHaveCount(0);
  await expect(marker(page)).toBeFocused();
  expect(calls).toEqual([]);
});
test('调光时持续更新，松手后停止',async ({page}) => {
  await setup(page);
  await ready(page);
  await hold(page);
  const b = (await page.locator('.tile.wide').boundingBox())!;
  await page.mouse.move(b.x+b.width*.4,b.y+30);
  await page.mouse.down();
  for (const fraction of [.5,.6,.7]) {
    const before = await frames(page);
    await page.mouse.move(b.x+b.width*fraction,b.y+30,{steps:3});
    await expect.poll(() => frames(page)).toBeGreaterThan(before);
  }
  await page.mouse.up();
  await page.waitForTimeout(1300);
  const after = await frames(page);
  await page.waitForTimeout(3000);
  expect(await frames(page)).toBe(after);
});
test('另一连接操作后 1 秒内刷新，后台暂停',async ({page,context}) => {
  const {update} = await setup(page);
  await ready(page);
  const other = await context.newPage();
  await other.goto(url);
  const power = other.locator('.tile[data-alias="'+lamp+'"] .tile-power-btn');
  await expect(power).toBeVisible();
  await page.bringToFront();
  const before = await frames(page);
  await power.evaluate((el: HTMLButtonElement) => el.click());
  await expect.poll(() => frames(page),{timeout:1000}).toBeGreaterThan(before);
  await page.evaluate(() => {
    Object.defineProperty(document,'hidden',{value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const paused = await frames(page);
  update(lamp,{on:true});
  await page.waitForTimeout(1000);
  expect(await frames(page)).toBe(paused);
});
test('屏保遮挡时停止绘制',async ({page}) => {
  const {update} = await setup(page,wall);
  await ready(page);
  await marker(page,'curtain').click();
  await expect(marker(page,'curtain')).toHaveAttribute('aria-current','true');
  for (let i=0;i<5;i++) await page.clock.fastForward(25000);
  await expect(page.locator('.kiosk-screensaver')).toBeVisible();
  await expect(page.locator('.marker[aria-current]')).toHaveCount(0);
  const before = await frames(page);
  update(lamp,{on:false});
  await page.waitForTimeout(1000);
  expect(await frames(page)).toBe(before);
});
test('无布局只有卡片',async ({page}) => {
  await setup(page,'/room/bedroom?token=dev-token');
  await expect(page.locator('.tile-power-btn')).toBeEnabled();
  await expect(page.getByRole('radiogroup',{name:'视图'})).toHaveCount(0);
});
test('卡片收起并复用画布，真实丢失两次才持久回退',async ({page}) => {
  await setup(page);
  await ready(page);
  async function loseAndRestore() {
    // 旧上下文的最后一帧也能让帧数增加。等恢复事件后再检查新的一帧。
    const restored = await canvas(page).evaluate((el: HTMLCanvasElement) => new Promise<number>(resolve => {
      const ext = el.getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
      el.addEventListener('webglcontextlost',() => setTimeout(() => ext.restoreContext(),200),{once:true});
      el.addEventListener('webglcontextrestored',() => resolve(Number(el.dataset.frames)),{once:true});
      ext.loseContext();
    }),undefined,{timeout:30000});
    await expect.poll(() => frames(page),{timeout:60000}).toBeGreaterThan(restored);
  }
  await loseAndRestore();
  const old = await canvas(page).elementHandle();
  await page.getByRole('radio',{name:'卡片视图'}).click();
  await expect.poll(() => old!.evaluate((el: HTMLCanvasElement) => [el.isConnected, el.width, el.height])).toEqual([false, 1, 1]);
  expect(await old!.evaluate((el: HTMLCanvasElement) => el.getContext('webgl2')!.isContextLost())).toBe(false);
  await page.getByRole('radio',{name:'3D 视图'}).click();
  await ready(page);
  expect(await page.evaluate(() => localStorage.getItem('ha_view'))).toBe('3d');
  expect(await canvas(page).evaluate((el, previous) => el === previous, old)).toBe(true);
  await canvas(page).evaluate((el: HTMLCanvasElement) =>
    el.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await expect(page.getByRole('radio',{name:'卡片视图'})).toBeChecked();
  await page.locator('.tile[data-alias="'+lamp+'"] .tile-power-btn').click();
  await expect(page.locator('.tile[data-alias="'+lamp+'"] .tile-power-btn')).toHaveAttribute('aria-pressed','false');
  expect(await page.evaluate(() => localStorage.getItem('ha_view'))).toBe('cards');
});
test('模型返回首页仅临时回退',async ({page}) => {
  await page.route(u => u.pathname.endsWith('.bin') && !u.searchParams.has('import'),r => r.fulfill({contentType:'text/html',body:'<html></html>'}));
  const {calls} = await setup(page);
  await expect(page.getByRole('radio',{name:'卡片视图'})).toBeChecked();
  await page.locator('.tile[data-alias="'+lamp+'"] .tile-power-btn').click();
  await expect.poll(() => calls).toEqual([lamp+'/turn_off']);
  expect(await page.evaluate(() => localStorage.getItem('ha_view'))).not.toBe('cards');
});
test('地面随灯光变蓝，关灯后变暗',async ({page}) => {
  await setup(page,wall);
  await ready(page);
  await hold(page);
  const sample = () => canvas(page).evaluate((el: HTMLCanvasElement) => {
    const gl = el.getContext('webgl2')!;
    const pixel = new Uint8Array(4);
    gl.readPixels(Math.floor(el.width*.56),Math.floor(el.height*.42),1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    return [...pixel];
  });
  const warm = await sample();
  await page.getByRole('button',{name:'晴空蓝'}).click();
  await expect.poll(async () => (await sample())[2]-(await sample())[0]).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  const blue = await sample();
  expect(blue[2]).toBeGreaterThan(warm[2]);
  await page.locator('.tile.wide .tile-power-btn').click();
  await expect.poll(async () => (await sample())[2]).toBeLessThan(blue[2]);
});

test('390×664 房间投影下沿与场景圆钮间留空', async ({page}) => {
  await setup(page);
  await page.setViewportSize({width:390,height:664});
  await ready(page);
  const button = page.locator('.scene-strip button .glass').first();
  await expect(button).toBeVisible();
  await expect.poll(() => canvas(page).evaluate((el: HTMLCanvasElement) => {
    const gl = el.getContext('webgl2')!;
    const pixels = new Uint8Array(el.width*el.height*4);
    gl.readPixels(0,0,el.width,el.height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    const first = pixels.findIndex((v,i) => i%4 === 3 && v > 0);
    if (first < 0) return -1;
    const bottom = el.clientHeight * (1 - Math.floor(first/(4*el.width))/el.height);
    return document.querySelector('.scene-strip button .glass')!.getBoundingClientRect().top - bottom;
  })).toBeGreaterThan(0);
});

test('手机推近窗帘隐藏越界标记，取消后恢复', async ({page}) => {
  await setup(page);
  await page.setViewportSize({width:390,height:844});
  await ready(page);
  const far = marker(page,'ecobee');
  await expect(far).toBeVisible();
  await marker(page,'curtain').click();
  await expect(far).toHaveCSS('visibility','hidden');
  await expect(marker(page,'curtain')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(far).toBeVisible();
});

test('普通墙屏不下载流畅度自测', async ({page}) => {
  const downloads: string[] = [];
  page.on('request', req => { if (req.url().includes('PerfTest')) downloads.push(req.url()); });
  await setup(page, wall);
  await ready(page);
  expect(downloads).toEqual([]);
});

test('墙屏自测拦截触摸，完成两段并恢复设备，不发送指令', async ({page}) => {
  const writes: string[] = [];
  page.on('request', req => {
    if (!['GET','HEAD','OPTIONS'].includes(req.method())) writes.push(req.url());
  });
  // 仅缩短测试的采样期。frameStats 跳过前两帧，还需要两帧来计算间隔。
  await page.route(url => url.pathname.endsWith('/PerfTest.vue') && !url.searchParams.has('type'), async route => {
    const response = await route.fetch();
    const source = await response.text();
    const body = source.replace(/elapsed < (?:10000|10e3|1e4)/, 'elapsed < 1000 || times.length < 4');
    expect(body).not.toBe(source);
    await route.fulfill({ response, body });
  });
  const {calls} = await setup(page, wall + '&perf=1');
  await ready(page);
  const box = (await marker(page).boundingBox())!;
  await page.mouse.click(box.x + box.width/2, box.y + box.height/2);
  const result = page.getByRole('dialog',{name:'流畅度'});
  await expect(result).toBeVisible({timeout:20000});
  await expect(result).toContainText('转动镜头');
  await expect(result).toContainText('调节亮度');
  await expect(result).toContainText('AMD Radeon');
  await expect(marker(page)).toHaveAttribute('aria-label',/亮度 60%/);
  expect(await canvas(page).evaluate(el => Object.hasOwn(el,'setPointerCapture'))).toBe(false);
  await expect(marker(page)).toHaveAttribute('aria-pressed','true');
  await result.getByRole('button',{name:'完成'}).click();
  await page.waitForURL(url => !url.searchParams.has('perf'));
  await ready(page);
  expect(calls).toEqual([]);
  expect(writes).toEqual([]);
});

test('自由拖拽旋转驻留并可复位，放大态点另一设备不误开灯且可点空白退出', async ({page}) => {
  const {calls, update} = await setup(page);
  update(lamp, {on:false});
  await ready(page);

  // Drag blank canvas area horizontally: model rotates and persists, showing reset button.
  await page.mouse.move(640, 420);
  await page.mouse.down();
  await page.mouse.move(500, 400, {steps: 8});
  await page.mouse.up();
  const resetBtn = page.getByRole('button', {name:'复位视角'});
  await expect(resetBtn).toBeVisible();
  await resetBtn.click();
  await expect(resetBtn).toHaveCount(0);

  // Focus curtain first, then click ceiling_light -> switches focus ONLY, does NOT turn on lamp!
  await marker(page, 'curtain').click();
  await expect(marker(page, 'curtain')).toHaveAttribute('aria-current', 'true');
  await marker(page, 'ceiling_light').click();
  await expect(marker(page, 'ceiling_light')).toHaveAttribute('aria-current', 'true');
  expect(calls).toEqual([]);

  // Click canvas blank area -> exits focus smoothly.
  await page.mouse.click(220, 420);
  await expect(page.locator('.marker[aria-current="true"]')).toHaveCount(0);

  // Re-focus curtain and click the explicit close button -> exits focus.
  await marker(page, 'curtain').click();
  await expect(marker(page, 'curtain')).toHaveAttribute('aria-current', 'true');
  await page.getByRole('button', {name:'退出聚焦'}).click();
  await expect(page.locator('.marker[aria-current="true"]')).toHaveCount(0);
});

test('连续切换客厅、主卧、书房后只保留书房画布和圆点，静止后停止绘制', async ({page}) => {
  await setup(page, url, false, [], true);
  const tab = (name: string) => page.locator('.room-tabs').getByRole('link', {name, exact:true});
  const settled = async (alias: string) => {
    await expect(page.locator('.room-stage .marker[data-alias="' + alias + '"]')).toHaveCSS('opacity','1',{timeout:30000});
    await expect(canvas(page)).toHaveCount(1);
    await ready(page);
  };
  await settled(lamp);
  await tab('主卧').click();
  await settled('bedroom.bed_light');
  await tab('书房').click();
  await settled('study.bed_light');
  const study = await canvas(page).elementHandle();
  await tab('客厅').click();
  await settled(lamp);
  await page.evaluate(() => {
    const host = document.querySelector('.room-stage .host')!;
    new MutationObserver((_, observer) => {
      if (host.querySelectorAll('canvas').length !== 2) return;
      observer.disconnect();
      document.querySelector<HTMLAnchorElement>('.room-tabs a[href$="/room/study"]')!.click();
    }).observe(host, {childList:true});
  });
  await tab('主卧').click();
  await expect(page).toHaveURL(/\/room\/study/);
  await settled('study.bed_light');
  await expect(page.locator('.room-stage .marker')).toHaveCount(1);
  expect(await canvas(page).evaluate((el, original) => el === original, study)).toBe(true);
  await expect(page.locator('.flight-overlay canvas')).toHaveCount(0);
  await page.waitForTimeout(1500);
  const before = await frames(page);
  await page.waitForTimeout(500);
  expect(await frames(page)).toBe(before);
});

test('手机和平板来回切换 3D 与卡片无残留副本，切换按钮位置和焦点不变', async ({page}) => {
  await setup(page);
  const cards = page.getByRole('radio', {name:'卡片视图'});
  const view3d = page.getByRole('radio', {name:'3D 视图'});
  for (const viewport of [{width:390, height:844}, {width:1257, height:823}]) {
    await page.setViewportSize(viewport);
    await ready(page);
    await expect(marker(page)).toHaveCSS('opacity', '1');
    const y = (await cards.boundingBox())!.y;
    for (let i = 0; i < 2; i++) {
      await cards.click();
      await expect(page.locator('.room-page .tile-grid .tile[data-alias="' + lamp + '"]')).toBeVisible();
      await expect(page.locator('[inert] .tile')).toHaveCount(0);
      await expect(page.locator('[inert] .room-stage')).toHaveCount(0);
      await expect(cards).toBeFocused();
      expect((await cards.boundingBox())!.y).toBeCloseTo(y, 0);

      await view3d.click();
      await ready(page);
      await expect(marker(page)).toHaveCSS('opacity', '1');
      await expect(page.locator('[inert] .tile')).toHaveCount(0);
      await expect(view3d).toBeFocused();
      expect((await view3d.boundingBox())!.y).toBeCloseTo(y, 0);
    }
  }
});
