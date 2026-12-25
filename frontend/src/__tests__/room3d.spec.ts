// @vitest-environment node
import { readFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import type { Device, LightDevice } from '@/api/types';
import { readRoom } from '@/spatial/roomFile';
import { Scene, Mesh } from 'three';
import * as view from '@/spatial/view';
import { room, loadRoom } from '@/spatial/room';
import { arrangeMarkers, canTap, daylight, lamp, lighting, nearestMarker, roomLayout, type Layout, type ProjectedMarker } from '@/utils/room3d';

const bytes = new Uint8Array(readFileSync('src/assets/rooms/living_room.bin'));
const point = {alias:'living_room.ceiling_light',at:[0,0,0]};
const bulb = {alias:point.alias,type:'light',available:true,on:true,brightness:null,color_temp_k:2700} as LightDevice;

it.each([
  ['只有自带', false, point.alias, 'builtin'],
  ['优先私有', true, 'private', 'local'],
  ['私有不匹配时回退', true, point.alias, 'builtin'],
  ['均不匹配', true, 'unknown', undefined],
] as const)('布局与模型配对：%s', (_, local, alias, expected) => {
  const angle = { azimuth: 34, elevation: 32 };
  const builtin = { size: [5, 2.7, 4] as [number, number, number], room: 'living_room', wall: angle, phone: angle, devices: [point] };
  const custom = { ...builtin, devices: [{ ...point, alias: 'private' }] };
  const base = '../assets/rooms/living_room';
  const path = '../assets/rooms/local/living_room';
  const layouts = { [base + '.json']: builtin };
  const models = { [base + '.bin']: 'builtin' };
  if (local) {
    layouts[path + '.json'] = custom;
    models[path + '.bin'] = 'local';
  }
  const match = roomLayout(builtin.room, [{ ...bulb, alias }], { layouts, models });
  expect(match).toEqual(expected && { layout: expected === 'local' ? custom : builtin, url: expected });
});

it('解码客厅，校验贴图、平面独立最大值和几何预算', async () => {
  const { S, maps, mesh } = await readRoom(bytes.buffer);
  expect(mesh.index.length).toBe(S.ni);
  expect(mesh.morph?.length).toBe(S.nv*4);
  expect(S.ni/3 + 16).toBeLessThanOrEqual(350000);
  expect(S.planes.length+2).toBeLessThanOrEqual(10);
  S.planes.forEach((p,i) => {
    expect(maps[i][0]).toHaveLength(p.nu*p.nv*4);
    expect(p.max).toHaveLength(S.L);
    expect(p.max).not.toEqual(S.max);
  });
});
it('拒绝首页和截断的文件', async () => {
  await expect(readRoom(new TextEncoder().encode('<html>').buffer)).rejects.toThrow();
  await expect(readRoom(bytes.slice(0,-40).buffer)).rejects.toThrow();
});
it.each([['"version":1','"version":2','版本'],['"max":','"bad":','平面']])('拒绝无效字段 %s',async (key,bad,error) => {
  const raw = gunzipSync(bytes);
  const start = key === '"max":' ? raw.indexOf('"planes":') : 8;
  expect(start).toBeGreaterThanOrEqual(8);
  raw.write(bad, raw.indexOf(key, start));
  await expect(readRoom(new Uint8Array(gzipSync(raw)).buffer)).rejects.toThrow(error);
});
it.each([[6,0],[7,.5],[12,1],[19,.5],[22,0]])('%i 点日光', (hour,value) => {
  expect(daylight(new Date(2026,1,1,hour))).toBe(value);
});
it('无亮度默认全亮，暖白归一化，固定色温和亮度，关灯及离线', () => {
  const [r,g,b] = lamp(bulb,point);
  expect(.3*r+.59*g+.11*b).toBeCloseTo(1);
  expect(b).toBeGreaterThan(.42);
  expect(r).toBeGreaterThan(g);
  const fixed = {type:'switch',available:true,on:true} as Device;
  expect(lamp(fixed,{...point,kelvin:2700,level:50})[0]).toBeCloseTo(.54*r);
  expect(lamp({...bulb,on:false},point)).toEqual([0,0,0]);
  expect(lamp({...bulb,available:false},point)).toEqual([0,0,0]);
  expect(lamp({...bulb,rgb:[0,0,255]},point)).toEqual([0,0,1/.28]);
  expect(lamp(bulb,{...point,tint:[1,2,3]})).toEqual([1,2,3]);
});
it('窗帘按两套光层插值，发光层和亮度预览独立', async () => {
  const {S} = await readRoom(bytes.buffer);
  const cover = {alias:'living_room.curtain',position:40} as Device;
  const {layout} = roomLayout('living_room',[bulb])!;
  const l = lighting(S,layout,[bulb,cover],1,false,{alias:bulb.alias,value:50});
  expect(l.t).toBe(.6);
  expect(l.ex).toBe(1.75);
  expect(l.sky).toEqual([1.25,1.42,1.62]);
  expect(l.k[3][0]).toBeCloseTo(lamp(bulb,point)[0]*.54*1.9);
  expect(l.c[3][0]).toBeCloseTo(l.k[3][0]*.4*.55);
  expect(l.c[8][0]).toBeCloseTo(l.k[3][0]*.6*.55);
  expect(l.k[4]).toEqual([0,0,0]);
  const night = lighting(S,layout,[cover],0);
  expect(night.ex).toBe(1.5);
  expect(night.k[3]).toEqual([0,0,0]);
  expect(night.c[2]).toEqual([0,0,0]);
});
it.each([
  ['switch',true,false,true],['switch',false,false,false],['switch',true,true,false],
  ['light',false,false,true],['fan',false,false,true],['light',true,true,false],
  ['climate',true,false,false],['cover',true,false,false],['media_player',true,false,false],
] as const)('%s 点按 %s 保护 %s',(type,tap,protect_power,expected) => {
  expect(canTap({type,protect_power} as Device,{...point,tap})).toBe(expected);
});
it('无布局、设备对不上都不提供 3D', () => {
  expect(roomLayout('bedroom',[bulb])).toBeUndefined();
  expect(roomLayout('living_room',[{...bulb,alias:'another'}])).toBeUndefined();
});

it('无 Worker 时直接解码，坏房间从 spatial 缓存移除', async () => {
  const remove = vi.fn();
  const open = vi.fn(async () => ({ delete: remove }));
  const fetch = vi.fn().mockResolvedValueOnce(new Response(bytes)).mockResolvedValueOnce(new Response('<html>'));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('caches', { open });
  try {
    const signal = new AbortController().signal;
    expect((await loadRoom('good.bin',signal)).S.version).toBe(1);
    expect(open).not.toHaveBeenCalled();
    await expect(loadRoom('bad.bin',signal)).rejects.toThrow();
    expect(open).toHaveBeenCalledWith('spatial');
    expect(remove).toHaveBeenCalledWith('bad.bin');
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([[0,1],[.5,.775],[1,.55]])('日光 %s 只衰减照到房间的灯光', async (day, gain) => {
  const { S } = await readRoom(bytes.buffer);
  const { layout } = roomLayout('living_room',[bulb])!;
  const { c, k } = lighting(S,layout,[bulb],day);
  for (const i of [0,1,2]) expect(c[i]).toEqual(k[i]);
  lamp(bulb,point).forEach((channel,i) => {
    expect(k[3][i]).toBeCloseTo(channel * 1.9);
    expect(c[3][i]).toBeCloseTo(channel * 1.9 * gain);
  });
});

it.each([0,.5,1])('日光 %s 从自定义夜间环境光过渡到正常日光', async day => {
  const { S } = await readRoom(bytes.buffer);
  const { layout } = roomLayout('living_room',[bulb])!;
  const night: [number,number,number] = [.1,.12,.14];
  const { k } = lighting(S,{...layout,night},[],day);
  const noon = lighting(S,layout,[],1);
  night.forEach((value,i) => {
    expect(k[0][i]).toBeCloseTo(value*(1-day) + noon.k[0][i]*day);
    expect(k[1][i]).toBeCloseTo(noon.k[1][i]*day);
  });
});

it('两个、三个触控区重叠取最近圆心，键盘保留原目标', () => {
  const rect = (left: number,top: number) => ({left,top,right:left+44,bottom:top+44});
  const targets = new Map([['甲',rect(0,0)],['乙',rect(12,16)]]);
  const pointer = {clientX:30,clientY:33};
  expect(nearestMarker('甲',pointer,targets)).toBe('乙');
  targets.set('丙',rect(8,10));
  expect(nearestMarker('甲',pointer,targets)).toBe('丙');
  expect(nearestMarker('甲',null,targets)).toBe('甲');
});

it('旋转时分开挤在一起的三个标点，远处的标点不动', () => {
  const points = [257,248,215,72].map((x,i) => ({alias:String(i),x,y:400}));
  const next = structuredClone(points);
  const bounds = {left:30,right:360,top:158,bottom:586};
  arrangeMarkers(points,bounds,32);
  arrangeMarkers(next,bounds,32);
  expect(next).toEqual(points);
  expect(points[0].x-points[1].x).toBeGreaterThan(31.8);
  expect(points[1].x-points[2].x).toBeGreaterThan(31.8);
  expect(points[3]).toEqual({alias:'3',x:72,y:400});
});

it('同一圆心可分开，贴边的标点留在可用区域，墙外标点与墙沿的距离受限', () => {
  const points = [
    {alias:'a',x:10,y:100}, {alias:'b',x:10,y:100},
    {alias:'c',x:160,y:55,wallY:100}, {alias:'d',x:160,y:93},
  ];
  arrangeMarkers(points,{left:30,right:290,top:44,bottom:300},32);
  expect(points[0].x).toBe(30);
  expect(points[1].x).toBeGreaterThan(61.8);
  expect(points[2].y).toBe(80);
  expect(points[3].y).toBeGreaterThan(111.8);
});

it('小屏密集标点保持原有顺序，温度标签两边留出显示空间', () => {
  const points = [
    {alias:'a',x:120,y:80}, {alias:'b',x:123,y:80,temperature:true},
    {alias:'c',x:124,y:80}, {alias:'d',x:140,y:80},
  ];
  arrangeMarkers(points,{left:30,right:290,top:44,bottom:300},26);
  const [a,b,c,d] = points;
  expect(b.x-a.x).toBeGreaterThan(31.8);
  expect(c.x-b.x).toBeGreaterThan(31.8);
  expect(d.x-c.x).toBeGreaterThan(25.8);
});

it('纯发光通道从 12 开始，不写入光照层', async () => {
  const { S } = await readRoom(bytes.buffer);
  const { layout } = roomLayout('living_room', [bulb])!;
  const { k } = lighting({ ...S, glow: { halo: S.L } },
    { ...layout, devices: [{ ...point, layers: { halo: 12 } }] }, [bulb], 0);
  expect(k[12][0]).toBeGreaterThan(0);
  expect(k[S.L]).toEqual([0,0,0]);
});

it('机身灯随净化器开关和空调运行状态独立发光，离线熄灭，不改变房间光照', async () => {
  const { S } = await readRoom(bytes.buffer);
  const header = { ...S, glow: { halo: S.L, ac: S.L + 1 } };
  const { layout } = roomLayout('living_room', [bulb])!;
  const devices: Layout['devices'] = [
    { ...point, alias: 'purifier', layers: { halo: 1 }, tint: [.2,1,.7] },
    { ...point, alias: 'climate', layers: { ac: 1 }, tint: [.3,.8,1] },
  ];
  const state = (on: boolean, mode: string, available = true) => lighting(header, { ...layout, devices }, [
    { alias: 'purifier', type: 'switch', available, on } as Device,
    { alias: 'climate', type: 'climate', available, mode } as Device,
  ], 1);
  const off = state(false,'off');
  expect(off.k.slice(12,14)).toEqual([[0,0,0],[0,0,0]]);
  expect(state(true,'off').k.slice(12,14)).toEqual([devices[0].tint,[0,0,0]]);
  expect(state(false,'cool').k.slice(12,14)).toEqual([[0,0,0],devices[1].tint]);
  expect(state(true,'heat').c).toEqual(off.c);
  expect(state(true,'cool',false).k).toEqual(off.k);
});

it.each(['living_room', 'bedroom'])('%s 布局与模型的尺寸和风扇绑定一致', async id => {
  const base = 'src/assets/rooms/' + id;
  const data = await readRoom(new Uint8Array(readFileSync(base + '.bin')).buffer);
  const layout: Layout = JSON.parse(readFileSync(base + '.json', 'utf8'));
  expect(data.S.size).toEqual(layout.size);
  expect(!!data.ghost).toBe(layout.devices.some(p => p.fan));
});

it('转动和拉近时按屏幕像素偏移，向上偏移的引线指向所在侧的墙沿', async () => {
  const project = vi.fn<(markers: ProjectedMarker[]) => void>();
  const create = vi.spyOn(view, 'createView').mockReturnValue({
    scene: new Scene(), renderer: {}, stop: vi.fn(), invalidate: vi.fn(), dispose: vi.fn(),
    animate: (_ms: number, draw: (t: number) => void) => draw(1),
  } as unknown as ReturnType<typeof view.createView>);
  const canvas = { clientWidth: 390, clientHeight: 844 } as HTMLCanvasElement;
  const stage = room(canvas, false, () => ({ x: 8, y: 148, width: 374, height: 400 } as DOMRect), project);
  try {
    const data = await readRoom(bytes.buffer);
    const { layout } = roomLayout('living_room', [bulb])!;
    const at = [1,2,1];
    const [w,h,d] = data.S.size, edge = -data.S.wall;
    const devices: Layout['devices'] = [
      { alias: 'a', at }, { alias: 'b', at, markerOffset: [-8,36] },
      { alias: 'left', at: [edge,h,d/2] }, { alias: 'right', at: [w/2,h,edge] },
      { alias: 'light1', at: [edge,h,d/2], markerOffset: [0,-58] },
      { alias: 'light2', at: [w/2,h,edge], markerOffset: [0,-58] },
    ];
    stage.set(data, { ...layout, devices }, lighting(data.S,layout,[],1));
    stage.rotate(15);
    stage.focus(at);
    expect(project).toHaveBeenCalledTimes(3);
    for (const [[a,b,left,right,light1,light2]] of project.mock.calls) {
      expect(b).toMatchObject({alias:'b',x:a.x-8,y:a.y+36});
      expect(light1.y-left.y).toBeCloseTo(-58);
      expect(light1.wallY).toBeCloseTo(left.y);
      expect(light2.wallY).toBeCloseTo(right.y);
    }
  } finally {
    stage.dispose();
    create.mockRestore();
  }
});

it('并发请求与再次进入共用解码结果，失败后可重试', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response('', {status: 404})).mockResolvedValueOnce(new Response(bytes));
  vi.stubGlobal('fetch', fetch);
  try {
    const load = () => loadRoom('retry.bin', new AbortController().signal);
    await expect(load()).rejects.toThrow();
    const first = load();
    expect(load()).toBe(first);
    expect(await load()).toBe(await first);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('风扇由布局关联的开关驱动，缺失、关闭、离线时均显示静止叶片', async () => {
  const { S } = await readRoom(bytes.buffer);
  const { layout } = roomLayout('living_room', [bulb])!;
  const fan = { alias: 'fan', type: 'fan', on: true, available: true } as Device;
  const state = (...devices: Device[]) => lighting(S, {
    ...layout, devices: [{ ...point, alias: fan.alias, fan: true }],
  }, devices, 0).fan;
  expect(state()).toBe(0);
  expect(state(fan)).toBe(1);
  expect(state({...fan, available: false})).toBe(0);
  expect(state({...fan, on: false} as Device)).toBe(0);
});

it('中断的模型请求不会影响同地址重试', async () => {
  const controller = new AbortController();
  const fetch = vi.fn().mockImplementationOnce(() => new Promise((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason));
  })).mockResolvedValueOnce(new Response(bytes));
  vi.stubGlobal('fetch', fetch);
  try {
    const first = loadRoom('abort.bin', controller.signal);
    controller.abort();
    const retry = loadRoom('abort.bin', new AbortController().signal);
    await expect(first).rejects.toThrow();
    expect((await retry).S.version).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('气流在 2.4 秒后隐藏，同色不重启，换色复用部件，减弱动态不启动', async () => {
  const scene = new Scene();
  const animate = vi.fn<(duration: number, draw: (t: number) => void, key: string) => void>();
  vi.spyOn(view, 'createView').mockReturnValue({
    scene, animate, renderer: {}, stop: vi.fn(), invalidate: vi.fn(), dispose: vi.fn(),
  } as unknown as ReturnType<typeof view.createView>);
  const motion = { matches: false };
  vi.stubGlobal('matchMedia', () => motion);
  const stage = room({ clientWidth: 0 } as HTMLCanvasElement, false, vi.fn(), vi.fn());
  try {
    const data = await readRoom(bytes.buffer);
    const { layout } = roomLayout('living_room', [bulb])!;
    const source = layout.devices.find(p => p.air)!;
    stage.set(data, layout, lighting(data.S, layout, [], .5));
    const play = (color: 'cool'|'warm') => stage.air(source.alias, source.air!, color);
    play('cool');
    expect(animate).toHaveBeenCalledWith(2400, expect.any(Function), 'air:' + source.alias);
    const flow = scene.children.at(-1) as Mesh;
    const draw = animate.mock.calls[0][1];
    draw(.5);
    expect(flow.visible).toBe(true);
    expect(flow.geometry.index?.count).toBe(24*40*6);
    play('cool');
    expect(animate).toHaveBeenCalledTimes(1);
    play('warm');
    expect(animate).toHaveBeenCalledTimes(2);
    expect(scene.children.at(-1)).toBe(flow);
    animate.mock.calls[1][1](1);
    expect(flow.visible).toBe(false);
    motion.matches = true;
    play('cool');
    expect(animate).toHaveBeenCalledTimes(2);
  } finally {
    stage.dispose();
    vi.unstubAllGlobals();
  }
});

it.each([0, 1])('深浅主题环境光、天空、灯光和曝光 day=%i', async day => {
  const { S } = await readRoom(bytes.buffer);
  const { layout } = roomLayout('living_room', [bulb])!;
  const light = lighting(S, layout, [bulb], day, false);
  const dark = lighting(S, layout, [bulb], day, true);
  for (const i of [0, 1, 2]) {
    expect(dark.k[i]).toEqual(light.k[i].map(x => x * (1 - .65 * day)));
    expect(dark.sky[i]).toBeCloseTo(light.sky[i] * (1 - .65 * day));
    expect(dark.c[3][i]).toBeCloseTo(light.k[3][i] * (1 - .2 * day));
    expect(light.c[3][i]).toBeCloseTo(light.k[3][i] * (1 - .45 * day));
  }
  expect(dark.ex).toBeCloseTo(1.5 + .25 * day * .35);
  expect(light.ex).toBeCloseTo(1.5 + .25 * day);
});
