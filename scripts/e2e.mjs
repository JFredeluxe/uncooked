// Drives the built app in a real browser against a fake Mistral/OpenRouter.
// Needs Playwright and a Chromium: node scripts/e2e.mjs (after `npm run build`).
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { GOOD_MISTRAL, GOOD_ROUTER, startFakeProvider } from '../server/test/fake-provider.ts';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.resolve(process.env.SHOTS_DIR ?? path.join(root, 'data/screenshots'));
mkdirSync(shots, { recursive: true });

const provider = await startFakeProvider({
  chunkDelay: 5,
  reply: (text) => {
    if (/due soon/.test(text)) {
      return "two things coming up:\n\n- **Econ quiz**, tomorrow at 10\n- **Bio lab report**, Friday at 11:59 PM\n\nwant a study block for tonight?";
    }
    if (/^yo/.test(text)) return "hey! what's on your plate this week?";
    return null;
  },
});

const dataDir = mkdtempSync(path.join(tmpdir(), 'uncooked-e2e-'));
const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://localhost:${port}`;
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'server/dist/index.js')], {
  env: {
    ...process.env, PORT: String(port), DATA_DIR: dataDir, WEB_DIR: path.join(root, 'web/dist'),
    MISTRAL_BASE_URL: provider.mistralBaseUrl, OPENROUTER_BASE_URL: provider.openrouterBaseUrl,
    // The fake provider is local; don't send it through a proxy.
    NO_PROXY: '127.0.0.1,localhost',
  },
});
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));

const waitFor = async (test, what) => {
  for (let i = 0; i < 100; i++) {
    const value = await test();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
};

const problems = [];
const watch = (page, name) => {
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(`${name}: ${m.text()}`));
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
};

const step = (text) => console.log('  ok', text);
let browser;
try {
  const code = await waitFor(() => log.match(/\b[A-Z2-9]{4}-[A-Z2-9]{4}\b/)?.[0], 'setup code');
  browser = await chromium.launch();

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, timezoneId: 'America/New_York',
    userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Mobile Safari/537.36',
  });
  const p = await phone.newPage();
  watch(p, 'phone');
  const shot = (page, name) => page.screenshot({ path: path.join(shots, `${name}.png`) });

  await p.goto(`${base}/#pair=${code}`);
  await p.getByRole('button', { name: 'Pair device' }).waitFor();
  await shot(p, '01-pairing');
  await p.getByRole('button', { name: 'Pair device' }).click();
  await p.getByRole('heading', { name: 'Wake Lyra up' }).waitFor();
  assert.equal(new URL(p.url()).hash, '');
  await shot(p, '02-no-key');
  step('pairs from a link');

  await p.getByRole('button', { name: 'Add a key' }).click();
  for (const [name, key] of [['Mistral', GOOD_MISTRAL], ['OpenRouter', GOOD_ROUTER]]) {
    await p.getByRole('button', { name: `Add ${name} key` }).click();
    await p.getByLabel(`${name} API key`).fill(key);
    await p.getByRole('button', { name: 'Save', exact: true }).first().click();
    await p.getByRole('button', { name: `Replace ${name} key` }).waitFor();
  }
  await p.getByText('Saved, ends in 1234').waitFor();
  await p.getByLabel('Monthly cap in dollars').fill('5');
  await p.getByLabel('Monthly cap in dollars').press('Enter');
  await p.getByText('Cap set to $5.00 a month').waitFor();
  await shot(p, '03-admin');
  assert.ok(!(await p.content()).includes(GOOD_MISTRAL), 'key must never reach the page');
  await p.getByRole('button', { name: 'Back to chat' }).click();
  step('saves both keys and a cap');

  await p.getByRole('heading', { name: "Hey, I'm Lyra" }).waitFor();
  await p.locator('.toast').waitFor({ state: 'hidden', timeout: 8000 });
  await p.getByRole('button', { name: 'Take a photo' }).waitFor();
  await shot(p, '04-welcome');
  const box = p.getByLabel('Message Lyra');
  const say = async (text) => {
    await box.fill(text);
    await p.getByRole('button', { name: 'Send', exact: true }).click();
  };

  await say('yo');
  await p.getByText("hey! what's on your plate this week?").waitFor();
  await say('remind me to email Prof. Lee');
  await p.getByText(/^Added, /).waitFor();
  await p.getByText('done, added it to your list').waitFor();
  step('chats and adds a task');

  // A real image, made in the page, run through the same resize path as a camera photo.
  const png = await p.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 2400; c.height = 1800;
    const g = c.getContext('2d');
    g.fillStyle = '#f4f1ff'; g.fillRect(0, 0, 2400, 1800);
    g.fillStyle = '#2a1663'; g.font = 'bold 150px sans-serif';
    ['BIO 201 syllabus', 'Lab report: Fri', 'Midterm: Jan 14'].forEach((t, i) => g.fillText(t, 160, 420 + i * 360));
    return c.toDataURL('image/png').split(',')[1];
  });
  await p.getByTestId('photo-input').setInputFiles({ name: 'syllabus.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await p.getByAltText('Photo 1').waitFor();
  await box.fill('what is on this');
  await shot(p, '05-photo-ready');
  await p.getByRole('button', { name: 'Send', exact: true }).click();
  await p.getByText('i can see 1 photo(s)').waitFor();
  const sent = provider.seen.at(-1).body.messages.at(-1).content[1].image_url.url;
  assert.match(sent, /^data:image\/jpeg;base64,/);
  const size = await p.locator('.photos img').first().evaluate((img) => [img.naturalWidth, img.naturalHeight]);
  assert.deepEqual(size, [1568, 1176]);
  step('resizes and sends a photo to the model');

  await p.getByRole('button', { name: 'Open photo 1' }).click();
  await p.getByAltText('Attached photo, full size').waitFor();
  await p.getByRole('button', { name: 'Close photo' }).click();

  await p.getByRole('button', { name: "What's due?" }).click();
  await p.getByText('want a study block for tonight?').waitFor();
  await shot(p, '06-chat');

  await p.getByRole('button', { name: /Change model/ }).click();
  const picker = p.getByRole('dialog', { name: 'Choose a texting model' });
  await picker.getByRole('button', { name: /^Mistral Mistral key/ }).waitFor();
  const order = await picker.locator('.group-title strong').allTextContents();
  assert.deepEqual(order, ['Mistral', 'GLM', 'DeepSeek', 'ChatGPT', 'Claude', 'Google']);
  assert.notEqual(await p.evaluate(() => document.activeElement?.tagName), 'INPUT', 'menu must not open the keyboard');
  await shot(p, '07-models');
  await picker.getByRole('button', { name: /^GLM/ }).click();
  const first = await picker.locator('.group-models .badge').first().getAttribute('aria-label');
  assert.equal(first, 'Mistral key');
  await shot(p, '08-models-glm');
  step('lists Mistral first in the picker');

  await picker.getByLabel('Search models').fill('ministral');
  await picker.getByRole('button', { name: /Ministral 3 3B/ }).click();
  await p.getByRole('button', { name: /Current model: Ministral 3 3B/ }).waitFor();
  await p.getByTestId('photo-input').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await p.getByText("Ministral 3 3B can't see photos.").waitFor();
  assert.ok(await p.getByRole('button', { name: 'Send', exact: true }).isDisabled());
  await shot(p, '09-cant-see');
  await p.getByRole('button', { name: 'Remove photo 1' }).click();
  step('warns when the model cannot see photos');

  await say('explode');
  await p.getByText(/Mistral is having problems/).waitFor();
  await p.getByRole('button', { name: 'Retry' }).waitFor();
  await shot(p, '10-error');
  step('shows provider errors with a retry');

  await p.getByRole('button', { name: /^Your list/ }).click();
  const list = p.getByRole('dialog', { name: 'Your list' });
  await list.getByLabel('New task').fill('Pay parking ticket');
  const day = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10);
  await list.getByLabel('Due date').fill(day);
  await list.getByRole('button', { name: 'Add', exact: true }).click();
  await list.getByText('Overdue').waitFor();
  await shot(p, '11-tasks');
  await list.getByRole('checkbox', { name: 'Pay parking ticket' }).click();
  await list.getByText('Done (1)').waitFor();
  await list.getByRole('button', { name: 'Back to chat' }).click();
  step('adds and completes tasks');

  // Second device: a computer paired by invite, kept in sync live.
  await p.getByRole('button', { name: 'Admin' }).click();
  await p.getByRole('button', { name: 'Pair a new device' }).click();
  await p.getByAltText('QR code that pairs a new device').waitFor();
  const link = await p.locator('.link').textContent();
  await p.locator('.invite').scrollIntoViewIfNeeded();
  await shot(p, '12-invite');

  const desktop = await browser.newContext({
    viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36',
  });
  const d = await desktop.newPage();
  watch(d, 'desktop');
  await d.goto(link);
  await d.getByRole('button', { name: 'Pair device' }).click();
  await d.getByRole('heading', { name: 'Uncooked' }).waitFor();
  await d.getByText('want a study block for tonight?').waitFor();
  await p.locator('.invite').waitFor({ state: 'detached' });
  await p.getByRole('button', { name: 'Back to chat' }).click();
  await d.getByRole('button', { name: /Current model/ }).click();
  await d.getByLabel('Search models').fill('haiku');
  await d.getByRole('button', { name: /Claude Haiku 5.5/ }).click();
  await p.getByRole('button', { name: /Current model: Claude Haiku 5.5/ }).waitFor();
  await d.getByLabel('Message Lyra').fill('sent from the computer');
  await d.getByLabel('Message Lyra').press('Enter');
  await p.getByText('you said: sent from the computer').waitFor();
  await d.getByText('you said: sent from the computer').waitFor();
  await shot(d, '13-desktop');
  await d.getByRole('button', { name: /Current model/ }).click();
  await shot(d, '14-desktop-models');
  await d.keyboard.press('Escape');
  await d.getByRole('button', { name: 'Admin' }).click();
  await shot(d, '15-desktop-admin');
  await d.keyboard.press('Escape');
  step('syncs messages and model choice between devices');

  // Removing a device signs it out immediately.
  await p.getByRole('button', { name: 'Admin' }).click();
  const remove = p.getByRole('button', { name: 'Remove Windows PC' });
  await remove.click();
  await p.getByRole('button', { name: 'Remove?' }).click();
  await d.getByRole('button', { name: 'Pair device' }).waitFor();
  step('removing a device signs it out');

  await p.getByRole('button', { name: 'Clear chat' }).click();
  await p.getByRole('button', { name: /Tap again/ }).click();
  await p.getByRole('button', { name: 'Back to chat' }).click();
  await p.getByRole('heading', { name: "Hey, I'm Lyra" }).waitFor();
  await p.reload();
  await p.getByRole('heading', { name: "Hey, I'm Lyra" }).waitFor();
  step('clears the chat and survives a reload');

  // The 500 from the fake provider and the removed device's 401s are expected.
  const unexpected = problems.filter((m) => !/401 \(Unauthorized\)|WebSocket/.test(m));
  assert.deepEqual(unexpected, [], 'no console errors or policy violations');
  step('no console errors');
  console.log(`\nAll browser checks passed. Screenshots: ${shots}`);
} catch (error) {
  console.error(error);
  console.error('browser problems:', problems);
  console.error('server log:', log);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
  await provider.close();
  rmSync(dataDir, { recursive: true, force: true });
}
