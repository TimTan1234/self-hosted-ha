import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { enableSpatial, spatialDevices } from '../e2e/spatial';
import axe from 'axe-core';
import { homeSample } from '../e2e/homeSample';

declare global {
  interface Window { axe: typeof axe }
}

const screens = [
  ['login', '/login', '#login-heading'],
  ['home', '/', '.lights-trigger'],
  ['room', '/room/gaming_room', '.room-page .tile'],
  ['insights', '/insights', '.uplot canvas'],
  ['scenes', '/scenes', '.scenes-page'],
  ['rules', '/automations', '.rule-row'],
  ['activity', '/activity', '.entry-item'],
  ['settings', '/settings', '.settings-page'],
  ['discovery', '/discovery', '.discovery-page'],
  ['light', '/device/gaming_room.light_strip', '.detail-value'],
  ['fan', '/device/gaming_room.fan', '.detail-value'],
  ['purifier', '/device/living_room.purifier', '.detail-note span'],
  ['wall', '/?kiosk=1&room=gaming_room', '.kiosk-tile'],
  ['home3d', '/', '.models canvas[data-frames]'],
  ['room3d', '/room/living_room', '.room-stage canvas[data-frames]'],
  ['garage3d', '/room/garage', '.garage[data-state=charging] canvas[data-frames]'],
  ['more', '/', '.mobile-more-menu'],
] as const;

for (const theme of ['dark', 'light']) {
  test('desktop release ' + theme, async ({ page }, info) => {
    test.setTimeout(240000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const now = new Date(2026, 11, 16, theme === 'dark' ? 22 : 10, 24);
    await page.clock.setFixedTime(now);
    await page.addInitScript(value => localStorage.setItem('ha_theme', value), theme);
    const snapshot = homeSample();
    const devices = snapshot.devices;
    devices['gaming_room.light_strip'].actions.push('set_brightness');
    devices['gaming_room.fan'].actions.push('oscillate','set_percentage','set_direction');
    Object.assign(devices['gaming_room.pc_energy'], { value: 128.62, unit: 'kWh', device_class: 'energy' });
    Object.assign(devices['gaming_room.moes_power'], { value: 32.5, unit: 'W', device_class: 'power' });
    Object.assign(devices['other.charger_status'], { value: 'charging', name: '充电状态' });
    Object.assign(devices['other.charger_session_energy'], { value: 12.4, unit: 'kWh', name: '本次充电' });
    await page.routeWebSocket('**/ws**', ws => {
      ws.send(JSON.stringify(snapshot));
      ws.onMessage(raw => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
        if (msg.type === 'action') errors.push('unexpected device action');
      });
    });
    await page.route('**/api/activity?*', route => route.fulfill({json: [
      'gaming_room.light_strip','living_room.purifier','gaming_room.fan','gaming_room.monitor_light',
    ].map((alias,i)=>({id: 5-i, ts: new Date(+now - 60000*(i+1)**2).toISOString(), alias, action: i > 1 ? 'turn_off':'turn_on',
      kind:'action', ok: i !== 2, params: {}, source: i===1 ? 'auto:scene':'user:wall', message: i===2 ? '设备没有响应': null }))}));
    await page.route('**/api/devices/*/history**', route => route.fulfill({ json: {
      points: Array.from({length: 97}, (_,i) => ({ t: +now / 1000 - (96-i)*900, v: 32.5 + Math.sin(i/4)*2 - (i>6 && i<65 ? 21:0) })),
    }}));
    const results = [];
    for (const [name,path,selector] of screens) {
      if (name === 'home3d') {
        await enableSpatial(page);
        await page.addInitScript(() => {
          localStorage.setItem('ha_view','3d');
          localStorage.setItem('ha_home_view','3d');
        });
        for (const d of Object.values(spatialDevices())) devices[d.alias] = d;
        if (!snapshot.rooms.some((r: {id:string}) => r.id === 'garage')) snapshot.rooms.push({id:'garage',name:'车库'});
      }
      if (name === 'more') await page.setViewportSize({width:390,height:844});
      await page.goto(path + (name==='login' ? '' : (path.includes('?') ? '&' : '?')+'token=dev-token'));
      if (name === 'more') await page.locator('.mobile-more summary').click();
      await expect(page.locator(selector).first()).toBeVisible({timeout:60000});
      await expect(page.locator('.loading-rows')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      await page.addScriptTag({ content: axe.source });
      const sizes = name === 'more' ? [] : [[1280,800],[1920,1080]];
      if (name.endsWith('3d') || name === 'more' || name === 'home' || name === 'room') sizes.push([390,844]);
      for (const [width,height] of sizes) {
        await page.setViewportSize({width,height});
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const report = await page.evaluate(async () => {
          const result = await window.axe.run(document, {runOnly: {type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
          return {
            failures: result.violations.map(rule=>({id:rule.id, nodes:rule.nodes.map(node=>[node.target,node.failureSummary])})),
            review: result.incomplete.map(rule=>[rule.id,rule.nodes.length]),
          };
        });
        results.push({name, width, ...report});
        for (const rule of report.failures) {
          console.log(theme, width, name, rule.id, rule.nodes.length, JSON.stringify(rule.nodes.slice(0,2)).slice(0,410));
        }
        expect.soft(report.failures.map(r=>r.id),name).toEqual([]);
        if (name === 'wall') {
          // 两层文字由亮度裁切。分别拍下实际底色和文字实色，保留渐变与夜间滤镜。
          const labels = page.locator('.kiosk-tile[data-on] .tile-value');
          const bounds = await labels.evaluateAll(items => items.filter(el => el.textContent?.trim()).map(el => {
            const {x,y,width,height} = el.getBoundingClientRect();
            return {x,y,width,height};
          }));
          async function capture(css: string) {
            const style = await page.addStyleTag({content:'.kiosk-tile .tile-value {' + css + '}'});
            const shot = await page.screenshot({fullPage:true,scale:'css'});
            await style.evaluate(el => el.parentNode!.removeChild(el));
            return shot.toString('base64');
          }
          const background = await capture('visibility:hidden');
          const foreground = await capture('background:currentColor');
          const contrasts = await page.evaluate(async ({background,foreground,bounds}) => {
            async function pixels(data: string) {
              const img = new Image();
              img.src = 'data:image/png;base64,' + data;
              await img.decode();
              const canvas = document.createElement('canvas');
              canvas.width = img.width;
              canvas.height = img.height;
              const ctx = canvas.getContext('2d')!;
              ctx.drawImage(img,0,0);
              return ctx.getImageData(0,0,img.width,img.height);
            }
            const bg = await pixels(background), fg = await pixels(foreground);
            function luminance(image: ImageData, x: number, y: number) {
              const offset = (y*image.width+x)*4;
              const [r,g,b] = Array.from(image.data.slice(offset,offset+3), value => {
                const v = value/255;
                return v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4;
              });
              return .2126*r+.7152*g+.0722*b;
            }
            return bounds.flatMap(box => [.2,.5,.8].map(t => {
              const x = Math.floor(box.x+box.width*t), y = Math.floor(box.y+box.height*.5);
              const a = luminance(bg,x,y), b = luminance(fg,x,y);
              return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
            }));
          }, {background,foreground,bounds});
          expect(contrasts.length).toBeGreaterThan(0);
          expect.soft(Math.min(...contrasts), 'active wall status contrast').toBeGreaterThanOrEqual(4.5);
        }
        expect.soft(await page.evaluate(() => document.documentElement.scrollWidth),name).toBeLessThanOrEqual(width);
        if (process.env.HA_UI_PREVIEW) await page.screenshot({path:'test-results/release/'+name+'-'+theme+'-'+width+'.png', animations:'disabled'});
      }
      await page.setViewportSize({width:1280,height:800});
      if (name === 'home3d') {
        const model = page.getByRole('radio',{name:'3D 视图'});
        const cards = page.getByRole('radio',{name:'卡片视图'});
        await model.focus();
        for (const [key,target] of [['ArrowRight',cards],['ArrowLeft',model],['End',cards],['Home',model]] as const) {
          await page.keyboard.press(key);
          await expect(target).toBeFocused();
          await expect(target).toBeChecked();
          expect(await target.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none')).toBe(true);
        }
      }
      if (name !== 'wall' && name !== 'login') {
        const link = page.locator('.bottom-tabbar .tab-link').first();
        await page.keyboard.press('Tab');
        await link.focus();
        expect.soft(await link.evaluate(el => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none'),name).toBe(true);
      }
    }
    const output = info.outputPath('audit-' + theme + '.json');
    await writeFile(output, JSON.stringify(results, null, 2));
    await info.attach('audit', { path: output, contentType: 'application/json' });
    expect(errors).toEqual([]);
  });
}
