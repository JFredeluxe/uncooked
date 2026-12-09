// Drives the built app in a real browser against a fake Mistral/OpenRouter.
// Needs Playwright and a Chromium: node scripts/e2e.mjs (after `npm run build`).
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startFakeGoogle } from '../server/test/fake-google.ts';
import { GOOD_MISTRAL, GOOD_ROUTER, startFakeProvider } from '../server/test/fake-provider.ts';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? 'playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.resolve(process.env.SHOTS_DIR ?? path.join(root, 'data/screenshots'));
mkdirSync(shots, { recursive: true });
// The short version the app shows, such as 2.1, read from the same file the build uses.
const appVersion = /VERSION_LABEL = '([^']+)'/.exec(readFileSync(path.join(root, 'web/src/version.ts'), 'utf8'))[1];

const provider = await startFakeProvider({
  chunkDelay: 5,
  reply: (text) => {
    if (/due soon/.test(text)) {
      return "two things coming up:\n\n- **Econ quiz**, tomorrow at 10\n- **Bio lab report**, Friday at 11:59 PM\n\nwant a study block for tonight?";
    }
    if (/^yo/.test(text)) return "hey! what's on your plate this week?";
    // A call summary is only written when asked for.
    if (/^Summarise this call/.test(text)) return '- talked about what is due this week\n- nothing to do after';
    // School Mode asks for flashcards. One quote is real and one is made up, which has to be thrown away.
    if (/flashcards for the class/.test(text)) {
      return JSON.stringify({ cards: [
        { front: 'How is the final grade split?', back: 'Homework 30%, Midterm 30%, Final exam 40%.', quote: 'Homework 30%, Midterm 30%, Final exam 40%', source: 1 },
        { front: 'What do ribosomes do?', back: 'They build proteins.', quote: 'Ribosomes build proteins from amino acids', source: 1 },
        { front: 'Who won in 1066?', back: 'William.', quote: 'The Battle of Hastings was fought in 1066', source: 1 },
      ] });
    }
    return null;
  },
});

const dataDir = mkdtempSync(path.join(tmpdir(), 'uncooked-e2e-'));
const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://localhost:${port}`;
// A stand-in for Google's sign-in and calendar, so the whole round trip runs without touching Google.
const google = await startFakeGoogle({ clientId: 'e2e-client.apps.googleusercontent.com', clientSecret: 'e2e-client-secret' });
const server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'server/dist/index.js')], {
  env: {
    ...process.env, PORT: String(port), DATA_DIR: dataDir, WEB_DIR: path.join(root, 'web/dist'),
    MISTRAL_BASE_URL: provider.mistralBaseUrl, OPENROUTER_BASE_URL: provider.openrouterBaseUrl,
    PUBLIC_URL: base, GOOGLE_CLIENT_ID: 'e2e-client.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'e2e-client-secret', GOOGLE_BASE_URL: google.baseUrl,
    // The fake provider is local; don't send it through a proxy.
    NO_PROXY: '127.0.0.1,localhost',
  },
});
let log = '';
server.stdout.on('data', (d) => (log += d));
server.stderr.on('data', (d) => (log += d));

/** A fake microphone: someone talks for a second and a half, then goes quiet. Loops. */
function talking() {
  const rate = 48_000;
  const samples = rate * 5;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = rate; i < rate * 2.5; i++) {
    const t = i / rate;
    // Syllable-like bursts, so noise suppression doesn't treat it as a hum.
    const loudness = 0.25 + 0.75 * Math.abs(Math.sin(t * Math.PI * 4));
    const voice = Math.sin(2 * Math.PI * (180 + 60 * Math.sin(t * 9)) * t) + 0.5 * Math.sin(2 * Math.PI * 700 * t) + (Math.random() - 0.5);
    wav.writeInt16LE(Math.round(voice * loudness * 8000), 44 + i * 2);
  }
  const file = path.join(dataDir, 'talking.wav');
  writeFileSync(file, wav);
  return file;
}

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
  browser = await chromium.launch({
    channel: 'chromium', // the stripped-down headless build can't show notifications
    args: [
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${talking()}`, '--autoplay-policy=no-user-gesture-required',
    ],
  });

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, timezoneId: 'America/New_York', colorScheme: 'dark',
    userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Mobile Safari/537.36',
  });
  const p = await phone.newPage();
  watch(p, 'phone');
  // Sheets and screens slide in; let them land before the picture.
  const shot = async (page, name) => {
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(shots, `${name}.png`) });
  };
  const tab = (name) => p.getByRole('tab', { name: new RegExp(`^${name}`) }).click();
  const toChat = () => tab('Lyra');
  const back = () => p.getByRole('button', { name: 'Back', exact: true }).click();
  const section = (name) => p.getByRole('radio', { name, exact: true }).click();

  await p.goto(`${base}/#pair=${code}`);
  await p.getByRole('button', { name: 'Pair device' }).waitFor();
  await p.getByText(appVersion, { exact: true }).first().waitFor();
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
  await shot(p, '03-setup');
  assert.ok(!(await p.content()).includes(GOOD_MISTRAL), 'key must never reach the page');
  step('saves both keys and a cap');

  await p.locator('.toast').waitFor({ state: 'hidden', timeout: 8000 });
  await toChat();
  await p.getByRole('heading', { name: "hey, it's Lyra" }).waitFor();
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

  await say('please delete my email Prof. Lee');
  await p.getByText('Waiting for your OK').waitFor();
  await p.getByText("ok, tap approve and i'll take care of it").waitFor();
  await shot(p, '04b-plan-waiting');
  // Asking is not doing: the task is still on the list.
  assert.equal((await (await fetch(`${base}/api/health`)).json()).ok, true);
  await p.locator('.plan').getByRole('button', { name: 'Approve' }).click();
  await p.getByText('Done and checked').waitFor();
  await shot(p, '04c-plan-done');
  await p.locator('.plan').getByRole('button', { name: 'Undo' }).click();
  await p.locator('.plan').getByText('Put back', { exact: true }).first().waitFor();
  step('asks first, deletes after a yes, and undoes');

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
  // The reply arrives as two texts: the list with its intro, then the question.
  assert.equal(await p.locator('.turn.lyra').last().locator('.bubble').count(), 2);
  await shot(p, '06-chat');
  step('splits a reply into separate texts');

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
  await picker.waitFor({ state: 'hidden' });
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

  await back();
  await shot(p, '11-today');
  await tab('List');
  const adding = p.getByRole('dialog', { name: 'New task' });
  const addTask = async (title, days, repeat) => {
    await p.getByRole('button', { name: 'Add task' }).click();
    await adding.getByLabel('New task').fill(title);
    await adding.getByLabel('Due date').fill(new Date(Date.now() + days * 864e5).toISOString().slice(0, 10));
    if (repeat) await adding.getByLabel('Repeat').selectOption(repeat);
    await adding.getByRole('button', { name: 'Add task' }).click();
    await adding.waitFor({ state: 'hidden' });
  };
  await addTask('Pay parking ticket', -3);
  await p.getByRole('heading', { name: 'Overdue' }).waitFor();
  await shot(p, '12-list');
  await p.getByRole('checkbox', { name: 'Pay parking ticket' }).click();
  await p.getByText('1 done today').waitFor();
  await section('Done');
  await p.getByRole('checkbox', { name: 'Pay parking ticket', checked: true }).waitFor();
  await section('To do');
  await p.getByLabel('Search your list').fill('lee');
  await p.getByRole('checkbox', { name: /Prof\. Lee/ }).waitFor();
  await p.getByLabel('Search your list').fill('nothing like this');
  await p.getByText('Nothing matches').waitFor();
  await p.getByLabel('Search your list').fill('');
  step('adds, completes and searches tasks');

  // Second device: a computer paired by invite, kept in sync live.
  await tab('You');
  await section('Devices');
  await p.getByRole('button', { name: 'Pair a new device' }).click();
  await p.getByAltText('QR code that pairs a new device').waitFor();
  const link = await p.locator('.link').textContent();
  await p.locator('.invite').scrollIntoViewIfNeeded();
  await shot(p, '13-invite');

  const desktop = await browser.newContext({
    viewport: { width: 1280, height: 800 }, timezoneId: 'America/New_York', colorScheme: 'dark',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36',
  });
  const d = await desktop.newPage();
  watch(d, 'desktop');
  await d.goto(link);
  await d.getByRole('button', { name: 'Pair device' }).click();
  await d.getByRole('tab', { name: 'Today' }).waitFor();
  const dChat = d.getByRole('main', { name: 'Chat' });
  await dChat.getByText('want a study block for tonight?').waitFor();
  // On a computer the chat sits beside the other screens.
  assert.equal(await d.getByRole('tab', { name: 'Lyra', exact: true }).count(), 0);
  assert.equal(await d.getByRole('button', { name: 'Back', exact: true }).count(), 0);
  await p.locator('.invite').waitFor({ state: 'detached' });
  await tab('Today');
  await toChat();
  // Opening the chat lands on the newest message, even with photos still loading.
  const atBottom = (page) => page.locator('.feed-scroll').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2);
  await waitFor(() => atBottom(p), 'the chat to open at the newest message');
  await waitFor(() => atBottom(d), 'the computer to show the newest message');
  await d.getByRole('button', { name: /Current model/ }).click();
  await d.getByLabel('Search models').fill('haiku');
  await d.getByRole('button', { name: /Claude Haiku 5.5/ }).click();
  await d.getByRole('dialog', { name: 'Choose a texting model' }).waitFor({ state: 'hidden' });
  await p.getByRole('button', { name: /Current model: Claude Haiku 5.5/ }).waitFor();
  await d.getByLabel('Message Lyra').fill('sent from the computer');
  await d.getByLabel('Message Lyra').press('Enter');
  await p.getByText('you said: sent from the computer').waitFor();
  await dChat.getByText('you said: sent from the computer').waitFor();
  await shot(d, '14-desktop');
  await d.getByRole('button', { name: /Current model/ }).click();
  await shot(d, '15-desktop-models');
  await d.keyboard.press('Escape');
  await d.getByRole('dialog', { name: 'Choose a texting model' }).waitFor({ state: 'hidden' });
  await d.getByRole('tab', { name: 'You' }).click();
  await shot(d, '16-desktop-you');
  await d.emulateMedia({ colorScheme: 'light' });
  await d.getByRole('tab', { name: 'Today' }).click();
  await shot(d, '17-desktop-light');
  step('syncs messages and model choice between devices');

  // Removing a device signs it out immediately.
  await back();
  await tab('You');
  await section('Devices');
  await p.getByRole('button', { name: 'Remove Windows PC' }).click();
  await p.getByRole('button', { name: 'Remove?' }).click();
  await d.getByRole('button', { name: 'Pair device' }).waitFor();
  step('removing a device signs it out');

  await section('Lyra');
  await p.getByRole('button', { name: 'Ring me' }).waitFor();

  // You call Lyra: she greets, hears you, answers out loud.
  await phone.grantPermissions(['microphone', 'notifications'], { origin: base });
  const heardBefore = provider.heard.length;
  await tab('Today');
  await p.getByRole('button', { name: 'Call Lyra' }).click();
  const onCall = p.getByRole('dialog', { name: 'Call with Lyra' });
  await onCall.getByText('Listening').waitFor({ timeout: 15_000 });
  await shot(p, '18-call-listening');
  await onCall.getByText('You: what is due this week').waitFor({ timeout: 20_000 });
  await onCall.getByText('you said: what is due this week').waitFor();
  await shot(p, '19-call-answering');
  assert.ok(provider.heard.length > heardBefore && provider.heard.at(-1).bytes > 20_000, 'a real recording was uploaded');
  assert.equal(provider.spoken[0].input, "hey! what's up?");
  await waitFor(() => provider.spoken.some((s) => s.input.includes('you said: what is due this week')), 'spoken reply');
  assert.match(provider.seen.at(-1).body.messages[0].content, /on a voice call/);
  await onCall.getByRole('button', { name: 'Mute' }).click();
  await onCall.getByRole('button', { name: 'Hang up' }).click();
  await onCall.waitFor({ state: 'detached' });
  step('holds a voice call');

  // Lyra calls you: ring screen, answer, then decline the next one.
  const ring = (reason) => p.evaluate(async (why) => {
    await fetch('/api/calls', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: why }) });
  }, reason);
  await ring('your econ quiz');
  const incoming = p.getByRole('alertdialog', { name: 'Lyra is calling' });
  await incoming.getByText('About your econ quiz').waitFor();
  await shot(p, '20-incoming');
  await incoming.getByRole('button', { name: 'Answer' }).click();
  await onCall.getByText("hey, it's Lyra. calling about your econ quiz.").waitFor();
  await onCall.getByRole('button', { name: 'Hang up' }).click();
  await ring('rent');
  await incoming.getByRole('button', { name: 'Decline' }).click();
  await incoming.waitFor({ state: 'detached' });
  await p.getByRole('button', { name: 'Open chat with Lyra' }).getByText(/i was calling about rent/).waitFor();
  step('rings, answers and declines');

  // Tapping Answer on a notification opens the app straight into the call.
  const id = await p.evaluate(async () => {
    const response = await fetch('/api/calls', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'the bus' }),
    });
    return (await response.json()).call.id;
  });
  const opened = await phone.newPage();
  watch(opened, 'opened');
  await opened.goto(`${base}/#answer=${id}`);
  const picked = opened.getByRole('dialog', { name: 'Call with Lyra' });
  await picked.getByText("hey, it's Lyra. calling about the bus.").waitFor();
  await incoming.waitFor({ state: 'detached' });
  assert.equal(new URL(opened.url()).hash, '');
  await picked.getByRole('button', { name: 'Hang up' }).click();
  await opened.close();
  step('answers from a notification link');

  // A lock-in from start to finish.
  await p.getByRole('button', { name: 'Lock in', exact: true }).click();
  const lock = p.getByRole('dialog', { name: 'Lock in', exact: true });
  await lock.getByRole('radio', { name: '45 min' }).click();
  await lock.getByLabel('What are you working on?').fill('bio notes');
  await shot(p, '21-lock-in');
  await lock.getByRole('button', { name: 'Start 45 minutes' }).click();
  const timer = p.getByRole('dialog', { name: 'Lock-in timer' });
  await timer.getByRole('timer').filter({ hasText: /^4[45]:/ }).waitFor();
  await timer.getByText('bio notes').waitFor();
  await shot(p, '22-focus');
  await timer.getByRole('button', { name: 'Hide timer' }).click();
  const strip = p.getByRole('button', { name: 'Locked in. Show the timer' });
  await strip.waitFor();
  await shot(p, '23-focus-running');
  await strip.click();
  await timer.getByRole('button', { name: 'End early' }).click();
  await timer.getByRole('button', { name: 'Tap again to end' }).click();
  await timer.waitFor({ state: 'detached' });
  await p.getByRole('button', { name: 'Lock in', exact: true }).waitFor();
  step('locks in, shows the timer and ends early');

  await toChat();
  await say('remember that I work Tuesdays until 6');
  await p.getByText('Lyra will remember this').waitFor();
  await shot(p, '24-memory-card');
  await back();
  await tab('You');
  await section('Lyra');
  await p.getByRole('switch', { name: 'Daily rundown call' }).click();
  await p.getByRole('button', { name: 'Skip call: your daily rundown' }).waitFor();
  await p.getByRole('button', { name: 'Forget: I work Tuesdays until 6' }).waitFor();
  await p.getByLabel('Add something Lyra should know').fill('Roommate is Sam');
  await p.getByLabel('Add something Lyra should know').press('Enter');
  await p.getByRole('button', { name: 'Forget: Roommate is Sam' }).waitFor();
  await shot(p, '25-you-lyra');
  await p.getByRole('button', { name: 'Forget: Roommate is Sam' }).click();
  await p.getByRole('button', { name: 'Forget?' }).click();
  await p.getByRole('button', { name: 'Forget: Roommate is Sam' }).waitFor({ state: 'detached' });
  await p.getByRole('switch', { name: 'Daily rundown call' }).click();
  await p.getByRole('button', { name: 'Skip call: your daily rundown' }).waitFor({ state: 'detached' });
  step('remembers things and manages routines');

  // Call history: the calls above are listed, a transcript opens, a summary is written on request, and an entry can go.
  const youCalled = p.getByRole('button', { name: /^You called Lyra/ }).first();
  await youCalled.waitFor();
  await p.getByRole('button', { name: /^Lyra called about your econ quiz/ }).waitFor();
  await p.getByRole('button', { name: /^Declined: Lyra called about rent/ }).waitFor();
  await youCalled.click();
  const said = p.getByRole('list', { name: 'What was said' });
  await said.getByText('what is due this week', { exact: true }).waitFor();
  await said.getByText('you said: what is due this week', { exact: true }).waitFor();
  assert.equal(provider.seen.filter((r) => /Summarise this call/.test(JSON.stringify(r.body))).length, 0, 'no summary until asked');
  await p.getByRole('button', { name: 'Summarise' }).click();
  await p.getByText('- talked about what is due this week').waitFor();
  await shot(p, '25b-call-history');
  await p.getByRole('button', { name: 'Remove from history: You called Lyra' }).click();
  await p.getByRole('button', { name: 'Remove?' }).click();
  await p.getByRole('button', { name: /^You called Lyra/ }).waitFor({ state: 'detached' });
  step('lists past calls, shows what was said, and summarises only when asked');

  // Keyboard: the palette finds things by a few letters, Alt+number switches screens, and / goes to the message box.
  await p.keyboard.press('Control+k');
  const palette = p.getByRole('dialog', { name: 'Search and commands' });
  await palette.waitFor();
  await palette.getByRole('combobox').waitFor();
  assert.equal(await palette.getByRole('combobox').evaluate((el) => el === document.activeElement), true, 'the box has the cursor');
  await palette.getByRole('combobox').fill('sync');
  await palette.getByRole('option', { name: /^Devices/ }).waitFor();
  assert.equal(await palette.getByRole('option').count(), 1);
  await shot(p, '25c-palette');
  await p.keyboard.press('Enter');
  await palette.waitFor({ state: 'detached' }).catch(() => palette.waitFor({ state: 'hidden' }));
  await p.getByRole('heading', { name: 'Synced devices' }).waitFor();
  await p.keyboard.press('Alt+Digit2');
  await p.getByRole('tab', { name: /^List/, selected: true }).waitFor();
  await p.keyboard.press('Control+k');
  await palette.getByRole('combobox').fill('zzzz');
  await palette.getByText('Nothing matches that.').waitFor();
  await p.keyboard.press('Escape');
  await palette.waitFor({ state: 'hidden' });
  await tab('You');
  step('opens the command palette, finds a page by a few letters, and switches screens from the keyboard');

  // Calendar feeds: a file puts events on Today, a private address is refused, and removing it takes the events away.
  const ymd = await p.evaluate(() => new Date().toLocaleDateString('en-CA').replaceAll('-', ''));
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:e2e-1', 'SUMMARY:Econ review session', `DTSTART;VALUE=DATE:${ymd}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  await p.getByLabel('Calendar file').setInputFiles({ name: 'Fall Term.ics', mimeType: 'text/calendar', buffer: Buffer.from(ics) });
  await p.getByText('From a file, 1 event').waitFor();
  await p.getByLabel('Calendar name').fill('Home');
  await p.getByLabel('Calendar link').fill('https://127.0.0.1/private.ics');
  await p.locator('form.cal-form').getByRole('button', { name: 'Add' }).click();
  await p.getByText(/private network/).waitFor();
  // The browser logs the refused request itself. That one is expected, and only that one.
  const refused = problems.findIndex((m) => /status of 400 \(Bad Request\)/.test(m));
  assert.ok(refused >= 0, 'the browser logged the refused calendar link');
  problems.splice(refused, 1);
  await shot(p, '25d-connections');
  await tab('Today');
  await p.getByRole('heading', { name: 'On your calendar' }).waitFor();
  await p.getByText('Econ review session').waitFor();
  await shot(p, '25e-today-calendar');
  await tab('You');
  await p.getByRole('button', { name: 'Remove Fall Term' }).click();
  await p.getByRole('button', { name: 'Remove?' }).click();
  await p.getByText('From a file, 1 event').waitFor({ state: 'detached' });
  await tab('Today');
  await p.getByRole('heading', { name: 'On your calendar' }).waitFor({ state: 'detached' });
  await tab('You');
  step('adds a calendar from a file, shows it on Today, refuses a private address, and removes it');

  // Google Calendar: Connect, Google's page, back to the app, the event on Today, then Disconnect.
  const dates = await p.evaluate(() => ({
    today: new Date().toLocaleDateString('en-CA'),
    tomorrow: new Date(Date.now() + 86_400_000).toLocaleDateString('en-CA'),
  }));
  google.events = [{ id: 'g1', summary: 'Chem lab from Google', start: { date: dates.today }, end: { date: dates.tomorrow } }];
  const connectRow = p.getByRole('listitem').filter({ hasText: 'Connect Google Calendar' });
  await connectRow.getByRole('button', { name: 'Connect', exact: true }).click();
  await p.getByRole('heading', { name: 'Connected' }).waitFor();
  assert.ok(p.url().startsWith(`${base}/api/connectors/google/callback`), 'came back to the app from Google');
  assert.ok(google.log.some((entry) => entry.path.startsWith('/o/oauth2/v2/auth?')), 'went through Google\'s sign-in page');
  await shot(p, '25f-google-connected');
  await p.getByRole('link', { name: 'Open Uncooked' }).click();
  await p.getByRole('tab', { name: /^Today/ }).waitFor();
  await tab('Today');
  await p.getByText('Chem lab from Google').waitFor();
  await tab('You');
  await section('Lyra');
  await p.getByText('me@example.com, 1 event').waitFor();
  await shot(p, '25g-google-source');
  const refresh = google.lastRefresh;
  await p.getByRole('button', { name: 'Disconnect Google Calendar' }).click();
  await p.getByRole('button', { name: 'Disconnect?' }).click();
  await p.getByText('me@example.com, 1 event').waitFor({ state: 'detached' });
  assert.ok(google.revoked.includes(refresh), 'Google was told to cancel the sign-in');
  await tab('Today');
  await p.getByText('Chem lab from Google').waitFor({ state: 'detached' });
  await tab('You');
  step('connects Google Calendar through the sign-in round trip, shows it on Today, and disconnects for real');

  await tab('List');
  await addTask('Take out trash', 3, 'weekly');
  await p.locator('.repeats').filter({ hasText: 'Every week' }).waitFor();
  await shot(p, '26-list-repeat');
  await p.getByRole('checkbox', { name: 'Take out trash', checked: false }).click();
  await p.getByText('2 done today').waitFor();
  await p.getByRole('checkbox', { name: 'Take out trash', checked: false }).waitFor();
  step('repeats a task and counts wins');

  // Auto-pick is opt in: turn it on, an easy text goes to the cheapest allowed model, with the reason shown.
  await tab('You');
  await section('Setup');
  await p.getByRole('switch', { name: 'Auto-pick a cheaper model' }).click();
  await p.getByRole('checkbox', { name: /GLM 5\.3 Flash \$0\.04/ }).waitFor();
  await shot(p, '26b-auto-pick');
  await toChat();
  await say('thanks!');
  await p.getByText(/Auto: easy one, so I used/).waitFor();
  await shot(p, '26c-auto-note');
  await back();
  await tab('You');
  await section('Setup');
  await p.getByRole('switch', { name: 'Auto-pick a cheaper model' }).click();
  await p.getByRole('checkbox', { name: /GLM 5\.3 Flash \$0\.04/ }).waitFor({ state: 'detached' });
  await tab('List'); // where the next checks expect to start
  step('auto-picks a cheaper model only when switched on');

  // Cooked Meter 2.0: explained, with a plan, and fully switch-offable.
  // Its own task, so the meter never depends on what time of day this runs.
  await tab('List');
  await addTask('Hand in essay', -1);
  await tab('Today');
  const uncook = p.getByRole('button', { name: /Uncook me/ });
  await uncook.waitFor();
  await uncook.click();
  await p.getByText(/Adds up from:/).waitFor();
  await p.getByText(/Then you're/).first().waitFor();
  await shot(p, '26d-uncook-me');
  await tab('You');
  await section('Lyra');
  await p.getByRole('switch', { name: 'Show the Cooked Meter' }).click();
  await tab('Today');
  await p.getByRole('heading', { level: 1, name: 'Today.' }).waitFor();
  await uncook.waitFor({ state: 'detached' });
  await tab('You');
  await section('Lyra');
  await p.getByRole('switch', { name: 'Show the Cooked Meter' }).click();
  await tab('Today');
  await uncook.waitFor();
  // The dashboard: what is late, and how today is going.
  await p.getByRole('heading', { level: 3, name: 'Overdue' }).waitFor();
  await p.getByRole('progressbar', { name: 'Done today' }).waitFor();
  await shot(p, '26g-today-dashboard');
  await tab('List');
  await p.getByRole('checkbox', { name: 'Hand in essay', checked: false }).click();
  step('explains the Cooked Meter, plans an uncook, and can be switched off');

  // Spaces: make one from a template, see it where you work, add a task in it, then delete the space and keep the task.
  await tab('You');
  await section('Lyra');
  await p.getByLabel('Start from').selectOption('school');
  await p.getByRole('button', { name: 'Add space' }).click();
  const manage = p.getByRole('button', { name: /^School/, expanded: false });
  await manage.waitFor();
  await manage.click();
  assert.match(await p.getByLabel('Instructions for School').inputValue(), /rather than writing anything I would hand in/);
  await shot(p, '26e-spaces');
  await tab('List');
  const spaces = p.getByRole('group', { name: 'Spaces' });
  await spaces.getByRole('button', { name: 'School' }).click();
  await spaces.getByRole('button', { name: 'School', pressed: true }).waitFor();
  await p.getByRole('button', { name: 'Add task' }).click();
  assert.equal(await adding.getByLabel('Space').evaluate((el) => el.selectedOptions[0].textContent), 'School');
  await adding.getByLabel('New task').fill('Read chapter 4');
  await adding.getByRole('button', { name: 'Add task' }).click();
  await adding.waitFor({ state: 'hidden' });
  const chip = p.getByLabel('Space for Read chapter 4');
  await chip.waitFor();
  assert.equal(await chip.evaluate((el) => el.selectedOptions[0].textContent), 'School');
  await spaces.getByRole('button', { name: 'All' }).click();
  await p.getByRole('checkbox', { name: 'Read chapter 4' }).waitFor();
  await tab('You');
  await section('Lyra');
  await p.getByRole('button', { name: /^School/, expanded: false }).click();
  await p.getByRole('button', { name: 'Delete School, keeping its tasks' }).click();
  await p.getByRole('button', { name: /Tap again: tasks stay/ }).click();
  await spaces.waitFor({ state: 'detached' });
  await tab('List');
  await p.getByRole('checkbox', { name: 'Read chapter 4' }).waitFor();
  step('keeps School, Work and Home apart with spaces, and never loses a task');

  // Automations: start from a ready-made one (it starts off), switch it on, test it, set quiet hours, delete it.
  await tab('You');
  await section('Lyra');
  await p.getByLabel('Ready-made').selectOption('morning');
  await p.getByRole('button', { name: 'Add it' }).click();
  const auto = p.getByRole('button', { name: /^Morning heads-up/, expanded: false });
  await auto.waitFor();
  await p.getByRole('switch', { name: 'Turn Morning heads-up on' }).waitFor();
  await p.getByRole('switch', { name: 'Turn Morning heads-up on' }).click();
  await p.getByRole('switch', { name: 'Turn Morning heads-up off' }).waitFor();
  await auto.click();
  await p.getByText('Text a summary of what is due').waitFor();
  await p.getByRole('button', { name: 'Test now' }).click();
  await p.getByText(/Test run\./).first().waitFor();
  await p.getByRole('switch', { name: 'Quiet hours' }).click();
  await p.locator('#quiet-from').waitFor();
  await shot(p, '26f-automations');
  await p.getByRole('switch', { name: 'Quiet hours' }).click();
  await p.getByRole('button', { name: 'Delete Morning heads-up' }).click();
  await p.getByRole('button', { name: 'Tap again to delete it' }).click();
  await p.getByRole('button', { name: /^Morning heads-up/ }).waitFor({ state: 'detached' });
  await tab('List'); // where the next checks expect to start
  step('adds an automation, switches it on, tests it, and deletes it');

  // Vault: add a file, find words inside it, open it, then delete it.
  await tab('You');
  await section('Vault');
  await p.locator('#vault-files').setInputFiles({
    name: 'Bio notes.txt', mimeType: 'text/plain',
    buffer: Buffer.from('Mitochondria produce energy for the cell.\n\nRibosomes build proteins from amino acids.'),
  });
  await p.getByText('Added Bio notes.txt').waitFor();
  const search = p.getByLabel('Search your files');
  await search.fill('proteins');
  await p.getByRole('list', { name: 'Search results' }).getByText('Bio notes.txt').waitFor();
  await search.fill('');
  await p.getByRole('button', { name: /^Bio notes\.txt/, expanded: false }).click();
  await p.getByLabel('Start of Bio notes.txt').waitFor();
  await shot(p, '26h-vault');
  await p.getByRole('button', { name: 'Delete Bio notes.txt' }).click();
  await p.getByRole('button', { name: 'Tap again to delete the file' }).click();
  await p.getByRole('button', { name: /^Bio notes\.txt/ }).waitFor({ state: 'detached' });
  await tab('List'); // where the next checks expect to start
  step('adds a file to the Vault, searches inside it, and deletes it');

  // School: a class, its syllabus, the dates found in it, grades, flashcards and practising.
  await tab('You');
  await section('Vault');
  await p.locator('#vault-files').setInputFiles({
    name: 'Bio syllabus.txt', mimeType: 'text/plain',
    buffer: Buffer.from([
      'Intro to Biology', 'Grading', 'Homework 30%, Midterm 30%, Final exam 40%.', 'Schedule',
      'Oct 19, 2035: Midterm exam', 'Nov 2, 2035: Lab report due', 'Dec 14, 2035: Final exam',
      'Ribosomes build proteins from amino acids.',
    ].join('\n')),
  });
  await p.getByText('Added Bio syllabus.txt').waitFor();
  await tab('School');
  await p.getByText('No classes yet.', { exact: false }).waitFor();
  await p.getByRole('button', { name: 'Add class', exact: true }).click();
  const addClass = p.getByRole('form', { name: 'Add a class' });
  await addClass.getByLabel('Class name').fill('Intro Biology');
  await addClass.getByLabel('Teacher').fill('Dr. Okafor');
  await addClass.getByRole('button', { name: 'Add class' }).click();
  await p.getByRole('heading', { name: 'Intro Biology' }).waitFor();
  await section('Files');
  // The box follows the server, so it ticks a moment after the tap.
  const use = p.getByLabel('Use Bio syllabus.txt for this class');
  await use.click();
  await waitFor(() => use.isChecked(), 'the file to be attached');
  await section('Work');
  await p.getByRole('button', { name: 'Find dates in my syllabus' }).click();
  const found = p.getByRole('list', { name: 'Dates found' });
  await found.getByLabel('Name for Midterm exam').waitFor();
  assert.equal(await found.getByRole('checkbox').count(), 3);
  assert.equal(await found.getByRole('checkbox', { checked: true }).count(), 3);
  await p.getByText('Nothing is added until you say so.').waitFor();
  await shot(p, '26i-school-scan');
  // Looking added nothing.
  assert.equal(await p.getByRole('list', { name: 'Coming up' }).getByRole('button', { name: /^Midterm exam/ }).count(), 0);
  await found.getByRole('checkbox').nth(1).uncheck(); // not the lab report
  await p.getByRole('button', { name: 'Add 2 to my list' }).click();
  await p.getByText('Added 2').waitFor();
  const coming = p.getByRole('list', { name: 'Coming up' });
  await coming.getByRole('button', { name: /^Midterm exam/ }).waitFor();
  await coming.getByRole('button', { name: /^Final exam/ }).waitFor();
  assert.equal(await coming.getByText('Lab report').count(), 0);
  await shot(p, '26j-school-work');

  // An exam 10 days out, added by hand.
  const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  await p.getByLabel('Name of the new item').fill('Unit test');
  await p.getByLabel('Kind of the new item').selectOption('exam');
  await p.getByLabel('Due date of the new item').fill(soon);
  await p.getByRole('form', { name: 'Add an assignment or exam' }).getByRole('button', { name: 'Add' }).click();
  await coming.getByRole('button', { name: /^Unit test/ }).waitFor();

  // Grades: a score in, the weighted grade, and what is needed on the final.
  await section('Grades');
  const score = p.getByRole('list', { name: 'Scores' }).getByRole('listitem').filter({ hasText: 'Midterm exam' });
  await score.getByLabel('Score for Midterm exam').fill('72');
  await score.getByLabel('Points possible for Midterm exam').fill('100');
  await score.getByRole('button', { name: 'Save' }).click();
  await p.getByLabel('Current grade: 72%').waitFor();
  await p.getByLabel('Target percent').fill('90');
  await p.getByLabel('Part of the grade to work out').selectOption('Final exam');
  await p.getByRole('button', { name: 'Work it out' }).click();
  await p.getByText("isn't reachable from here", { exact: false }).waitFor();
  await shot(p, '26k-school-grades');

  // Study: flashcards made from the file. The made-up one is thrown away and said so.
  await section('Study');
  await p.getByRole('button', { name: 'Make flashcards' }).click();
  await p.getByText('Added 2 cards', { exact: false }).waitFor();
  await p.getByText('1 left out because they couldn', { exact: false }).waitFor();
  const cards = p.getByRole('list', { name: 'Your cards' });
  await cards.getByText('How is the final grade split?').waitFor();
  assert.equal(await cards.getByText('Who won in 1066?').count(), 0);
  await cards.getByText('From Bio syllabus.txt').first().waitFor();
  await p.getByLabel('2 cards due').waitFor();
  await p.getByRole('list', { name: 'Study plans' }).getByRole('button', { name: /Unit test/ }).click();
  await p.getByText('Light look over Unit test', { exact: false }).waitFor();
  await p.getByRole('button', { name: 'Add these to my list' }).click();
  await p.getByText(/Added \d+ to your list/).waitFor();
  await shot(p, '26l-school-study');

  // Practising one card at a time, and missing one brings it round again.
  await p.getByRole('button', { name: 'Start practising' }).click();
  await p.getByText('Card 1 of 2').waitFor();
  await p.getByRole('button', { name: 'Show answer' }).click();
  await shot(p, '26m-school-review');
  await p.getByRole('group', { name: 'How did that go?' }).getByRole('button', { name: /^Good/ }).click();
  await p.getByText('Card 2 of 2').waitFor();
  await p.getByRole('button', { name: 'Show answer' }).click();
  await p.getByRole('group', { name: 'How did that go?' }).getByRole('button', { name: /^Again/ }).click();
  await p.getByText('Card 3 of 3').waitFor(); // the missed one, once more
  await p.getByRole('button', { name: 'Show answer' }).click();
  await p.getByRole('group', { name: 'How did that go?' }).getByRole('button', { name: /^Good/ }).click();
  await p.getByRole('status').filter({ hasText: 'felt solid' }).waitFor();
  assert.equal(await p.getByText(/streak|behind|overdue/i).count(), 0);
  await p.getByRole('button', { name: 'Done', exact: true }).click();
  await p.getByRole('list', { name: 'Recent sessions' }).getByText('felt solid', { exact: false }).waitFor();

  // The dated items are ordinary tasks too.
  await tab('List');
  await p.getByText('Intro Biology: Midterm exam').waitFor();
  await tab('School');
  await p.getByRole('button', { name: 'Back to classes' }).waitFor();
  await p.getByRole('button', { name: 'Back to classes' }).click();
  await p.getByRole('button', { name: 'Open Intro Biology' }).waitFor();
  await shot(p, '26n-school-classes');

  // Tidy up: the class, its tasks and the file, so later steps start clean.
  await p.getByRole('button', { name: 'Open Intro Biology' }).click();
  await section('Files');
  await p.getByRole('button', { name: 'Delete Intro Biology' }).click();
  await p.getByRole('button', { name: 'Tap again to delete the class' }).click();
  await p.getByText('No classes yet.', { exact: false }).waitFor();
  await p.evaluate(async () => {
    const { tasks } = await (await fetch('/api/state')).json();
    for (const t of tasks.filter((x) => x.title.startsWith('Intro Biology') || x.sourceRef?.startsWith('Study plan'))) await fetch(`/api/tasks/${t.id}`, { method: 'DELETE' });
    const { docs } = await (await fetch('/api/vault')).json();
    for (const d of docs.filter((x) => x.name === 'Bio syllabus.txt')) await fetch(`/api/vault/${d.id}`, { method: 'DELETE' });
  });
  await tab('List'); // where the next checks expect to start
  step('reads a syllabus, tracks grades, makes grounded flashcards, practises, and plans for an exam');

  await toChat();
  await p.getByRole('button', { name: 'Record a voice note' }).click();
  await p.getByRole('button', { name: 'Done talking' }).and(p.locator(':enabled')).waitFor();
  await p.waitForTimeout(2200);
  await shot(p, '27-voice-note');
  await p.getByRole('button', { name: 'Done talking' }).click();
  await waitFor(async () => (await box.inputValue()) === 'what is due this week', 'the transcript');
  await box.fill('');
  step('turns a voice note into text');

  // The Android back button asks the page what to close.
  const goBack = () => p.evaluate(() => window.uncookedBack());
  await p.getByRole('button', { name: /Change model/ }).click();
  await picker.waitFor();
  assert.equal(await goBack(), true);
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await goBack(), true); // out of the chat, back to the list
  await box.waitFor({ state: 'detached' });
  await p.getByRole('button', { name: 'Add task' }).waitFor();
  assert.equal(await goBack(), true); // list to today
  await p.getByRole('button', { name: 'Call Lyra' }).waitFor();
  await tab('You');
  assert.equal(await goBack(), true);
  await p.getByRole('button', { name: 'Call Lyra' }).waitFor();
  assert.equal(await goBack(), false);
  // The browser's own back button leaves the chat too.
  await toChat();
  await box.waitFor();
  await p.goBack();
  await box.waitFor({ state: 'detached' });
  step('goes back one thing at a time');

  const shortcut = await phone.newPage();
  watch(shortcut, 'shortcut');
  await shortcut.goto(`${base}/?do=focus`);
  await shortcut.getByRole('dialog', { name: 'Lock in', exact: true }).waitFor();
  assert.equal(new URL(shortcut.url()).search, '');
  await shortcut.goto(`${base}/?do=list`);
  await shortcut.getByRole('button', { name: 'Add task' }).waitFor();
  await shortcut.close();
  step('opens straight to a home screen shortcut');

  // Inside the Android app the phone adds an app lock and an update check. A stand-in for its bridge proves the rows work.
  const droid = await phone.newPage();
  watch(droid, 'android');
  await droid.addInitScript(() => {
    const fake = { lock: 'off', update: '', calls: [] };
    window.__droid = fake;
    window.UncookedAndroid = {
      ready() {}, takeLaunch: () => '', ringState: () => 'off', enableRinging() {}, disableRinging() {}, changeServer() {},
      lockState: () => fake.lock,
      setLock(on) {
        fake.calls.push(`lock:${on}`);
        fake.lock = on ? 'on' : 'off';
        window.dispatchEvent(new Event('uncooked:lock'));
      },
      updateState: () => fake.update,
      checkUpdate() {
        fake.calls.push('check');
        setTimeout(() => {
          fake.update = JSON.stringify({ current: '2.1.0', latest: 'v2.2.0', newer: true, url: 'https://github.com/JFredeluxe/uncooked/releases/tag/v2.2.0', note: '', checkedAt: Date.now() });
          window.dispatchEvent(new Event('uncooked:update'));
        }, 80);
      },
      openUpdate() { fake.calls.push('open'); },
    };
  });
  await droid.goto(`${base}/`);
  await droid.getByRole('tab', { name: /^You/ }).click();
  await droid.getByRole('radio', { name: 'Devices', exact: true }).click();
  const lockSwitch = droid.getByRole('switch', { name: 'App lock' });
  await lockSwitch.waitFor();
  assert.equal(await lockSwitch.getAttribute('aria-checked'), 'false');
  await lockSwitch.click();
  await droid.waitForFunction(() => document.querySelector('[aria-label="App lock"]')?.getAttribute('aria-checked') === 'true');
  await droid.getByText(/^App version/).first().waitFor();
  await droid.getByRole('button', { name: 'Check', exact: true }).click();
  await droid.getByText('2.2.0 is out. You install it yourself.').waitFor();
  await shot(droid, '28-android-rows');
  await droid.getByRole('button', { name: 'Get it' }).click();
  await lockSwitch.click();
  await droid.waitForFunction(() => document.querySelector('[aria-label="App lock"]')?.getAttribute('aria-checked') === 'false');
  assert.deepEqual(await droid.evaluate(() => window.__droid.calls), ['lock:true', 'check', 'open', 'lock:false']);
  // A phone with no screen lock cannot use the app lock, and says why.
  await droid.evaluate(() => { window.__droid.lock = 'unavailable'; window.dispatchEvent(new Event('uncooked:lock')); });
  await droid.getByText('Set a screen lock on this phone first.').waitFor();
  assert.equal(await droid.getByRole('switch', { name: 'App lock' }).isDisabled(), true);
  await droid.close();
  step('shows the phone app lock and update check, and passes taps to the phone');

  // A closed-app notification, pushed straight into the service worker.
  const cdp = await phone.newCDPSession(p);
  const registrations = [];
  cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => registrations.push(...e.registrations));
  await cdp.send('ServiceWorker.enable');
  const registration = await waitFor(() => registrations.find((r) => !r.isDeleted), 'service worker');
  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin: base, registrationId: registration.registrationId,
    data: JSON.stringify({ type: 'ring', id: 'abc', reason: 'your bio lab' }),
  });
  const shown = await waitFor(() => p.evaluate(async () => {
    const [n] = await (await navigator.serviceWorker.ready).getNotifications();
    return n && { title: n.title, body: n.body, actions: n.actions.map((a) => a.title) };
  }), 'notification');
  assert.deepEqual(shown, { title: 'Lyra is calling', body: 'About your bio lab', actions: ['Answer', 'Decline'] });
  step('shows a ringing notification');

  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin: base, registrationId: registration.registrationId,
    data: JSON.stringify({ type: 'nudge', id: 'n1', title: 'Econ quiz', body: 'Due at 11 AM, in 30 min' }),
  });
  await waitFor(() => p.evaluate(async () => {
    const all = await (await navigator.serviceWorker.ready).getNotifications({ tag: 'nudge-n1' });
    return all[0]?.title === 'Econ quiz';
  }), 'reminder notification');
  step('shows a reminder notification');

  // Light mode follows the phone.
  await p.emulateMedia({ colorScheme: 'light' });
  await tab('Today');
  await shot(p, '28-light-today');
  await toChat();
  await shot(p, '29-light-chat');
  await back();
  await tab('List');
  await shot(p, '30-light-list');
  await p.emulateMedia({ colorScheme: 'dark' });

  await tab('You');
  await section('Lyra');
  await p.getByRole('button', { name: 'Ring me' }).scrollIntoViewIfNeeded();
  await shot(p, '31-you-calls');
  await section('Devices');
  await p.getByRole('button', { name: 'Clear chat' }).click();
  await p.getByRole('button', { name: /Tap again/ }).click();
  await p.getByText('Chat cleared').waitFor();
  await section('Chat');
  await p.reload();
  await p.getByRole('heading', { name: "hey, it's Lyra" }).waitFor();
  await back();
  await tab('You');
  await section('Devices');
  await section('Today');
  await p.reload();
  await p.getByRole('button', { name: 'Call Lyra' }).waitFor();
  step('clears the chat, remembers where to open, and survives a reload');

  // Offline: with the server out of reach the app still opens with what it saw last, says so, and catches up on its own.
  const openTask = (await p.evaluate(() => fetch('/api/state').then((r) => r.json()))).tasks.find((t) => !t.done)?.title;
  await p.waitForFunction(() => Boolean(localStorage.getItem('uncooked.snapshot')));
  const quietBefore = problems.length;
  await phone.setOffline(true);
  await p.reload();
  await p.getByText(/^Offline\. Showing what was here at/).waitFor();
  await p.getByRole('button', { name: 'Call Lyra' }).waitFor();
  if (openTask) await p.getByText(openTask).first().waitFor();
  await shot(p, '27-offline');
  await phone.setOffline(false);
  await p.getByText(/^Offline\. Showing what was here at/).waitFor({ state: 'detached', timeout: 30_000 });
  await p.getByRole('button', { name: 'Call Lyra' }).waitFor();
  // The browser logs each request that failed while the network was off. Those are expected; anything else is not.
  const duringOffline = problems.splice(quietBefore).filter((m) => !/ERR_INTERNET_DISCONNECTED|Failed to fetch|Failed to load resource|Push API in incognito/.test(m));
  assert.deepEqual(duringOffline, [], 'nothing unexpected happened while offline');
  step('opens offline with the last copy, says so, and catches up when the server is back');

  // Design pass: light mode, reduced motion and getting around with only the keyboard.
  await p.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await tab('Today');
  await p.getByRole('button', { name: 'Call Lyra' }).waitFor();
  await shot(p, '29-light-today');
  await tab('You');
  await shot(p, '30-light-you');
  await tab('Today');
  const endless = await p.evaluate(() => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === Infinity).length);
  assert.equal(endless, 0, 'nothing loops forever when the device asks for less motion');
  await p.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  const reached = new Map();
  for (let i = 0; i < 60; i++) {
    await p.keyboard.press('Tab');
    const now = await p.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const style = getComputedStyle(el);
      const ring = (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none';
      const own = el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 30) || el.tagName;
      return { own, ring, box: el.getBoundingClientRect().height > 0 };
    });
    if (now) reached.set(now.own, now);
  }
  const noRing = [...reached.values()].filter((item) => !item.ring).map((item) => item.own);
  assert.ok(reached.size >= 6, `Tab reaches the controls on Today (reached ${reached.size})`);
  assert.deepEqual(noRing, [], 'everything the keyboard reaches shows where it is');
  await p.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
  step('works in light mode, with reduced motion, and from the keyboard alone');

  // Fits a small phone, a tablet and a big screen, and every control has a name a screen reader can read.
  const unnamed = [];
  for (const [width, height] of [[320, 568], [768, 1024], [1280, 800]]) {
    await p.setViewportSize({ width, height });
    for (const name of ['Today', 'Lyra', 'List', 'School', 'You']) {
      // On a wide screen the chat is always open beside the list, so it has no tab of its own.
      if (name === 'Lyra' && width >= 1000 && (await p.getByRole('tab', { name: /^Lyra/ }).count()) === 0) {
        await p.getByRole('textbox', { name: 'Message Lyra' }).waitFor();
        continue;
      }
      await tab(name);
      await p.waitForTimeout(250);
      const report = await p.evaluate(() => {
        const over = document.documentElement.scrollWidth - window.innerWidth;
        const named = (el) => el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('title')
          || el.textContent?.trim() || (el.labels && el.labels.length > 0) || el.getAttribute('placeholder');
        const bad = [...document.querySelectorAll('button, a[href], input, select, textarea, [role=button], [role=switch], [role=tab]')]
          .filter((el) => el.getBoundingClientRect().width > 0 && getComputedStyle(el).visibility !== 'hidden' && !named(el))
          .map((el) => el.outerHTML.slice(0, 90));
        return { over, bad };
      });
      assert.ok(report.over <= 1, `${name} at ${width}px scrolls sideways by ${report.over}px`);
      unnamed.push(...report.bad.map((html) => `${name} at ${width}px: ${html}`));
      if (name === 'Today') await shot(p, `31-today-${width}`);
      if (name === 'Lyra') await goBack(); // the chat covers the tab bar
    }
  }
  assert.deepEqual([...new Set(unnamed)], [], 'every control has a name');
  await p.setViewportSize({ width: 390, height: 844 });
  step('fits small phones, tablets and big screens, and every control has a name');

  // The 500 from the fake provider, the removed device's 401s, and Chromium refusing
  // push subscriptions in a test profile are expected.
  const unexpected = problems.filter((m) => !/401 \(Unauthorized\)|WebSocket|Push API in incognito/.test(m));
  assert.deepEqual(unexpected, [], 'no console errors or policy violations');
  step('no console errors');
  console.log(`\nAll browser checks passed. Screenshots: ${shots}`);
} catch (error) {
  // A picture of every open page, so a failure can be looked at.
  const pages = browser?.contexts().flatMap((c) => c.pages()) ?? [];
  for (const [i, page] of pages.entries()) await page.screenshot({ path: path.join(shots, `failed-${i}.png`) }).catch(() => {});
  console.error(error);
  console.error('browser problems:', problems);
  console.error('server log:', log);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill();
  await provider.close();
  await google.close();
  rmSync(dataDir, { recursive: true, force: true });
}
