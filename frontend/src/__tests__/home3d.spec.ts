import { expect, it } from 'vitest';
import type { Device, LightDevice } from '@/api/types';
import { ghostOpacity } from '@/spatial/roomFile';
import { airChange, pillTint, roomLayout } from '@/utils/room3d';
import { fitRooms, type Cell } from '@/utils/homePlan';

const red = { type: 'light', available: true, on: true, brightness: 25, rgb: [240,0,0] } as LightDevice;
it('胶囊仅混合在线亮灯，按亮度加权', () => {
  expect(pillTint([])).toBeUndefined();
  expect(pillTint([{ ...red, available: false }])).toBeUndefined();
  expect(pillTint([{ ...red, on: false }])).toBeUndefined();
  expect(pillTint([red])).toEqual({r:240,g:0,b:0});
  expect(pillTint([red, { ...red, brightness:75, rgb:[0,0,240] }])).toEqual({r:60,g:0,b:180});
});

it.each([
  [0,1,1], [1,1,0], [2,0,2/65535], [32768,0,32768/65535], [65535,0,1],
])('半透明部件条件 %i', (code, off, on) => {
  expect(ghostOpacity(code, false)).toBe(off);
  expect(ghostOpacity(code, true)).toBe(on);
});
it.each([
  ['off','cool','cool'], ['off','dry','cool'], ['off','heat','warm'],
  ['cool','dry','cool'], ['dry','heat','warm'], ['heat','cool','cool'],
  ['heat','off',undefined], ['cool','fan_only',undefined], ['heat','auto',undefined],
  ['cool','cool',undefined],
])('确认模式 %s 到 %s', (mode, next, expected) => {
  expect(airChange({mode:mode!, target:20}, {mode:next!, target:20})).toBe(expected);
});
it('首次、待定、恢复原值不播放，同模式确认温度变化才播放', () => {
  const state = {mode:'heat', target:21};
  expect(airChange(undefined, state)).toBeUndefined();
  expect(airChange(state, undefined)).toBeUndefined();
  expect(airChange(state, {...state})).toBeUndefined();
  expect(airChange(state, {...state,target:22})).toBe('warm');
});

function extent(cell: Cell, x: number) {
  const ys = cell.shape.flatMap(([a,b], i, points) => {
    const [c,d] = points[(i+1)%points.length];
    if (a === c || (x-a)*(x-c)>0) return [];
    return [cell.y + b + (d-b)*(x-a)/(c-a)];
  });
  return [Math.min(...ys), Math.max(...ys)];
}
it.each([1,2,3,5])('%i 间房在手机和平板上都不越界、不相交', count => {
  const rooms = Array.from({ length: count }, (_,i) => {
    const id = i%2 ? 'bedroom' : 'living_room';
    const alias = i%2 ? 'bedroom.bed_light' : 'living_room.ceiling_light';
    return { ...roomLayout(id, [{alias} as Device])!.layout, name:46 };
  });
  for (const row of [false,true]) {
    const width = row ? 1072 : 358, height = row ? 440 : 392;
    const plan = fitRooms(rooms,width,height,row);
    expect(plan.cells).toHaveLength(count);
    if (row || count <= 2) expect(plan.height).toBeLessThanOrEqual(height);
    plan.cells.forEach((cell,i) => {
      expect(cell.x).toBeGreaterThanOrEqual(-1e-6);
      expect(cell.x+cell.w).toBeLessThanOrEqual(width+1e-6);
      expect(cell.y+cell.name).toBeGreaterThanOrEqual(0);
      for (const prior of plan.cells.slice(0,i)) {
        for (let x = Math.max(prior.x,cell.x); x < Math.min(prior.x+prior.w,cell.x+cell.w); x++) {
          expect(extent(prior,x-prior.x)[1]).toBeLessThan(extent(cell,x-cell.x)[0]);
        }
      }
    });
  }
});
