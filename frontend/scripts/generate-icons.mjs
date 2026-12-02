import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const ROOT_DIR = path.dirname(decodeURIComponent(new URL('../package.json', import.meta.url).pathname));
const ICONS_DIR = path.join(ROOT_DIR, 'public', 'icons');

function buildIconSvg({ size, maskable, rounded }) {
  const rx = rounded ? Math.round(size * 0.25) : 0;
  // Maskable icons keep key strokes inside the center ~66% safe zone so OS circular/squircle masks never clip.
  const padScale = maskable ? 0.66 : 0.84;
  const view = 64;
  const offset = (view * (1 - padScale)) / 2;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${view} ${view}" fill="none">
  <rect width="${view}" height="${view}" rx="${rounded ? 16 : 0}" fill="#151311" />
  ${rounded ? '<rect x="0.75" y="0.75" width="62.5" height="62.5" rx="15.25" stroke="#38322C" stroke-width="1.5" />' : ''}
  <g transform="translate(${offset.toFixed(2)}, ${offset.toFixed(2)}) scale(${padScale})">
    <path
      d="M12 29.5L32 13L52 29.5V48.5C52 49.8807 50.8807 51 49.5 51H14.5C13.1193 51 12 49.8807 12 48.5V29.5Z"
      stroke="#F5F0E8"
      stroke-width="3.6"
      stroke-linejoin="round"
    />
    <circle cx="32" cy="36.5" r="5.6" fill="#E85D2A" />
  </g>
</svg>`;
}

const TARGETS = [
  { file: 'icon-192.png', size: 192, maskable: false, rounded: true },
  { file: 'icon-512.png', size: 512, maskable: false, rounded: true },
  { file: 'icon-maskable-512.png', size: 512, maskable: true, rounded: false },
  { file: 'apple-touch-icon-180.png', size: 180, maskable: true, rounded: false },
];

async function main() {
  await mkdir(ICONS_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });

  try {
    for (const target of TARGETS) {
      const page = await browser.newPage({
        viewport: { width: target.size, height: target.size },
        deviceScaleFactor: 1,
      });
      const svg = buildIconSvg(target);
      await page.setContent(
        `<!doctype html><html><body style="margin:0;padding:0;overflow:hidden;background:transparent;">${svg}</body></html>`,
      );
      const outPath = path.join(ICONS_DIR, target.file);
      await page.locator('svg').screenshot({
        path: outPath,
        omitBackground: true,
      });
      await page.close();
      console.log(`Generated ${outPath} (${target.size}x${target.size})`);
    }
  } finally {
    await browser.close();
  }
}

await main();
