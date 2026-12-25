import { convert } from './convert.mjs';
import config from './mpv.json' with { type: 'json' };
const mid = [-860, 980];
const add = 420;
const ramp = 260;
const sm = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// k(x) = extra stretch, integrated numerically so the surface keeps its tangents
const N = 4000;
const lo = -2100;
const hi = 2100;
const cum = new Float64Array(N + 1);
const k = x => sm(mid[0], mid[0] + ramp, x) * (1 - sm(mid[1] - ramp, mid[1], x));
let tot = 0;
for (let i = 0; i < N; i++) {
  tot += k(lo + (i + .5) * (hi - lo) / N) * (hi - lo) / N;
  cum[i + 1] = tot;
}
const warp = x => {
  const t = (x - lo) / (hi - lo) * N;
  const i = Math.max(0, Math.min(N - 1, Math.floor(t)));
  return x + add * ((cum[i] + (cum[i + 1] - cum[i]) * (t - i)) / tot);
};
await convert(process.argv[2], config, process.argv[3], warp);
