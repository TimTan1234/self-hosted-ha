export function frameStats(times: number[]) {
  const frames = times.slice(2);
  const gaps = frames.slice(1).map((t,i) => t - frames[i]).sort((a,b) => a-b);
  if (!gaps.length) return;
  return {
    p95: Math.round(gaps[Math.ceil(gaps.length * .95)-1]),
    worst: Math.round(gaps[gaps.length-1]),
    fps: Math.round(1000 * gaps.length / (frames[frames.length-1] - frames[0])),
  };
}

export function browserName(ua: string) {
  const chrome = ua.match(/Chrome\/(\d+)/);
  const safari = ua.match(/Version\/(\d+).*Safari\//);
  const engine = chrome ? 'Chrome ' + chrome[1] : safari ? 'Safari ' + safari[1]
    : ua.match(/AppleWebKit\/\d+/)?.[0].replace('/', ' ');
  return [engine, ...ua.matchAll(/(?:ArkWeb|HuaweiBrowser)\/[\d.]+/gi)].filter(Boolean)
    .map(value => String(value).replace('/', ' ')).join(' · ') || ua;
}
