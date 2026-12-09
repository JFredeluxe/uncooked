import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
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

/** A brand new empty disk every time, like a free cloud host after a restart. */
const boot = async (env: Record<string, string> = {}) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'uncooked-cloud-'));
  dirs.push(dataDir);
  const config = loadConfig({ SUPABASE_URL: `${url}/rest/v1/`, SUPABASE_SECRET_KEY: KEY, SECRET_KEY: 'stays-the-same', ...env });
  const built = await buildApp({ ...config, dataDir, webDir: path.join(dataDir, 'no-web') });
  return { ...built, dataDir };
};

describe('keeping data in Supabase', () => {
  it('makes a private bucket and brings everything back on an empty disk', async () => {
    const first = await boot();
    expect(bucket).toEqual({ public: false });
    expect(files.has('lyra.db.gz')).toBe(true);

    const { code } = first.store.createPairCode(60_000);
    const paired = await first.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'phone' } });
    const cookie = `${paired.cookies[0]!.name}=${paired.cookies[0]!.value}`;
    const uploaded = await first.app.inject({
      method: 'POST', url: '/api/images', payload: PNG, headers: { cookie, 'content-type': 'image/png' },
    });
    const id = uploaded.json().id as string;
    expect(files.has(`images/${id}`)).toBe(true);
    await first.app.close(); // the last backup happens here

    const second = await boot();
    expect(second.store.listDevices().map((device) => device.name)).toEqual(['phone']);
    expect(readdirSync(path.join(second.dataDir, 'images'))).toEqual([]);
    const image = await second.app.inject({ url: `/api/images/${id}`, headers: { cookie } });
    expect(image.statusCode).toBe(200);
    expect(image.rawPayload.equals(PNG)).toBe(true);
    expect(existsSync(path.join(second.dataDir, 'snapshot.db'))).toBe(false);
    await second.app.close();
  });

  it('works with an old service_role key too', async () => {
    const app = await boot({ SUPABASE_SECRET_KEY: OLD_KEY });
    expect(files.has('lyra.db.gz')).toBe(true);
    await app.app.close();
  });

  it('backs up changes while running, without waiting for shutdown', async () => {
    const config = { SUPABASE_URL: url };
    const app = await boot(config);
    const before = files.get('lyra.db.gz')!;
    app.store.createPairCode(60_000);
    await new Promise((resolve) => setTimeout(resolve, 5600));
    expect(files.get('lyra.db.gz')!.equals(before)).toBe(false);
    await app.app.close();
  }, 15_000);

  it('refuses to start, and leaves the saved copy alone, when it cannot be read', async () => {
    const first = await boot();
    await first.app.close();
    const saved = files.get('lyra.db.gz')!;
    broken = true;
    await expect(boot()).rejects.toThrow('Supabase would not send lyra.db.gz');
    expect(files.get('lyra.db.gz')).toBe(saved);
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

  it('asks for an API key again if SECRET_KEY changed, instead of breaking', async () => {
    const first = await boot();
    first.store.setKey('mistral', 'abcd1234');
    await first.app.close();
    const second = await boot({ SECRET_KEY: 'a-different-one' });
    expect(second.store.getKey('mistral')).toBeNull();
    expect(second.store.keyStatus().mistral).toBeNull();
    await second.app.close();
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
