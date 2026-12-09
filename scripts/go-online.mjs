// Gives Uncooked a free public https address using Tailscale Funnel, and saves
// that address in .env. Run it once; Funnel stays on across restarts.
//
//   node scripts/go-online.mjs          turn it on
//   node scripts/go-online.mjs --off    turn it off
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(root, '.env');

const stop = (message) => {
  console.error(`\n${message}\n`);
  process.exit(1);
};

function findTailscale() {
  const candidates = [
    process.env.TAILSCALE_BIN,
    'tailscale',
    'C:\\Program Files\\Tailscale\\tailscale.exe',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  ].filter(Boolean);
  const found = candidates.find((bin) => spawnSync(bin, ['version'], { stdio: 'ignore' }).status === 0);
  return found ?? stop('Tailscale is not installed. Get it free at https://tailscale.com/download, sign in, then run this again.');
}

function status(bin) {
  const result = spawnSync(bin, ['status', '--json'], { encoding: 'utf8' });
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    stop('Tailscale did not answer. Open the Tailscale app, make sure it is signed in, then run this again.');
  }
  if (parsed.BackendState !== 'Running') {
    stop('Tailscale is installed but not connected. Open it and sign in, then run this again.');
  }
  const name = String(parsed.Self?.DNSName ?? '').replace(/\.$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/i.test(name)) {
    stop('This computer has no ts.net name yet. Turn on MagicDNS at https://login.tailscale.com/admin/dns');
  }
  return name;
}

const readEnv = () => (existsSync(envFile) ? readFileSync(envFile, 'utf8') : '');

/** Sets (or, with null, removes) one line of .env and leaves the rest alone. */
function setEnv(text, key, value) {
  const lines = text.split(/\r?\n/).filter((line) => !line.startsWith(`${key}=`));
  while (lines.length && lines.at(-1) === '') lines.pop();
  if (value !== null) lines.push(`${key}=${value}`);
  return lines.length ? `${lines.join('\n')}\n` : '';
}

const port = Number(/^PORT=(\d+)/m.exec(readEnv())?.[1] ?? process.env.PORT ?? 8787);
const bin = findTailscale();

if (process.argv.includes('--off')) {
  spawnSync(bin, ['funnel', '--https=443', 'off'], { stdio: 'inherit' });
  let text = setEnv(readEnv(), 'PUBLIC_URL', null);
  text = setEnv(text, 'TRUST_PROXY', null);
  writeFileSync(envFile, text);
  console.log('\nThe public address is off. Restart Uncooked.\n');
  process.exit(0);
}

const running = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) }).then(
  (response) => response.ok,
  () => false,
);
if (running) stop('Uncooked is already running. Close its window first, then run this again.');

const name = status(bin);
console.log('\nAsking Tailscale for a public address. If it shows a link, open it and switch Funnel on.\n');
const funnel = spawnSync(bin, ['funnel', '--bg', String(port)], { stdio: 'inherit' });
if (funnel.status !== 0) {
  stop('Tailscale could not turn Funnel on. The message above says why. On Linux you may need: sudo tailscale set --operator=$USER');
}

const url = `https://${name}`;
writeFileSync(envFile, setEnv(setEnv(readEnv(), 'TRUST_PROXY', '1'), 'PUBLIC_URL', url));

console.log(`
  Your address:  ${url}

  Type it into the Android app, or open it in any browser.
  This computer has to stay on and awake. A brand new address can take
  up to 10 minutes to start working.
  To turn it off later: node scripts/go-online.mjs --off
`);
