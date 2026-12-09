import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { PushPayload } from '../src/push.ts';
import { runTool } from '../src/tools.ts';
import { wavSeconds } from '../src/voice.ts';
import { beep, GOOD_MISTRAL, GOOD_ROUTER, startFakeProvider } from './fake-provider.ts';

let provider: Awaited<ReturnType<typeof startFakeProvider>>;
let dataDir: string;
let built: Awaited<ReturnType<typeof buildApp>>;
let cookie: string;
let pushed: PushPayload[];
let pushStatus: number | null;

const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  built.app.inject({ method, url, payload: payload as object, headers: { cookie, ...headers } });
const state = async () => (await call('GET', '/api/state')).json();
const settle = async () => {
  while (built.engine.busy) await built.engine.idle();
};
const send = async (text: string, voice = false) => {
  await call('POST', '/api/messages', { text, images: [], clientId: randomUUID(), timeZone: 'America/New_York', voice });
  await settle();
};
const addKey = (route: 'mistral' | 'openrouter') =>
  call('PUT', `/api/keys/${route}`, { key: route === 'mistral' ? GOOD_MISTRAL : GOOD_ROUTER });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const subscribe = () =>
  call('PUT', '/api/push', { endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth: 'a' } });

beforeEach(async () => {
  provider = await startFakeProvider();
  dataDir = mkdtempSync(path.join(tmpdir(), 'uncooked-'));
  pushed = [];
  pushStatus = null;
  built = await buildApp(
    {
      ...loadConfig({}),
      dataDir,
      webDir: path.join(dataDir, 'no-web'),
      mistralBaseUrl: provider.mistralBaseUrl,
      openrouterBaseUrl: provider.openrouterBaseUrl,
    },
    {
      ringMs: 150,
      sendPush: async (_target, payload) => {
        if (pushStatus) throw Object.assign(new Error('gone'), { statusCode: pushStatus });
        pushed.push(payload);
      },
    },
  );
  const { code } = built.store.createPairCode(60_000);
  const response = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'phone' } });
  const set = response.cookies[0]!;
  cookie = `${set.name}=${set.value}`;
});

afterEach(async () => {
  await built.app.close();
  await provider.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('voice', () => {
  const wav = beep(2);
  const hear = (data: Buffer) => call('POST', '/api/voice/hear', data, { 'content-type': 'audio/wav' });

  it('reads the length of a recording', () => {
    expect(wavSeconds(wav)).toBeCloseTo(2, 2);
    expect(wavSeconds(Buffer.from('not audio at all, just some text padding here ok'))).toBeNull();
  });

  it('needs a key', async () => {
    const response = await hear(wav);
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toMatch(/key/i);
  });

  it.each(['mistral', 'openrouter'] as const)('hears and speaks through %s, and counts the spend', async (route) => {
    await addKey(route);
    expect((await hear(wav)).json()).toEqual({ text: 'what is due this week' });
    const said = await call('POST', '/api/voice/say', { text: 'two things' });
    expect(said.statusCode).toBe(200);
    expect(said.headers['content-type']).toBe('audio/mpeg');
    expect(wavSeconds(said.rawPayload)).toBeGreaterThan(0);
    expect(provider.spoken).toEqual([{ route, input: 'two things' }]);
    expect((await state()).spend.spent).toBeGreaterThan(0);
  });

  it('turns away files that are not WAV audio', async () => {
    await addKey('mistral');
    expect((await hear(Buffer.from('hello'))).statusCode).toBe(415);
  });

  it('stops at the monthly cap', async () => {
    await addKey('mistral');
    await call('PUT', '/api/settings', { spendCap: 0 });
    expect((await hear(wav)).json().error).toMatch(/cap/);
    expect(provider.heard).toHaveLength(0);
  });

  it('tells the model it is on a call only for spoken texts', async () => {
    await addKey('mistral');
    await send('hello there', true);
    expect(provider.seen.at(-1)!.body.messages[0].content).toMatch(/on a voice call/);
    await send('typing now');
    expect(provider.seen.at(-1)!.body.messages[0].content).not.toMatch(/on a voice call/);
  });
});

describe('calls from Lyra', () => {
  const ringNow = async (reason = 'your quiz') => {
    const { call: made } = (await call('POST', '/api/calls', { reason })).json();
    return made.id as string;
  };

  it('rings, buzzes devices, and can be answered once', async () => {
    await subscribe();
    const id = await ringNow();
    expect((await state()).ringing).toMatchObject({ id, status: 'ringing' });
    const answered = await call('POST', `/api/calls/${id}/answer`);
    expect(answered.json().opening).toBe("Hey, it's Lyra. I'm calling about your quiz.");
    expect((await call('POST', `/api/calls/${id}/answer`)).statusCode).toBe(409);
    expect((await state()).ringing).toBeNull();
    expect((await state()).messages.at(-1).text).toMatch(/calling about your quiz/);
    expect(pushed.map((p) => p.type)).toEqual(['ring', 'ended']);
  });

  it('goes to missed when nobody picks up', async () => {
    await subscribe();
    await ringNow();
    await wait(300);
    expect((await state()).ringing).toBeNull();
    expect((await state()).messages.at(-1).text).toMatch(/I tried calling you about your quiz/);
    expect(pushed.map((p) => p.type)).toEqual(['ring', 'missed']);
  });

  it('can be declined', async () => {
    const id = await ringNow();
    expect((await call('POST', `/api/calls/${id}/decline`)).statusCode).toBe(200);
    expect((await state()).messages.at(-1).text).toMatch(/you were busy/);
  });

  it('forgets a push subscription the browser has dropped', async () => {
    await subscribe();
    pushStatus = 410;
    await ringNow();
    await wait(50);
    expect(built.store.pushTargets()).toHaveLength(0);
  });

  it('only accepts https push addresses', async () => {
    const response = await call('PUT', '/api/push', { endpoint: 'http://10.0.0.1/x', keys: { p256dh: 'p', auth: 'a' } });
    expect(response.statusCode).toBe(400);
  });

  it('lets the model schedule a call, which can be cancelled', async () => {
    await addKey('mistral');
    await send('call me before the dentist');
    const now = await state();
    expect(now.upcomingCalls).toHaveLength(1);
    expect(now.messages.at(-1).actions[0]).toMatchObject({ type: 'call_scheduled', title: 'your dentist visit' });
    expect(now.ringing).toBeNull();
    expect((await call('DELETE', `/api/calls/${now.upcomingCalls[0].id}`)).statusCode).toBe(200);
    expect((await state()).upcomingCalls).toHaveLength(0);
  });

  it('refuses a call time that has no UTC offset', async () => {
    const result = runTool(built.store, 'schedule_call', JSON.stringify({ reason: 'x', at: '2030-01-01T18:00:00' }));
    expect(JSON.stringify(result.result)).toMatch(/UTC offset/);
    expect(built.store.callsWith('scheduled')).toHaveLength(0);
  });

  it('rings a scheduled call when its time comes', async () => {
    built.store.addCall('lab report', Date.now() - 5000);
    built.calls.tick();
    expect((await state()).ringing).toMatchObject({ reason: 'lab report' });
  });

  it('marks a call that is long overdue as missed instead of ringing it', async () => {
    built.store.addCall('old news', Date.now() - 3600_000);
    built.calls.tick();
    expect((await state()).ringing).toBeNull();
    expect((await state()).messages.at(-1).text).toMatch(/old news/);
  });

  it('keeps the chat usable after a missed call note', async () => {
    await addKey('mistral');
    await send('hi');
    await ringNow();
    await wait(300);
    await send('sorry, was in class');
    const messages = provider.seen.at(-1)!.body.messages;
    expect(messages.at(-1).role).toBe('user');
    expect((await state()).messages.at(-1).status).toBe('ok');
    const roles = messages.map((m: { role: string }) => m.role);
    expect(roles.some((role: string, i: number) => role === 'assistant' && roles[i + 1] === 'assistant')).toBe(false);
  });
});

describe('the phone app listening for calls', () => {
  const listen = (seen = '', wait = 0) => call('GET', `/api/calls?wait=${wait}&seen=${encodeURIComponent(seen)}`);

  it('needs a paired device', async () => {
    expect((await built.app.inject({ method: 'GET', url: '/api/calls' })).statusCode).toBe(401);
  });

  it('answers at once when something is new, and otherwise waits for it', async () => {
    const first = (await listen()).json();
    expect(first).toMatchObject({ ringing: null, upcoming: [] });

    const waiting = listen(first.sig, 5);
    await wait(30);
    await call('POST', '/api/calls', { reason: 'rent', inSeconds: 0 });
    const next = (await waiting).json();
    expect(next.sig).not.toBe(first.sig);
    expect(next.ringing).toMatchObject({ reason: 'rent' });
  });

  it('wakes up for a call Lyra plans herself', async () => {
    await addKey('mistral');
    const first = (await listen()).json();
    const started = Date.now();
    const waiting = listen(first.sig, 10);
    await wait(30);
    await send('call me');
    expect((await waiting).json().sig).not.toBe(first.sig);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('gives up after the wait when nothing happens', async () => {
    const first = (await listen()).json();
    const started = Date.now();
    expect((await listen(first.sig, 1)).json().sig).toBe(first.sig);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  });
});
