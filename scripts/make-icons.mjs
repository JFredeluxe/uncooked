// Draws the app icons (the Lyra orb) and writes them to web/public/icons.
// Run with Playwright installed: node scripts/make-icons.mjs
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');

const orb = (radius) => `
  <defs>
    <radialGradient id="o" cx="0.32" cy="0.28" r="0.82">
      <stop offset="0" stop-color="#E9DDFF"/><stop offset="0.22" stop-color="#9A6BFF"/>
      <stop offset="0.56" stop-color="#2A1663"/><stop offset="0.82" stop-color="#6D3BEA"/>
      <stop offset="1" stop-color="#C4A5FF"/>
    </radialGradient>
    <radialGradient id="g">
      <stop offset="0.55" stop-color="#8C5AFF" stop-opacity="0.75"/><stop offset="1" stop-color="#8C5AFF" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <circle cx="256" cy="256" r="${radius * 1.45}" fill="url(#g)"/>
  <circle cx="256" cy="256" r="${radius}" fill="url(#o)"/>
  <path d="M ${256 - radius * 0.66} 256 A ${radius * 0.66} ${radius * 0.46} 0 0 1 ${256 + radius * 0.66} 256"
        transform="rotate(-28 256 256)" fill="none" stroke="#fff" stroke-opacity="0.75"
        stroke-width="${radius * 0.05}" stroke-linecap="round"/>`;

const svg = (corner, radius) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${corner}" fill="#121020"/>${orb(radius)}</svg>\n`;

const out = new URL('../web/public/icons/', import.meta.url);
writeFileSync(new URL('icon.svg', out), svg(112, 164));

const browser = await chromium.launch();
const page = await browser.newPage();
for (const [file, size, corner, radius] of [
  ['icon-192.png', 192, 112, 164],
  ['icon-512.png', 512, 112, 164],
  ['maskable-512.png', 512, 0, 138],
  ['apple-touch-icon.png', 180, 0, 156],
]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg(corner, radius)}`);
  await page.screenshot({ path: fileURLToPath(new URL(file, out)), omitBackground: true });
}
await browser.close();
console.log('icons written');
