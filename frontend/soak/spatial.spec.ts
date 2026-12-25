import { writeFile } from 'node:fs/promises';
import { expect, test, type WebSocketRoute } from '@playwright/test';
import { enableSpatial, spatialDevices } from '../e2e/spatial';
import { sampler } from './sampler';

test('墙屏房间和车库反复切换后仍按需绘制', async ({page}, info) => {
  test.setTimeout(10 * 60_000);
  const errors: string[] = [];
  const start = Date.now();
  const {lamp, charger, car} = spatialDevices();
  let socket: WebSocketRoute;
  let actions = 0;
  page.on('pageerror', e => errors.push(e.message));
  await enableSpatial(page);
  await page.clock.install({time:new Date(2026,11,24,20)});
  await page.routeWebSocket('**/ws**', ws => {
    socket = ws;
    ws.onMessage(raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ping') ws.send(JSON.stringify({type:'pong'}));
      if (msg.type === 'action') actions++;
    });
    ws.send(JSON.stringify({type:'snapshot',ha_connected:true,scenes:[],schedules:[],
      rooms:[{id:'living_room',name:'客厅'},{id:'garage',name:'车库'}],
      devices:{[lamp.alias]:lamp,[charger.alias]:charger,[car.alias]:car}}));
  });
  function update(state: typeof lamp | typeof charger) {
    socket.send(JSON.stringify({type:'device_update',alias:state.alias,state}));
  }
  const canvas = page.locator('canvas');
  const frames = () => canvas.evaluate(el => Number(el.getAttribute('data-frames')));
  async function ready() {
    await expect(canvas).toHaveCount(1);
    await expect(canvas).toHaveAttribute('data-frames',/^[1-9]/,{timeout:60000});
  }
  async function switchViews(count: number) {
    for (let i=0;i<count;i++) {
      await page.getByRole('radio',{name:'卡片视图'}).click();
      await expect(canvas).toHaveCount(0);
      await page.getByRole('radio',{name:'3D 视图'}).click();
      await ready();
    }
  }
  const sample = await sampler(page);
  const samples = [];
  for (const room of ['living_room','garage']) {
    await page.goto('/?token=dev-token&kiosk=1&room='+room);
    await ready();
    const before = await sample();
    if (room === 'living_room') {
      for (let i=0;i<300;i++) {
        update({...lamp,brightness:20+i%81});
        await page.waitForTimeout(20);
      }
      await expect(page.locator('.marker')).toHaveAttribute('aria-label',/76%/);
      await switchViews(30);
      const saver = page.locator('.kiosk-screensaver');
      for (let i=0;i<15;i++) {
        for (let n=0;n<5;n++) await page.clock.fastForward(25000);
        await expect(saver).toBeVisible();
        await page.mouse.click(640,400);
        await expect(saver).toHaveCount(0);
      }
    } else {
      await expect(page.locator('.garage')).toHaveAttribute('data-state','charging');
      for (let i=0;i<4;i++) {
        const count = await frames();
        await page.waitForTimeout(5000);
        expect(await frames()).toBeGreaterThan(count);
      }
      await switchViews(10);
    }
    await ready();
    const count = await frames();
    if (room === 'garage') {
      update({...charger,status:'plugged_in'});
      await expect(page.locator('.garage')).toHaveAttribute('data-state','plugged');
    } else {
      update({...lamp,on:false});
      await expect(page.locator('.marker')).toHaveAttribute('aria-pressed','false');
    }
    await expect.poll(frames).toBeGreaterThan(count);
    await page.waitForTimeout(2500);
    const idle = await frames();
    await page.waitForTimeout(3000);
    expect(await frames()).toBe(idle);
    await expect(canvas).toHaveCount(1);
    const after = await sample();
    samples.push({room,seconds:Math.round((Date.now()-start)/1000),before,after});
    expect.soft(after.heapMiB-before.heapMiB,room).toBeLessThanOrEqual(10);
  }
  const path = info.outputPath('soak.json');
  const summary = {seconds:Math.round((Date.now()-start)/1000),actions,errors};
  await writeFile(path, JSON.stringify({samples,summary},null,2));
  await info.attach('measurements',{path,contentType:'application/json'});
  expect(errors).toEqual([]);
  expect(actions).toBe(0);
});
