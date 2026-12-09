import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { VERSION } from '../src/version.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const json = (file: string) => JSON.parse(read(file)) as { version: string; packages?: Record<string, { version?: string }> };

describe('one version everywhere', () => {
  const [major = 0, minor = 0, patch = 0] = VERSION.split('.').map(Number);

  it('is a plain x.y.z', () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('matches every package.json and the lock file', () => {
    for (const file of ['package.json', 'server/package.json', 'web/package.json']) {
      expect(json(file).version, file).toBe(VERSION);
    }
    const lock = json('package-lock.json');
    expect(lock.version).toBe(VERSION);
    for (const name of ['', 'server', 'web']) expect(lock.packages?.[name]?.version, `lock ${name || 'root'}`).toBe(VERSION);
  });

  it('matches the short label the app shows', () => {
    expect(read('web/src/version.ts')).toContain(`VERSION_LABEL = '${major}.${minor}'`);
  });

  it('matches the Android app, and its versionCode follows the version', () => {
    const gradle = read('android/app/build.gradle');
    expect(gradle).toContain(`versionName = '${VERSION}'`);
    expect(gradle).toContain(`versionCode = ${major * 10000 + minor * 100 + patch}`);
  });

  it('matches the APK name in the workflow and the README link', () => {
    const names = (text: string) => [...text.matchAll(/Uncooked-(\d+\.\d+\.\d+)/g)].map((found) => found[1]);
    const flow = names(read('.github/workflows/android.yml'));
    expect(flow.length).toBeGreaterThan(0);
    for (const seen of flow) expect(seen).toBe(VERSION);
    const readme = names(read('README.md'));
    expect(readme.length).toBeGreaterThan(0);
    for (const seen of readme) expect(seen).toBe(VERSION);
  });

  it('has a changelog entry for this release', () => {
    expect(read('CHANGELOG.md')).toMatch(new RegExp(`^## ${major}\\.${minor}\\b`, 'm'));
  });
});
