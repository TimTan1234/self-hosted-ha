// node scripts/icon.mjs : draws the app icon (an open room at night with one lamp on, like the 3D rooms) and writes
// frontend/public/favicon.svg and frontend/public/icons/*.png. The light on each surface falls off with the distance to the lamp.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '../frontend/node_modules/@playwright/test/index.mjs';

const S = 512, W = 1, H = .8, AZ = Math.PI / 4, EL = 32 * Math.PI / 180;
const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1], O = [0, 0, 0];
const hex = c => '#' + c.map(v => Math.round(255 * v).toString(16).padStart(2, '0')).join('');

/** scale: width of the room in the icon. round: draw the rounded tile. small: coarser parts for a browser tab. */
function icon({ scale, round, small }) {
  const T = small ? .07 : .05, R = small ? .17 : .108, lamp = small ? [.56, .44, .3] : [.6, .47, .27], [lx, ly, lz] = lamp;
  const raw = ([x, y, z]) => [(x - z) * Math.cos(AZ), (x + z) * Math.sin(AZ) * Math.sin(EL) - y * Math.cos(EL)];
  const ends = [-T, W].flatMap(x => [-T, H].flatMap(y => [-T, W].map(z => raw([x, y, z]))));
  const lo = [0, 1].map(i => Math.min(...ends.map(p => p[i]))), hi = [0, 1].map(i => Math.max(...ends.map(p => p[i])));
  const f = scale * S / Math.max(hi[0] - lo[0], hi[1] - lo[1]);
  const P = p => raw(p).map((v, i) => S / 2 + (v - (lo[i] + hi[i]) / 2) * f);
  const n = v => +v.toFixed(1);
  const path = (...q) => 'M' + q.map(p => P(p).map(n).join(' ')).join('L') + 'Z';
  const matrix = (o, a, b) => {
    const c = P(o), to = d => P(o.map((v, i) => v + d[i])).map((v, i) => +(v - c[i]).toFixed(2));
    return `gradientUnits="userSpaceOnUse" gradientTransform="matrix(${[...to(a), ...to(b), ...c.map(n)].join(' ')})"`;
  };
  const tone = e => hex([[1, .032], [.715, .031], [.48, .04]].map(([l, dark]) => (1 - Math.exp(-(e * l + dark))) ** (1 / 1.95)));
  const light = (id, m, d, gain) => `<radialGradient id="${id}" cx="0" cy="0" r="1.25" ${m}>` + [0, .06, .12, .18, .26, .36, .48, .62, .8, 1].map(t =>
    `<stop offset="${t}" stop-color="${tone(gain * (d ** 3 / (d * d + (1.25 * t) ** 2) ** 1.5 + .085 / (1 + 2.4 * t)))}"/>`).join('') + '</radialGradient>';
  const crease = (id, m, w, o) => `<linearGradient id="${id}" x2="${w}" ${m}>` + [[0, o], [.45, o / 3], [1, 0]].map(([t, a]) =>
    `<stop offset="${t}" stop-color="#2A170B" stop-opacity="${+a.toFixed(2)}"/>`).join('') + '</linearGradient>';
  const fill = (d, c) => `<path d="${d}" fill="${c}"/>`;

  const right = path(O, [W, 0, 0], [W, H, 0], [0, H, 0]), left = path(O, [0, 0, W], [0, H, W], [0, H, 0]), floor = path(O, [W, 0, 0], [W, 0, W], [0, 0, W]);
  const box = (y, z, h, w) => path([0, y, z], [0, y, z + w], [0, y + h, z + w], [0, y + h, z]);
  const window = small ? fill(box(.31, .4, .3, .36), 'url(#sky)')
    : fill(box(.294, .384, .352, .412), '#F6E3CB') + fill([.31, .48].flatMap(y => [.4, .6].map(z => box(y, z, .15, .18))).join(''), 'url(#sky)');
  const [bx, by] = P(lamp).map(n), [fx, fy] = P([lx, 0, lz]).map(n), r = n(R * f), tile = `<rect width="${S}" height="${S}"${round ? ' rx="114"' : ''} fill=`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}">
<defs>
<linearGradient id="bg" x2="0" y2="1"><stop stop-color="#1C1F26"/><stop offset="1" stop-color="#0A0B0D"/></linearGradient>
<linearGradient id="sky" x2="0" y2="1"><stop stop-color="#1B2A52"/><stop offset="1" stop-color="#4866A6"/></linearGradient>
<radialGradient id="spill" cy=".6" r=".52"><stop stop-color="#FFB970" stop-opacity=".3"/><stop offset="1" stop-color="#FFB970" stop-opacity="0"/></radialGradient>
<radialGradient id="halo"><stop offset=".2" stop-color="#FFE7C0" stop-opacity=".95"/><stop offset=".46" stop-color="#FFD596" stop-opacity=".3"/><stop offset="1" stop-color="#FFC47A" stop-opacity="0"/></radialGradient>
${light('r', matrix([lx, ly, 0], X, Y), lz, 2.6)}
${light('l', matrix([0, ly, lz], Z, Y), lx * .75, .95)}
${light('f', matrix([lx, 0, lz], X, Z), ly * .8, 1.25)}
${crease('r1', matrix(O, X, Y), .17, .3)}${crease('r2', matrix(O, Y, X), .13, .22)}
${crease('l1', matrix(O, Z, Y), .17, .3)}${crease('l2', matrix(O, Y, Z), .13, .22)}
${crease('f1', matrix(O, X, Z), .17, .3)}${crease('f2', matrix(O, Z, X), .17, .3)}
</defs>
${tile}"url(#bg)"/>${tile}"url(#spill)"/>
${fill(path([W, -T, -T], [W, H, -T], [W, H, 0], [W, 0, 0], [W, 0, W], [W, -T, W]), '#2B303E')}${fill(path([-T, -T, W], [-T, H, W], [0, H, W], [0, 0, W], [W, 0, W], [W, -T, W]), '#20242F')}
${[right, left, floor].map((d, i) => ['', '1', '2'].map(k => fill(d, `url(#${'rlf'[i]}${k})`)).join('')).join('\n')}
${window}
${fill(path([-T, H, -T], [W, H, -T], [W, H, 0], [0, H, 0], [0, H, W], [-T, H, W]), '#434A5D')}
<circle cx="${bx}" cy="${by}" r="${n(2.6 * r)}" fill="url(#halo)"/>
<path d="M${fx} ${fy}V${by}" stroke="#3E2F22" stroke-width="${n((small ? .045 : .024) * f)}"/><ellipse cx="${fx}" cy="${fy}" rx="${n((small ? .11 : .074) * f)}" ry="${n((small ? .06 : .04) * f)}" fill="#3E2F22"/>
<circle cx="${bx}" cy="${by}" r="${r}" fill="#FFFAF0"/>
</svg>
`;
  return { svg, reach: Math.max(...ends.map(p => Math.hypot(...p.map((v, i) => (v - (lo[i] + hi[i]) / 2) * f)))) / S };
}

const at = path => fileURLToPath(new URL('../frontend/public/' + path, import.meta.url));
const maskable = icon({ scale: .66 });
assert(maskable.reach <= .4, 'the room leaves the safe circle of a maskable icon');
const full = icon({ scale: .78, round: true }).svg;
writeFileSync(at('favicon.svg'), icon({ scale: .88, round: true, small: true }).svg);
const browser = await chromium.launch();
try {
  for (const [name, size, svg] of [['icon-512', 512, full], ['icon-192', 192, full], ['icon-maskable-512', 512, maskable.svg], ['apple-touch-icon-180', 180, icon({ scale: .74 }).svg]]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<body style="margin:0"><img width="${size}" height="${size}" style="display:block" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`);
    await page.locator('img').evaluate(img => img.decode());
    await page.screenshot({ path: at(`icons/${name}.png`), omitBackground: true });
    await page.close();
  }
} finally {
  await browser.close();
}
