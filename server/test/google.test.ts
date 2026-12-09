// Google Calendar through the app, against a stand-in for Google: the sign-in round trip (one-time state, PKCE),
// what is kept and how (the refresh token sealed, nothing from Google echoed back), reading events,
// failing safely, signing in again, and disconnecting for real.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { GoogleCalendar, GOOGLE_SCOPE } from '../src/google.ts';
import { startFakeGoogle, type FakeEvent, type FakeGoogle } from './fake-google.ts';
import { startFakeProvider } from './fake-provider.ts';

const CLIENT_ID = 'client-123.apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSPX-super-secret-value';
const PUBLIC_URL = 'https://uncooked.example';

let provider: Awaited<ReturnType<typeof startFakeProvider>>;
let google: FakeGoogle;
let dataDir: string;
let built: Awaited<ReturnType<typeof buildApp>>;
let cookie: string;

const hoursFromNow = (h: number) => new Date(Date.now() + h * 3600_000);
const ev = (id: string, title: string, startsInHours: number, hours = 1, extra: Partial<FakeEvent> = {}): FakeEvent => ({
  id, summary: title, start: { dateTime: hoursFromNow(startsInHours).toISOString() }, end: { dateTime: hoursFromNow(startsInHours + hours).toISOString() }, ...extra,
});

async function boot(extra: Partial<ReturnType<typeof loadConfig>> = {}) {
  return buildApp(
    {
      ...loadConfig({}), dataDir, webDir: path.join(dataDir, 'no-web'),
      mistralBaseUrl: provider.mistralBaseUrl, openrouterBaseUrl: provider.openrouterBaseUrl,
      publicUrl: PUBLIC_URL, googleClientId: CLIENT_ID, googleClientSecret: CLIENT_SECRET, googleBaseUrl: google.baseUrl, ...extra,
    },
    { pdfReader: null },
  );
}

beforeEach(async () => {
  provider = await startFakeProvider();
  google = await startFakeGoogle({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
  dataDir = mkdtempSync(path.join(tmpdir(), 'uncooked-google-'));
  built = await boot();
  const { code } = built.store.createPairCode(60_000);
  const paired = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'phone' } });
  cookie = `${paired.cookies[0]!.name}=${paired.cookies[0]!.value}`;
});

afterEach(async () => {
  await built.app.close();
  await provider.close();
  await google.close().catch(() => {});
  rmSync(dataDir, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
  built.app.inject({ method, url, payload: payload as object, headers: { cookie } });

/** The whole trip: Connect, Google's page, and the browser coming back with no login cookie. */
async function signIn() {
  const started = await call('POST', '/api/connectors/google/start');
  expect(started.statusCode).toBe(200);
  const auth = await fetch(started.json().url as string, { redirect: 'manual' });
  const back = new URL(auth.headers.get('location')!);
  return built.app.inject({ method: 'GET', url: back.pathname + back.search });
}
const sources = async () => (await call('GET', '/api/connectors')).json().calendars as { id: string; kind: string; host: string; name: string; eventCount: number; lastError: string }[];

describe('Google Calendar: switched on and off', () => {
  it('stays off, and says what is missing, until the client ID and secret are set', async () => {
    const bare = await buildApp({ ...loadConfig({}), dataDir: mkdtempSync(path.join(tmpdir(), 'uncooked-g-off-')), webDir: '/nope', publicUrl: PUBLIC_URL }, { pdfReader: null });
    const { code } = bare.store.createPairCode(60_000);
    const paired = await bare.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'x' } });
    const headers = { cookie: `${paired.cookies[0]!.name}=${paired.cookies[0]!.value}` };
    const list = (await bare.app.inject({ url: '/api/connectors', headers })).json().connectors as { id: string; status: string; needs?: string }[];
    const entry = list.find((c) => c.id === 'google')!;
    expect(entry.status).toBe('off');
    expect(entry.needs).toContain('GOOGLE_CLIENT_ID');
    const start = await bare.app.inject({ method: 'POST', url: '/api/connectors/google/start', headers });
    expect(start.statusCode).toBe(409);
    await bare.app.close();
  });

  it('asks for PUBLIC_URL when the server does not know its own address', async () => {
    const noUrl = await buildApp({
      ...loadConfig({}), dataDir: mkdtempSync(path.join(tmpdir(), 'uncooked-g-url-')), webDir: '/nope',
      googleClientId: CLIENT_ID, googleClientSecret: CLIENT_SECRET, publicUrl: undefined,
    }, { pdfReader: null });
    const { code } = noUrl.store.createPairCode(60_000);
    const paired = await noUrl.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'x' } });
    const headers = { cookie: `${paired.cookies[0]!.name}=${paired.cookies[0]!.value}` };
    const entry = ((await noUrl.app.inject({ url: '/api/connectors', headers })).json().connectors as { id: string; needs?: string }[]).find((c) => c.id === 'google')!;
    expect(entry.needs).toContain('PUBLIC_URL');
    await noUrl.app.close();
  });

  it('is ready when both are set, and only a paired device can start it', async () => {
    const list = (await call('GET', '/api/connectors')).json().connectors as { id: string; status: string }[];
    expect(list.find((c) => c.id === 'google')?.status).toBe('ready');
    expect((await built.app.inject({ method: 'POST', url: '/api/connectors/google/start' })).statusCode).toBe(401);
  });
});

describe('Google Calendar: signing in', () => {
  it('sends the owner to Google asking only to read the calendar, with a one-time state and PKCE', async () => {
    const started = (await call('POST', '/api/connectors/google/start')).json();
    const url = new URL(started.url);
    expect(url.origin).toBe(google.baseUrl);
    const q = url.searchParams;
    expect(q.get('client_id')).toBe(CLIENT_ID);
    expect(q.get('redirect_uri')).toBe(`${PUBLIC_URL}/api/connectors/google/callback`);
    expect(q.get('scope')).toBe(GOOGLE_SCOPE);
    expect(q.get('scope')).toContain('calendar.readonly');
    expect(q.get('access_type')).toBe('offline');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('state')!.length).toBeGreaterThan(20);
    expect(started.url).not.toContain(CLIENT_SECRET);
    const again = new URL((await call('POST', '/api/connectors/google/start')).json().url);
    expect(again.searchParams.get('state')).not.toBe(q.get('state'));
  });

  it('connects, reads the calendar, and shows today without needing the login cookie on the way back', async () => {
    google.events = [ev('a', 'Econ lecture', 1), ev('b', 'Office hours', 2, 1, { location: 'Room 12' })];
    const back = await signIn();
    expect(back.statusCode).toBe(200);
    expect(back.headers['content-type']).toContain('text/html');
    expect(back.headers['referrer-policy']).toBe('no-referrer');
    expect(back.body).toContain('Connected');

    const [source] = await sources();
    expect(source).toMatchObject({ kind: 'google', host: 'me@example.com', name: 'Google Calendar', eventCount: 2, lastError: '' });
    const events = (await call('GET', '/api/calendar?days=3')).json().events as { title: string; location: string }[];
    expect(events.map((e) => e.title)).toEqual(expect.arrayContaining(['Econ lecture', 'Office hours']));
    expect(events.find((e) => e.title === 'Office hours')?.location).toBe('Room 12');
  });

  it('swaps the code with the secret and the PKCE proof, and asks Google for nothing but the calendar', async () => {
    await signIn();
    const exchange = google.log.find((entry) => entry.path === '/token' && entry.body?.grant_type === 'authorization_code')!;
    expect(exchange.body).toMatchObject({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uri: `${PUBLIC_URL}/api/connectors/google/callback` });
    expect(exchange.body?.code_verifier?.length).toBeGreaterThan(30);
    for (const entry of google.log.filter((e) => e.path.startsWith('/calendar/v3/'))) expect(entry.method).toBe('GET'); // read only, always
  });

  it('keeps the refresh token sealed and never sends a token or the secret back to a device', async () => {
    await signIn();
    const stored = JSON.stringify(built.store.db.prepare('SELECT * FROM calendar_sources').all(), (_, v) => (v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : v));
    expect(stored).not.toContain(google.lastRefresh);
    const sealed = built.store.db.prepare('SELECT ciphertext FROM calendar_sources').get() as { ciphertext: Uint8Array };
    expect(Buffer.from(sealed.ciphertext).includes(Buffer.from(google.lastRefresh))).toBe(false);
    for (const url of ['/api/connectors', '/api/calendar?days=3', '/api/state']) {
      const text = (await call('GET', url)).body;
      expect(text).not.toContain(google.lastRefresh);
      expect(text).not.toContain(CLIENT_SECRET);
      expect(text).not.toContain('access-');
    }
  });

  it('accepts a state only once, and refuses unknown ones, with a page that reflects nothing it was sent', async () => {
    const started = (await call('POST', '/api/connectors/google/start')).json();
    const auth = await fetch(started.url, { redirect: 'manual' });
    const back = new URL(auth.headers.get('location')!);
    const path = back.pathname + back.search;
    expect((await built.app.inject({ method: 'GET', url: path })).statusCode).toBe(200);
    const replay = await built.app.inject({ method: 'GET', url: path });
    expect(replay.statusCode).toBe(400);
    expect(replay.body).toContain('Not connected');
    const forged = await built.app.inject({ method: 'GET', url: `${back.pathname}?code=whatever&state=${'x'.repeat(30)}` });
    expect(forged.statusCode).toBe(400);
    const reflect = await built.app.inject({ method: 'GET', url: `${back.pathname}?error=${encodeURIComponent('<script>alert(1)</script>')}` });
    expect(reflect.statusCode).toBe(400);
    expect(reflect.body).not.toContain('<script>');
    expect(reflect.body).not.toContain('alert');
    expect((await sources()).length).toBe(1);
  });

  it('says so, and adds nothing, when the owner says no at Google', async () => {
    const denied = await built.app.inject({ method: 'GET', url: '/api/connectors/google/callback?error=access_denied&state=x' });
    expect(denied.statusCode).toBe(400);
    expect(denied.body).toContain('nothing was connected');
    expect(await sources()).toEqual([]);
  });

  it('refuses a sign-in that took too long', async () => {
    let now = 1_000_000;
    const slow = new GoogleCalendar({ config: built.store ? { ...loadConfig({}), publicUrl: PUBLIC_URL, googleClientId: CLIENT_ID, googleClientSecret: CLIENT_SECRET, googleBaseUrl: google.baseUrl } : loadConfig({}), calendar: built.store.calendar, timeZone: () => 'UTC', now: () => now });
    const state = new URL(slow.start().url).searchParams.get('state')!;
    now += 11 * 60_000;
    await expect(slow.finish('code', state)).rejects.toThrow(/ran out/);
  });

  it('does not connect without a lasting sign-in, and does not blame the wrong thing', async () => {
    google.mode.exchange = 'no_refresh';
    const back = await signIn();
    expect(back.statusCode).toBe(502);
    expect(back.body).toContain('lasting sign-in');
    expect(await sources()).toEqual([]);
  });

  it('gives back a sign-in whose calendar access was not allowed', async () => {
    google.mode.exchange = 'wrong_scope';
    const back = await signIn();
    expect(back.statusCode).toBe(400);
    expect(google.revoked).toContain(google.lastRefresh);
    expect(await sources()).toEqual([]);
  });

  it('explains a wrong client ID or secret without printing either', async () => {
    google.mode.exchange = 'invalid_client';
    const back = await signIn();
    expect(back.statusCode).toBe(502);
    expect(back.body).toContain('client ID or secret');
    expect(back.body).not.toContain(CLIENT_SECRET);
    expect(back.body).not.toContain(CLIENT_ID);
  });
});

describe('Google Calendar: reading events', () => {
  it('shows timed and all-day events, and leaves out cancelled and declined ones', async () => {
    const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const next = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    google.events = [
      ev('t', 'Timed', 1),
      { id: 'd', summary: 'All day thing', start: { date: day }, end: { date: next } },
      ev('c', 'Cancelled thing', 1, 1, { status: 'cancelled' }),
      ev('n', 'Said no', 1, 1, { attendees: [{ self: true, responseStatus: 'declined' }, { responseStatus: 'accepted' }] }),
      ev('y', 'Said yes', 1, 1, { attendees: [{ self: true, responseStatus: 'accepted' }] }),
      { id: 'x', summary: 'No start' },
      { id: 'u', start: { dateTime: hoursFromNow(3).toISOString() }, end: { dateTime: hoursFromNow(4).toISOString() }, description: '<b>Bring</b>&nbsp;a pen &amp; paper' },
    ];
    await signIn();
    const events = (await call('GET', '/api/calendar?days=4')).json().events as { title: string; allDay: boolean; start: number; end: number; notes: string }[];
    const titles = events.map((e) => e.title);
    expect(titles).toEqual(expect.arrayContaining(['Timed', 'All day thing', 'Said yes', '(no title)']));
    expect(titles).not.toContain('Cancelled thing');
    expect(titles).not.toContain('Said no');
    const allDay = events.find((e) => e.title === 'All day thing')!;
    expect(allDay.allDay).toBe(true);
    expect(allDay.end - allDay.start).toBeGreaterThanOrEqual(23 * 3600_000);
    expect(allDay.end - allDay.start).toBeLessThanOrEqual(25 * 3600_000);
    expect(events.find((e) => e.title === '(no title)')?.notes).toBe('Bring a pen & paper');
    expect((await sources())[0]!.eventCount).toBe(events.length);
  });

  it('follows every page', async () => {
    google.pageSize = 100;
    google.events = Array.from({ length: 260 }, (_, i) => ev(`e${i}`, `Event ${i}`, 1 + i * 0.1, 0.05));
    await signIn();
    expect((await sources())[0]!.eventCount).toBe(260);
    expect(google.log.filter((e) => e.path.includes('/events?')).length).toBe(3);
  });

  it('uses the sign-in it already has, then refreshes it, and tries once more when Google says it is stale', async () => {
    google.events = [ev('a', 'First', 1)];
    await signIn();
    const [source] = await sources();
    const refreshes = () => google.log.filter((e) => e.body?.grant_type === 'refresh_token').length;
    await call('POST', `/api/calendar/sources/${source!.id}/sync`);
    expect(refreshes()).toBe(0); // the token from signing in was still good
    google.mode.api = 'stale_once';
    google.events = [ev('a', 'First', 1), ev('b', 'Second', 2)];
    const synced = await call('POST', `/api/calendar/sources/${source!.id}/sync`);
    expect(synced.statusCode).toBe(200);
    expect(refreshes()).toBe(1);
    expect((await sources())[0]!.eventCount).toBe(2);
  });

  it('is read again on its own schedule, and changes show up', async () => {
    google.events = [ev('a', 'Old title', 1)];
    await signIn();
    google.events = [ev('a', 'New title', 1)];
    await built.calendar.syncAll(0);
    const titles = ((await call('GET', '/api/calendar?days=3')).json().events as { title: string }[]).map((e) => e.title);
    expect(titles).toContain('New title');
    expect(titles).not.toContain('Old title');
  });

  it('keeps what it had and says why when Google fails, without passing along what Google said', async () => {
    google.events = [ev('a', 'Kept', 1)];
    await signIn();
    const [source] = await sources();
    google.mode.api = 'busy';
    const failed = await call('POST', `/api/calendar/sources/${source!.id}/sync`);
    expect(failed.statusCode).toBe(502);
    expect((await sources())[0]).toMatchObject({ eventCount: 1 });
    expect((await sources())[0]!.lastError).toContain('busy');
    google.mode.api = 'forbidden';
    expect((await call('POST', `/api/calendar/sources/${source!.id}/sync`)).json().error).toContain('Calendar API');
    google.mode.api = 'ok';
    expect((await call('POST', `/api/calendar/sources/${source!.id}/sync`)).statusCode).toBe(200);
    expect((await sources())[0]!.lastError).toBe('');
  });
});

describe('Google Calendar: when the sign-in ends, and signing in again', () => {
  it('says to connect again, and never answers 401 (which the app takes to mean the device was unpaired), when Google keeps refusing', async () => {
    google.events = [ev('a', 'Kept', 1)];
    await signIn();
    const [source] = await sources();
    google.mode.api = 'always_stale';
    const failed = await call('POST', `/api/calendar/sources/${source!.id}/sync`);
    expect(failed.statusCode).toBe(409);
    expect(failed.json().error).toContain('Connect it again');
    expect((await sources())[0]).toMatchObject({ eventCount: 1 });
    expect((await sources())[0]!.lastError).toContain('Connect it again');
  });

  it('says to connect again, keeps the events, and fixes itself on a new sign-in without making a second calendar', async () => {
    google.events = [ev('a', 'Still here', 1)];
    await signIn();
    const [source] = await sources();
    const firstRefresh = google.lastRefresh;
    google.mode.refresh = 'invalid_grant';
    google.accessTokens.clear();
    const failed = await call('POST', `/api/calendar/sources/${source!.id}/sync`);
    expect(failed.statusCode).toBe(409);
    expect(failed.json().error).toContain('Connect it again');
    expect((await sources())[0]).toMatchObject({ eventCount: 1 });

    google.mode.refresh = 'ok';
    expect((await signIn()).statusCode).toBe(200);
    const after = await sources();
    expect(after.length).toBe(1);
    expect(after[0]!.id).toBe(source!.id);
    expect(after[0]!.lastError).toBe('');
    expect(google.revoked).toContain(firstRefresh); // the old sign-in does not linger at Google
    expect((await call('POST', `/api/calendar/sources/${source!.id}/sync`)).statusCode).toBe(200);
  });
});

describe('Google Calendar: disconnecting', () => {
  it('cancels access at Google, then forgets the calendar and its events', async () => {
    google.events = [ev('a', 'Gone soon', 1)];
    await signIn();
    const [source] = await sources();
    const refresh = google.lastRefresh;
    const removed = await call('DELETE', `/api/calendar/sources/${source!.id}`);
    expect(removed.json()).toMatchObject({ ok: true, revoked: true });
    expect(google.revoked).toContain(refresh);
    expect(await sources()).toEqual([]);
    expect(((await call('GET', '/api/calendar?days=3')).json().events as unknown[]).length).toBe(0);
  });

  it('still removes it here, and says so, when Google cannot be reached', async () => {
    await signIn();
    const [source] = await sources();
    await google.close();
    const removed = await call('DELETE', `/api/calendar/sources/${source!.id}`);
    expect(removed.statusCode).toBe(200);
    expect(removed.json().revoked).toBe(false);
    expect(await sources()).toEqual([]);
  });
});
