// Draws the app icons (the Lyra constellation) and writes them to web/public/icons.
// Run with Playwright installed: node scripts/make-icons.mjs
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');

// The same stars as the app (web/src/components/ui.tsx), on a 100 x 100 grid.
const STARS = [[63, 17, 7], [81, 27, 3.6], [57, 40, 4], [38, 49, 3.8], [24, 83, 4.4], [44, 75, 4]];
const THREADS = 'M63 17L81 27 57 40 63 17M57 40L38 49 24 83 44 75 57 40';

/** `scale` is how much of the 512 square the constellation fills. */
const art = (scale) => {
  const size = 512 * scale;
  const k = size / 100;
  const x = (512 - size) / 2 - 3 * k; // the shape sits a little right of centre
  const y = (512 - size) / 2;
  return `<g transform="translate(${x} ${y}) scale(${k})">
    <circle cx="63" cy="17" r="15" fill="url(#glow)"/>
    <path d="${THREADS}" fill="none" stroke="#fff" stroke-opacity="0.6" stroke-width="2" stroke-linejoin="round"/>
    ${STARS.map(([cx, cy, r]) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="#fff"/>`).join('')}
  </g>`;
};

const svg = (corner, scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <radialGradient id="sky" cx="0.3" cy="0.24" r="0.95">
      <stop offset="0" stop-color="#A887FF"/><stop offset="0.45" stop-color="#6A3DF0"/><stop offset="1" stop-color="#241465"/>
    </radialGradient>
    <radialGradient id="glow"><stop offset="0.2" stop-color="#fff" stop-opacity="0.55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="512" height="512" rx="${corner}" fill="url(#sky)"/>
  ${art(scale)}
</svg>\n`;

const out = new URL('../web/public/icons/', import.meta.url);
writeFileSync(new URL('icon.svg', out), svg(116, 0.74));

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [file, size, corner, scale] of [
  ['icon-192.png', 192, 116, 0.74],
  ['icon-512.png', 512, 116, 0.74],
  ['maskable-512.png', 512, 0, 0.6],
  ['apple-touch-icon.png', 180, 0, 0.68],
]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg(corner, scale)}`);
  await page.screenshot({ path: fileURLToPath(new URL(file, out)), omitBackground: true });
}
await browser.close();
console.log('icons written');
