import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import axe from 'axe-core';
import { homeSample } from '../e2e/homeSample';

declare global {
  interface Window { axe: typeof axe }
}

const screens = [
  ['login', '/login', '#login-heading'],
  ['home', '/', '.lights-trigger'],
  ['room', '/room/gaming_room', '.room-art'],
  ['insights', '/insights', '.uplot canvas'],
  ['scenes', '/scenes', '.scenes-page'],
  ['rules', '/automations', '.rule-card'],
  ['activity', '/activity', '.entry-item'],
  ['settings', '/settings', '.settings-page'],
  ['discovery', '/discovery', '.discovery-page'],
  ['light', '/device/gaming_room.light_strip', '.hero-card'],
  ['fan', '/device/gaming_room.fan', '.hero-card'],
  ['purifier', '/device/living_room.purifier', '.readings'],
  ['wall', '/?kiosk=1&room=gaming_room', '.kiosk-tile'],
] as const;

for (const theme of ['dark', 'light']) {
  test('desktop release ' + theme, async ({ page }, info) => {
    test.setTimeout(120000);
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
      await page.goto(path + (name==='login' ? '' : (path.includes('?') ? '&' : '?')+'token=dev-token'));
      await expect(page.locator(selector).first()).toBeVisible();
      await expect(page.locator('.loading-rows')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      await page.addScriptTag({ content: axe.source });
      for (const [width,height] of [[1280,800],[1920,1080]]) {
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
          // axe can skip text inside gradient tiles. Active status labels
          // have their own solid fill, so check the final colour pair directly.
          const contrasts = await page.locator('.kiosk-tile[data-on="true"] .tile-pill').evaluateAll(pills => {
            function luminance(color: string) {
              const [r, g, b] = color.match(/\d+/g)!.map(value => {
                const v = Number(value) / 255;
                return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
              });
              return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            }
            return pills.map(pill => {
              const style = getComputedStyle(pill);
              const fg = luminance(style.color);
              const bg = luminance(style.backgroundColor);
              return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
            });
          });
          expect(contrasts.length).toBeGreaterThan(0);
          expect.soft(Math.min(...contrasts), 'active wall status contrast').toBeGreaterThanOrEqual(4.5);
        }
        expect.soft(await page.evaluate(() => document.documentElement.scrollWidth),name).toBeLessThanOrEqual(width);
        if (process.env.HA_UI_PREVIEW) await page.screenshot({path:'test-results/release/'+name+'-'+theme+'-'+width+'.png', animations:'disabled'});
      }
      await page.setViewportSize({width:1280,height:800});
      if (name === 'home') {
        const all = page.getByRole('tab', { name: '全部' });
        await all.focus();
        await page.keyboard.press('ArrowRight');
        const next = page.getByRole('tab', { name: 'Living Room' });
        await expect(next).toBeFocused();
        await expect(next).toHaveAttribute('aria-selected','true');
        await page.keyboard.press('End');
        await expect(page.getByRole('tab').last()).toBeFocused();
        await page.keyboard.press('Home');
        await expect(all).toBeFocused();
        await expect(all).toHaveAttribute('aria-selected','true');
      }
      if (name !== 'wall' && name !== 'login') {
        const link = page.locator('.rail-link').first();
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
