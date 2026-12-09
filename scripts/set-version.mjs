// Sets the version in every place that carries one, so they cannot drift apart.
// Usage: node scripts/set-version.mjs 2.1.0
// The Android versionCode is major*10000 + minor*100 + patch, so it only ever goes up.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const next = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(next ?? '')) {
  console.error('Usage: node scripts/set-version.mjs 2.1.0');
  process.exit(1);
}
const [major, minor, patch] = next.split('.').map(Number);
const code = major * 10000 + minor * 100 + patch;
const label = `${major}.${minor}`;

function edit(file, pattern, replacement) {
  const full = path.join(root, file);
  const before = readFileSync(full, 'utf8');
  const after = before.replace(pattern, replacement);
  if (!pattern.test(before)) throw new Error(`${file}: could not find the version to change`);
  if (after !== before) writeFileSync(full, after);
}

for (const file of ['package.json', 'server/package.json', 'web/package.json']) {
  edit(file, /("version": ")[^"]+(")/, `$1${next}$2`);
}
const lockPath = path.join(root, 'package-lock.json');
const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
lock.version = next;
for (const name of ['', 'server', 'web']) if (lock.packages?.[name]) lock.packages[name].version = next;
writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);

edit('server/src/version.ts', /(VERSION = ')[^']+(')/, `$1${next}$2`);
edit('web/src/version.ts', /(VERSION_LABEL = ')[^']+(')/, `$1${label}$2`);
edit('android/app/build.gradle', /(versionCode = )\d+/, `$1${code}`);
edit('android/app/build.gradle', /(versionName = ')[^']+(')/, `$1${next}$2`);
edit('.github/workflows/android.yml', /Uncooked-\d+\.\d+\.\d+/g, `Uncooked-${next}`);
edit('README.md', /Uncooked-\d+\.\d+\.\d+-apk/g, `Uncooked-${next}-apk`);
console.log(`Version is now ${next} (label ${label}, Android versionCode ${code}).`);
