import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { Vault } from '../src/crypto.ts';
import { Store } from '../src/store.ts';
import { problemServer } from '../src/problem.ts';

// A stand-in for the few Supabase Storage routes the server uses.
const KEY = 'sb_secret_test';
const OLD_KEY = 'eyJ.old.service_role';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

let server: Server;
let url: string;
let bucket: { public: boolean } | null;
let files: Map<string, Buffer>;
let broken: boolean;
let dirs: string[];

const notFound = JSON.stringify({ statusCode: '404', error: 'not_found', message: 'Object not found' });

beforeEach(async () => {
  bucket = null;
  files = new Map();
  broken = false;
  dirs = [];
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const reply = (status: number, content: string | Buffer = '{}') => response.writeHead(status).end(content);
      const { apikey, authorization } = request.headers;
      if (apikey !== KEY && apikey !== OLD_KEY) return reply(401);
      // Like the real thing: a new key sent as a Bearer token is not a valid login.
      if (apikey === KEY && authorization) return reply(401, 'Invalid JWT');
      if (apikey === OLD_KEY && authorization !== `Bearer ${OLD_KEY}`) return reply(401);
      const [route = '', query] = request.url!.replace('/storage/v1/', '').split('?');
      if (request.method === 'GET' && route.startsWith('object/') && !query?.startsWith('cacheNonce=')) return reply(400);
      if (route === 'bucket/uncooked') return bucket ? reply(200, JSON.stringify(bucket)) : reply(400, notFound);
      if (route === 'bucket') {
        bucket = { public: JSON.parse(body.toString()).public };
        return reply(200);
      }
      if (broken) return reply(500, 'boom');
      if (request.method === 'DELETE') {
        for (const name of JSON.parse(body.toString()).prefixes) files.delete(name);
        return reply(200);
      }
      if (route === 'object/list/uncooked' && request.method === 'POST') {
        const prefix = JSON.parse(body.toString()).prefix as string;
        const seen = new Map<string, boolean>();
        for (const key of files.keys()) {
          const rest = prefix === '' ? key : key.startsWith(`${prefix}/`) ? key.slice(prefix.length + 1) : null;
          if (rest === null) continue;
          const slash = rest.indexOf('/');
          seen.set(slash === -1 ? rest : rest.slice(0, slash), slash !== -1);
        }
        return reply(200, JSON.stringify([...seen].map(([name, folder]) => ({ name, id: folder ? null : 'x' }))));
      }
      const name = route.replace('object/uncooked/', '');
      if (request.method === 'POST') {
        if (files.has(name) && request.headers['x-upsert'] !== 'true') return reply(409);
        files.set(name, body);
        return reply(200);
      }
      const file = files.get(name);
      return file ? reply(200, file) : reply(400, notFound);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** Signs a device in and returns its cookie. */
const pairedCookie = async (app: Awaited<ReturnType<typeof boot>>, name = 'tester'): Promise<string> => {
  const { code } = app.store.createPairCode(60_000);
  const paired = await app.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name } });
  return `${paired.cookies[0]!.name}=${paired.cookies[0]!.value}`;
};

/** A brand new empty disk every time, like a free cloud host after a restart. */
const boot = async (env: Record<string, string> = {}) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'uncooked-cloud-'));
  dirs.push(dataDir);
  const config = loadConfig({ SUPABASE_URL: `${url}/rest/v1/`, SUPABASE_SECRET_KEY: KEY, SECRET_KEY: 'stays-the-same', ...env });
  const built = await buildApp({ ...config, dataDir, webDir: path.join(dataDir, 'no-web') });
  return { ...built, dataDir };
};

const packedCopyOf = (dir: string, setup: (store: Store) => void): Buffer => {
  const store = new Store(dir, new Vault(dir, 'stays-the-same'));
  setup(store);
  const out = path.join(dir, 'copy.db');
  store.db.prepare('VACUUM INTO ?').run(out);
  store.db.close();
  return gzipSync(readFileSync(out));
};

describe('keeping data in Supabase', () => {
  it('makes a private bucket and brings everything back on an empty disk', async () => {
    const first = await boot();
    expect(bucket).toEqual({ public: false });
    expect(files.has('lyra.db.enc')).toBe(true);
    // 2.0 wrote an unlocked copy. This version must never write one.
    expect(files.has('lyra.db.gz')).toBe(false);

    const { code } = first.store.createPairCode(60_000);
    const paired = await first.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'phone' } });
    const cookie = `${paired.cookies[0]!.name}=${paired.cookies[0]!.value}`;
    const uploaded = await first.app.inject({
      method: 'POST', url: '/api/images', payload: PNG, headers: { cookie, 'content-type': 'image/png' },
    });
    const id = uploaded.json().id as string;
    expect(files.has(`images-enc/${id}`)).toBe(true);
    expect(files.has(`images/${id}`)).toBe(false);
    await first.app.close(); // the last backup happens here

    const second = await boot();
    expect(second.store.listDevices().map((device) => device.name)).toEqual(['phone']);
    expect(readdirSync(path.join(second.dataDir, 'images'))).toEqual([]);
    const image = await second.app.inject({ url: `/api/images/${id}`, headers: { cookie } });
    expect(image.statusCode).toBe(200);
    expect(image.rawPayload.equals(PNG)).toBe(true);
    expect(existsSync(path.join(second.dataDir, 'snapshot.db'))).toBe(false);
    expect(existsSync(path.join(second.dataDir, 'restoring.db'))).toBe(false);
    await second.app.close();
  });

  it('locks what it uploads: nothing readable leaves the machine', async () => {
    const first = await boot();
    const cookie = await pairedCookie(first, 'a-very-recognisable-phone-name');
    await first.app.inject({ method: 'POST', url: '/api/images', payload: PNG, headers: { cookie, 'content-type': 'image/png' } });
    await first.app.close();
    expect(files.size).toBeGreaterThan(2);
    for (const [name, data] of files) {
      expect(data.subarray(0, 4).toString(), name).toBe('UCB1');
      expect(data.includes(Buffer.from('a-very-recognisable-phone-name')), name).toBe(false);
      expect(data.includes(Buffer.from('SQLite format')), name).toBe(false);
      expect(data.includes(Buffer.from('PNG')), name).toBe(false);
    }
  });

  it('works with an old service_role key too', async () => {
    const app = await boot({ SUPABASE_SECRET_KEY: OLD_KEY });
    expect(files.has('lyra.db.enc')).toBe(true);
    await app.app.close();
  });

  it('backs up changes while running, without waiting for shutdown', async () => {
    const config = { SUPABASE_URL: url };
    const app = await boot(config);
    const before = files.get('lyra.db.enc')!;
    app.store.createPairCode(60_000);
    await new Promise((resolve) => setTimeout(resolve, 5600));
    expect(files.get('lyra.db.enc')!.equals(before)).toBe(false);
    await app.app.close();
  }, 15_000);

  it('refuses to start, and leaves the saved copy alone, when it cannot be read', async () => {
    const first = await boot();
    await first.app.close();
    const saved = files.get('lyra.db.enc')!;
    broken = true;
    await expect(boot()).rejects.toThrow('Supabase would not send lyra.db.enc');
    expect(files.get('lyra.db.enc')).toBe(saved);
  });

  it('refuses a public bucket, the wrong key, or a missing SECRET_KEY', async () => {
    bucket = { public: true };
    await expect(boot()).rejects.toThrow('public');
    await expect(boot({ SUPABASE_SECRET_KEY: 'sb_publishable_oops' })).rejects.toThrow('publishable');
    await expect(boot({ SUPABASE_SECRET_KEY: 'sb_secret_wrong' })).rejects.toThrow('401');
    await expect(boot({ SECRET_KEY: '' })).rejects.toThrow('SECRET_KEY');
    expect(() => loadConfig({ SUPABASE_URL: url })).toThrow('both');
    expect(files.size).toBe(0);
  });
});

describe('a changed SECRET_KEY', () => {
  it('refuses to start, and says why, instead of starting empty and overwriting the backup', async () => {
    const first = await boot();
    first.store.setKey('mistral', 'abcd1234');
    await first.app.close();
    const saved = files.get('lyra.db.enc')!;
    await expect(boot({ SECRET_KEY: 'a-different-one' })).rejects.toThrow(/SECRET_KEY is different|can't be unlocked/);
    expect(files.get('lyra.db.enc')).toBe(saved);
  });

  it('keeps everything when the old one is given as SECRET_KEY_PREVIOUS, and locks it all with the new one', async () => {
    const first = await boot();
    first.store.setKey('mistral', 'abcd1234');
    await first.app.close();

    const second = await boot({ SECRET_KEY: 'a-different-one', SECRET_KEY_PREVIOUS: 'stays-the-same' });
    expect(second.store.getKey('mistral')).toBe('abcd1234');
    second.store.createPairCode(60_000); // a change, so the copy is saved again
    await second.app.close();

    // Now the previous key is no longer needed.
    const third = await boot({ SECRET_KEY: 'a-different-one' });
    expect(third.store.getKey('mistral')).toBe('abcd1234');
    await third.app.close();
    await expect(boot({ SECRET_KEY: 'stays-the-same' })).rejects.toThrow('SECRET_KEY');
  });
});

describe('damaged and old backups', () => {
  it('falls back to yesterday\'s copy when the newest one was cut short, and says so', async () => {
    const first = await boot();
    first.store.createPairCode(60_000);
    await first.app.close();
    expect([...files.keys()].some((name) => name.startsWith('history/lyra-'))).toBe(true);
    const newest = files.get('lyra.db.enc')!;
    files.set('lyra.db.enc', newest.subarray(0, newest.length - 20)); // cut short
    const second = await boot();
    expect(second.backup?.info().restoredFrom).toBe('history');
    await second.app.close();
  });

  it('refuses a copy that was changed and has no older one to use', async () => {
    const first = await boot();
    await first.app.close();
    for (const name of [...files.keys()]) if (name.startsWith('history/')) files.delete(name);
    const saved = Buffer.from(files.get('lyra.db.enc')!);
    saved[saved.length - 1] = ~saved[saved.length - 1]! & 0xff;
    files.set('lyra.db.enc', saved);
    await expect(boot()).rejects.toThrow();
    expect(files.get('lyra.db.enc')!.equals(saved)).toBe(true); // not overwritten
  });

  it('reads the unlocked copy Uncooked 2.0 left, locks a new one, and can delete the old one once it checks out', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'uncooked-old-'));
    dirs.push(dir);
    files.set('lyra.db.gz', packedCopyOf(dir, (store) => store.pair(store.createPairCode(60_000).code, 'old phone')));
    files.set('images/oldimage', PNG);
    const old = Buffer.from(files.get('lyra.db.gz')!);

    const app = await boot();
    expect(app.store.listDevices().map((d) => d.name)).toEqual(['old phone']);
    expect(app.backup?.info().restoredFrom).toBe('legacy');
    expect(files.get('lyra.db.gz')!.equals(old)).toBe(true); // rollback to 2.0 still works
    expect(files.has('lyra.db.enc')).toBe(true);

    const cookie = `${(await pairedCookie(app))}`;
    const before = await app.app.inject({ url: '/api/backup', headers: { cookie } });
    expect(before.json().legacy).toBe(true);
    const refused = await app.app.inject({ method: 'POST', url: '/api/backup/legacy/retire', payload: {}, headers: { cookie } });
    expect(refused.statusCode).toBe(400);
    expect(files.has('lyra.db.gz')).toBe(true);

    const retired = await app.app.inject({ method: 'POST', url: '/api/backup/legacy/retire', payload: { confirm: true }, headers: { cookie } });
    expect(retired.statusCode).toBe(200);
    expect(retired.json().retired).toEqual({ images: 1, database: true });
    expect(files.has('lyra.db.gz')).toBe(false);
    expect(files.has('images/oldimage')).toBe(false);
    expect(files.has('images-enc/oldimage')).toBe(true);
    expect((await app.app.inject({ url: '/api/backup', headers: { cookie } })).json().legacy).toBe(false);
    await app.app.close();
  });

  it('proves the backup can be restored without touching the live database', async () => {
    const app = await boot();
    const cookie = await pairedCookie(app);
    const checked = await app.app.inject({ method: 'POST', url: '/api/backup/verify', headers: { cookie } });
    expect(checked.statusCode).toBe(200);
    expect(checked.json().verified).toMatchObject({ ok: true });
    expect((await app.app.inject({ url: '/api/backup', headers: { cookie } })).json()).toMatchObject({
      enabled: true, lastError: null, lastVerified: { ok: true },
    });
    // A broken copy is reported, not hidden.
    files.set('lyra.db.enc', Buffer.from('not a backup at all, just some bytes'));
    const bad = await app.app.inject({ method: 'POST', url: '/api/backup/verify', headers: { cookie } });
    expect(bad.json().verified.ok).toBe(false);
    await app.app.close();
  });

  it('keeps only the last seven dated copies', async () => {
    const app = await boot();
    for (let day = 1; day <= 10; day++) {
      await app.cloud!.keepHistory(`2020-01-${String(day).padStart(2, '0')}`, Buffer.from('x'));
    }
    const names = [...files.keys()].filter((n) => n.startsWith('history/')).sort();
    // Today's copy from startup is the newest, so it stays, with the six newest before it.
    expect(names).toHaveLength(7);
    expect(names[0]).toBe('history/lyra-2020-01-05.enc');
    expect(names.at(-1)).toMatch(/^history\/lyra-20(2[1-9]|[3-9]\d)-/);
    await app.app.close();
  });
});

describe('setting up a cloud host', () => {
  const ref = 'abcdefghijklmnopqrst';

  it('copes with quotes, a dashboard address, a bare project id and Northflank', () => {
    const config = loadConfig({
      SUPABASE_URL: ` "https://supabase.com/dashboard/project/${ref}/settings/api-keys" `,
      SUPABASE_SECRET_KEY: "'sb_secret_x'\n",
      NF_HOSTS: 'app.internal,p01--uncooked--abc.code.run',
    });
    expect(config.supabase).toEqual({ url: `https://${ref}.supabase.co`, key: 'sb_secret_x' });
    expect(config.publicUrl).toBe('https://p01--uncooked--abc.code.run');
    expect(config.trustProxy).toBe(true);
    for (const typed of [ref, `${ref}.supabase.co`, `SUPABASE_URL=https://${ref}.supabase.co/`]) {
      expect(loadConfig({ SUPABASE_URL: typed, SUPABASE_SECRET_KEY: 'k' }).supabase?.url).toBe(`https://${ref}.supabase.co`);
    }
    expect(() => loadConfig({ SUPABASE_URL: 'sb_secret_x', SUPABASE_SECRET_KEY: `https://${ref}.supabase.co` })).toThrow('swapped');
    expect(loadConfig({}).trustProxy).toBe(false);
  });

  it('shows what is wrong to a browser and to the app', async () => {
    const server = problemServer('Add <SECRET_KEY>');
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const health = await fetch(`${base}/api/health`);
    expect(health.status).toBe(503);
    expect(await health.json()).toMatchObject({ ok: false, problem: 'Add <SECRET_KEY>' });
    const page = await (await fetch(base)).text();
    expect(page).toContain('Add &#60;SECRET_KEY&#62;');
    server.closeAllConnections();
    server.close();
  });
});
