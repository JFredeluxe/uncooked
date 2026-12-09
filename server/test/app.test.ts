import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { GOOD_MISTRAL, GOOD_ROUTER, startFakeProvider } from './fake-provider.ts';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

let provider: Awaited<ReturnType<typeof startFakeProvider>>;
let dataDir: string;
let built: Awaited<ReturnType<typeof buildApp>>;
let cookie: string;

const start = async (extra: Partial<ReturnType<typeof loadConfig>> = {}) => {
  built = await buildApp({
    ...loadConfig({}),
    dataDir,
    webDir: path.join(dataDir, 'no-web'),
    mistralBaseUrl: provider.mistralBaseUrl,
    openrouterBaseUrl: provider.openrouterBaseUrl,
    ...extra,
  });
};

const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  built.app.inject({ method, url, payload: payload as object, headers: { cookie, ...headers } });

const pair = async (name = 'test phone') => {
  const { code } = built.store.createPairCode(60_000);
  const response = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name } });
  const set = response.cookies[0]!;
  return { response, code, cookie: `${set.name}=${set.value}` };
};

const send = async (text: string, images: string[] = [], clientId: string = randomUUID()) => {
  const response = await call('POST', '/api/messages', { text, images, clientId, timeZone: 'America/New_York' });
  return response;
};

const settle = async () => {
  while (built.engine.busy) await built.engine.idle();
};

const state = async () => (await call('GET', '/api/state')).json();
const lastReply = async () => (await state()).messages.at(-1);
const addKeys = async () => {
  expect((await call('PUT', '/api/keys/mistral', { key: GOOD_MISTRAL })).statusCode).toBe(200);
  expect((await call('PUT', '/api/keys/openrouter', { key: GOOD_ROUTER })).statusCode).toBe(200);
};
const upload = async () =>
  (await call('POST', '/api/images', PNG, { 'content-type': 'image/png' })).json().id as string;

beforeEach(async () => {
  provider = await startFakeProvider();
  dataDir = mkdtempSync(path.join(tmpdir(), 'uncooked-'));
  await start();
  cookie = (await pair()).cookie;
});

afterEach(async () => {
  await built.app.close();
  await provider.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('pairing', () => {
  it('blocks anything that is not paired', async () => {
    for (const url of ['/api/state', '/api/models', '/api/devices', `/api/images/${randomUUID()}`]) {
      expect((await built.app.inject({ url })).statusCode).toBe(401);
    }
  });

  it('uses each code once and rejects wrong ones', async () => {
    const { response, code } = await pair('laptop');
    expect(response.statusCode).toBe(201);
    expect(response.cookies[0]).toMatchObject({ httpOnly: true, sameSite: 'Strict' });
    expect(response.body).not.toContain(response.cookies[0]!.value);
    const again = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'x' } });
    expect(again.statusCode).toBe(403);
  });

  it('cannot be tricked by a faked address when it sits behind a proxy', async () => {
    await built.app.close();
    await start({ trustProxy: true });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      // The caller invents the first address; the proxy on this machine appends the real one.
      const response = await built.app.inject({
        method: 'POST',
        url: '/api/pair',
        payload: { code: 'AAAA-AAAA', name: 'x' },
        remoteAddress: '127.0.0.1',
        headers: { 'x-forwarded-for': `198.51.100.${i}, 203.0.113.9`, 'x-forwarded-proto': 'https' },
      });
      statuses.push(response.statusCode);
    }
    expect(statuses.at(-1)).toBe(429);
  });

  it('marks the session cookie secure behind an https proxy', async () => {
    await built.app.close();
    await start({ trustProxy: true });
    const { code } = built.store.createPairCode(60_000);
    const response = await built.app.inject({
      method: 'POST',
      url: '/api/pair',
      payload: { code, name: 'x' },
      remoteAddress: '127.0.0.1',
      headers: { 'x-forwarded-proto': 'https' },
    });
    expect(response.cookies[0]).toMatchObject({ secure: true });
  });

  it('rate limits guessing', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      codes.push((await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code: 'AAAA-AAAA', name: 'x' } })).statusCode);
    }
    expect(codes).toContain(429);
  });

  it('blocks cross-site writes', async () => {
    const response = await call('POST', '/api/tasks', { title: 'x' }, { origin: 'https://evil.example', host: 'localhost' });
    expect(response.statusCode).toBe(403);
  });

  it('pairs a second device by invite and can remove it', async () => {
    const invite = (await call('POST', '/api/devices/invite')).json();
    expect(invite.url).toContain(`#pair=${invite.code}`);
    const second = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code: invite.code.toLowerCase(), name: 'mac' } });
    expect(second.statusCode).toBe(201);
    const other = `${second.cookies[0]!.name}=${second.cookies[0]!.value}`;
    await call('DELETE', `/api/devices/${second.json().device.id}`);
    expect((await built.app.inject({ url: '/api/state', headers: { cookie: other } })).statusCode).toBe(401);
  });
});

describe('API keys', () => {
  it('never hands a key back and does not store it in plain text', async () => {
    await addKeys();
    const body = (await call('GET', '/api/state')).body;
    expect(body).not.toContain(GOOD_MISTRAL);
    expect((await state()).keys).toEqual({ mistral: { last4: '1234' }, openrouter: { last4: '5678' } });
    for (const file of readdirSync(dataDir).filter((f) => f.startsWith('lyra.db'))) {
      expect(readFileSync(path.join(dataDir, file)).includes(GOOD_MISTRAL)).toBe(false);
    }
  });

  it('refuses a key the provider rejects', async () => {
    const response = await call('PUT', '/api/keys/mistral', { key: 'wrong-key-0000' });
    expect(response.statusCode).toBe(400);
    expect((await state()).keys.mistral).toBeNull();
  });
});

describe('chat', () => {
  it('asks for a key before it can reply', async () => {
    await send('hey');
    await settle();
    expect(await lastReply()).toMatchObject({ status: 'error', error: expect.stringContaining('key') });
  });

  it('replies using the Mistral default and counts the spend', async () => {
    await addKeys();
    await send('hello there');
    await settle();
    expect(await lastReply()).toMatchObject({ role: 'assistant', status: 'ok', text: 'you said: hello there', model: 'Mistral Small 4' });
    expect(provider.seen[0]!.body.model).toBe('mistral-small-latest');
    expect((await state()).spend.spent).toBeCloseTo((1000 * 0.15 + 500 * 0.6) / 1e6, 10);
  });

  it('does not post the same text twice', async () => {
    await addKeys();
    const clientId = randomUUID();
    await send('once', [], clientId);
    await send('once', [], clientId);
    await settle();
    expect((await state()).messages).toHaveLength(2);
  });

  it('answers double texts without ever ending the prompt on its own reply', async () => {
    await addKeys();
    await Promise.all([send('one'), send('two'), send('three')]);
    await send('four');
    await settle();
    const { messages } = await state();
    expect(messages.filter((m: any) => m.status === 'error')).toEqual([]);
    expect(messages.at(-1).role).toBe('assistant');
    for (const { body } of provider.seen) expect(body.messages.at(-1).role).not.toBe('assistant');
  });

  it('saves tasks when the model uses a tool', async () => {
    await addKeys();
    await send('remind me to email prof lee');
    await settle();
    const { tasks, messages } = await state();
    expect(tasks).toMatchObject([{ title: 'email prof lee', done: false }]);
    expect(messages.at(-1).actions).toMatchObject([{ type: 'task_added', taskId: tasks[0].id }]);
    expect(messages.at(-1).text).toBe('done, added it to your list');
    const toolMessage = provider.seen.at(-1)!.body.messages.at(-1);
    expect(toolMessage).toMatchObject({ role: 'tool', name: 'add_task', tool_call_id: 'call00000' });
  });

  it('sends photos to the model as data URLs', async () => {
    await addKeys();
    const id = await upload();
    await send('what is this', [id]);
    await settle();
    expect((await lastReply()).text).toBe('i can see 1 photo(s)');
    const user = provider.seen[0]!.body.messages.at(-1);
    expect(user.content[1].image_url.url).toMatch(/^data:image\/png;base64,/);
  });

  it('explains when a model cannot see photos, and retry works after switching', async () => {
    await addKeys();
    await call('PUT', '/api/model', { key: 'mistral:ministral-3b-latest' });
    await send('look', [await upload()]);
    await settle();
    const failed = await lastReply();
    expect(failed).toMatchObject({ status: 'error', error: expect.stringContaining("can't see photos") });
    await call('PUT', '/api/model', { key: 'openrouter:anthropic/claude-haiku-5.5' });
    expect((await call('POST', `/api/messages/${failed.id}/retry`)).statusCode).toBe(200);
    await settle();
    expect(await lastReply()).toMatchObject({ status: 'ok', text: 'i can see 1 photo(s)' });
    expect(provider.seen.at(-1)!.route).toBe('openrouter');
  });

  it('shows a readable error when the provider fails', async () => {
    await addKeys();
    await send('explode');
    await settle();
    expect(await lastReply()).toMatchObject({ status: 'error', error: expect.stringContaining('Mistral is having problems') });
  });

  it('can be stopped mid-reply', async () => {
    await addKeys();
    await send('slow one two three four five six');
    await new Promise((resolve) => setTimeout(resolve, 600));
    await call('POST', '/api/stop');
    await settle();
    const reply = await lastReply();
    expect(reply.status).toBe('stopped');
    expect(reply.text.length).toBeGreaterThan(0);
  });

  it('stops at the monthly cap', async () => {
    await addKeys();
    await call('PUT', '/api/settings', { spendCap: 0 });
    await send('hi');
    await settle();
    expect(await lastReply()).toMatchObject({ status: 'error', error: expect.stringContaining('cap') });
    expect(provider.seen).toHaveLength(0);
  });

  it('marks a reply cut off by a restart so it can be retried', async () => {
    built.store.addMessage({ role: 'assistant', status: 'streaming' });
    await built.app.close();
    await start();
    expect(await lastReply()).toMatchObject({ status: 'error' });
  });

  it('clears the chat and deletes the photo files', async () => {
    await addKeys();
    const id = await upload();
    await send('keep?', [id]);
    await settle();
    await call('DELETE', '/api/messages');
    expect((await state()).messages).toEqual([]);
    expect(existsSync(path.join(dataDir, 'images', id))).toBe(false);
  });
});

describe('photos', () => {
  it('rejects files that are not really images', async () => {
    const response = await call('POST', '/api/images', Buffer.from('<svg onload=alert(1)></svg>'), { 'content-type': 'image/png' });
    expect(response.statusCode).toBe(415);
  });

  it('rejects unknown photo ids on a message', async () => {
    expect((await send('x', [randomUUID()])).statusCode).toBe(400);
  });

  it('serves a photo back with its real type', async () => {
    const id = await upload();
    const response = await call('GET', `/api/images/${id}`);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.rawPayload.equals(PNG)).toBe(true);
  });
});
