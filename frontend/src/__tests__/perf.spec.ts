import { expect, it } from 'vitest';
import { browserName, frameStats } from '@/utils/perf';

it('忽略前两帧，取最近秩的第 95 百分位和整段平均帧率', () => {
  const times = [0,500,1000];
  for (let i=20;i>0;i--) times.push(times.at(-1)!+i);
  expect(frameStats(times)).toEqual({p95:19,worst:20,fps:95});
  expect(frameStats(times.slice(0,-1))?.p95).toBe(20);
  expect(frameStats([0, 16, 32, 49.3])?.p95).toBe(17);
});
it.each([
  ['Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 Chrome/114.0.5735.57 Mobile Safari/537.36','Chrome 114'],
  ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Version/17.2 Mobile/15E148 Safari/604.1','Safari 17'],
  ['Mozilla/5.0 (OpenHarmony) AppleWebKit/537.36 Chrome/114.0.0.0 HuaweiBrowser/15.0.2 ArkWeb/4.1.2 Safari/537.36','Chrome 114 · HuaweiBrowser 15.0.2 · ArkWeb 4.1.2'],
])('解析 %s', (ua,name) => expect(browserName(ua)).toBe(name));
