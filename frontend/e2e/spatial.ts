import type { Page } from '@playwright/test';

export async function enableSpatial(page: Page) {
  await page.addInitScript(() => {
    const original = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (key) {
      return key === 37446 ? 'AMD Radeon' : original.call(this, key);
    };
  });
}

export function spatialDevices() {
  const common = {available:true, actions:[] as string[], options:{}, pending:false, favorite:true};
  const lamp = {...common, room:'living_room', alias:'living_room.ceiling_light', name:'吸顶灯', type:'light',
    actions:['turn_on','turn_off','toggle','set_brightness'], on:true, brightness:60, color_temp_k:2700, color_modes:['brightness'], rgb:null};
  const charger = {...common, room:'garage', alias:'garage.charger', name:'充电桩', type:'ev_charger',
    status:'charging', power_kw:3.5, current_limit_a:16, current_a:15, faults:[], schedule:null, actions:['start','stop']};
  const car = {...common, room:'garage', alias:'garage.car', name:'车辆', type:'vehicle',
    soc:62, range_km:330, target_soc:80, charging:true, actions:['set_target_soc']};
  return {lamp, charger, car};
}
