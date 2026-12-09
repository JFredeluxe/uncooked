// What Lyra remembers, and what she gets to see for each reply.
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { pickTasks, trimHistory } from '../src/context.ts';
import { Vault } from '../src/crypto.ts';
import { MAX_MEMORIES, TEMPORARY_DAYS } from '../src/memory.ts';
import { systemPrompt } from '../src/prompt.ts';
import { Store } from '../src/store.ts';
import { runTool, toolDefinitions } from '../src/tools.ts';
import type { Message, Task } from '../src/types.ts';
import { GOOD_MISTRAL, GOOD_ROUTER, startFakeProvider } from './fake-provider.ts';

const DAY = 86_400_000;
let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'uncooked-memory-'));
  store = new Store(dir, new Vault(dir, 'a-secret'));
});
afterEach(() => {
  store.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const remember = (args: Record<string, unknown>) => runTool(store, 'remember', JSON.stringify(args), { messageId: 'msg-1' });

describe('saving notes', () => {
  it('keeps who made it, where it came from, and when', () => {
    const out = store.memories.add({ text: 'Has Econ on Tuesdays', category: 'School', source: 'lyra', sourceRef: 'msg-9' });
    expect(out.status).toBe('saved');
    const m = out.status === 'saved' ? out.memory : null;
    expect(m).toMatchObject({ kind: 'long', category: 'school', source: 'lyra', sourceRef: 'msg-9', pinned: false, pending: false, expiresAt: null });
    expect(m!.createdAt).toBeGreaterThan(0);
  });

  it('lets temporary notes lapse on their own, a week later by default', () => {
    const now = 1_000_000;
    const out = store.memories.add({ text: 'Visiting my aunt this week', kind: 'temporary' }, { now });
    expect(out.status === 'saved' && out.memory.expiresAt).toBe(now + TEMPORARY_DAYS * DAY);
    expect(store.memories.list({ now: now + 6 * DAY })).toHaveLength(1);
    expect(store.memories.list({ now: now + 8 * DAY })).toHaveLength(0);
    expect(store.memories.search('aunt', 5, now + 8 * DAY)).toHaveLength(0);
  });

  it('says it already knows something it was told twice', () => {
    store.memories.add({ text: 'Likes mornings off' });
    expect(store.memories.add({ text: 'likes mornings off' }).status).toBe('duplicate');
    expect(store.memories.list()).toHaveLength(1);
  });

  it('stops when memory is full', () => {
    for (let i = 0; i < MAX_MEMORIES; i++) store.memories.add({ text: `fact number ${i} about thing${i}x` });
    expect(store.memories.add({ text: 'one more entirely different sentence' }).status).toBe('full');
  });

  it('never stores passwords or card numbers', () => {
    expect(remember({ fact: 'my password is hunter22' }).result).toMatchObject({ error: expect.stringContaining('never stored') });
    expect(store.memories.list()).toHaveLength(0);
  });
});

describe('notes that seem to disagree', () => {
  beforeEach(() => {
    store.memories.add({ text: 'Works Tuesdays until 6pm' });
  });

  it('holds back a similar-looking note from Lyra instead of quietly adding it beside the old one', () => {
    const out = remember({ fact: 'Works Thursdays until 6pm' });
    expect(out.action).toBeUndefined();
    expect(out.result).toMatchObject({ ok: false, similar: [{ text: 'Works Tuesdays until 6pm' }] });
    expect(store.memories.list()).toHaveLength(1);
  });

  it('replaces the old one when Lyra says the new one is the update, and the old one can be brought back', () => {
    const old = store.memories.list()[0]!;
    const out = remember({ fact: 'Works Thursdays until 6pm', replaces: old.id });
    expect(out.action?.type).toBe('remembered');
    expect(store.memories.list().map((m) => m.text)).toEqual(['Works Thursdays until 6pm']);
    expect(store.memories.restore(old.id)).toBe(true);
    expect(store.memories.list()).toHaveLength(2);
  });

  it('does not treat unrelated notes as conflicts', () => {
    expect(remember({ fact: 'Allergic to peanuts' }).result).toMatchObject({ ok: true });
  });

  it('lets a person save it anyway, and tells them what it looks like', () => {
    const out = store.memories.add({ text: 'Works Thursdays until 6pm' }, { onConflict: 'save' });
    expect(out.status === 'saved' && out.similar.map((m) => m.text)).toEqual(['Works Tuesdays until 6pm']);
  });
});

describe('finding notes', () => {
  beforeEach(() => {
    store.memories.add({ text: 'Takes the 7:40 bus to campus', category: 'commute' });
    store.memories.add({ text: 'Roommate Sam has the lease', category: 'people' });
    store.memories.add({ text: 'Prefers study sessions in the library', category: 'school', kind: 'preference' });
  });

  it('matches on words and on the category, loosely', () => {
    expect(store.memories.search('what time is my bus').map((m) => m.text)).toEqual(['Takes the 7:40 bus to campus']);
    expect(store.memories.search('studying at the library')[0]?.text).toContain('library');
    expect(store.memories.search('commute')[0]?.text).toContain('bus');
    expect(store.memories.search('zebra')).toEqual([]);
    expect(store.memories.search('   ')).toEqual([]);
  });

  it('follows edits: the new words are found, the old ones are not', () => {
    const bus = store.memories.search('bus')[0]!;
    const changed = store.memories.update(bus.id, { text: 'Takes the train to campus', category: 'transit' });
    expect(changed).toMatchObject({ text: 'Takes the train to campus', category: 'transit' });
    expect(store.memories.search('bus')).toEqual([]);
    expect(store.memories.search('train')).toHaveLength(1);
    expect(store.memories.search('transit')).toHaveLength(1);
  });

  it('stops finding notes that are forgotten, and finds them again when they are restored', () => {
    const sam = store.memories.search('roommate')[0]!;
    store.memories.forget(sam.id);
    expect(store.memories.search('roommate')).toEqual([]);
    store.memories.restore(sam.id);
    expect(store.memories.search('roommate')).toHaveLength(1);
    store.memories.delete(sam.id);
    expect(store.memories.search('roommate')).toEqual([]);
  });

  it('is found by Lyra through recall', () => {
    const out = runTool(store, 'recall', JSON.stringify({ query: 'bus' }));
    expect(out.result).toMatchObject({ notes: [{ text: 'Takes the 7:40 bus to campus', category: 'commute' }] });
  });

  it('keeps working after a backup and restore, which can renumber rows', () => {
    for (let i = 0; i < 6; i++) store.memories.add({ text: `filler note ${i} about subject${i}x` });
    for (const m of store.memories.list().filter((x) => x.text.startsWith('filler'))) store.memories.delete(m.id);
    store.memories.add({ text: 'Sam moves out in May' });
    const copy = path.join(dir, 'copy.db');
    store.db.prepare('VACUUM INTO ?').run(copy);
    const restoredDir = mkdtempSync(path.join(tmpdir(), 'uncooked-memory-copy-'));
    try {
      copyFileSync(copy, path.join(restoredDir, 'lyra.db'));
      const again = new Store(restoredDir, new Vault(restoredDir, 'a-secret'));
      expect(again.memories.search('roommate').map((m) => m.text)).toEqual(['Roommate Sam has the lease']);
      expect(again.memories.search('moves out').map((m) => m.text)).toEqual(['Sam moves out in May']);
      again.db.close();
    } finally {
      rmSync(restoredDir, { recursive: true, force: true });
    }
  });
});

describe('automatic memory', () => {
  it('can be switched off: Lyra is not even offered the tool, and a stray call saves nothing', () => {
    store.setSetting('autoMemory', 'off');
    expect(toolDefinitions({ autoMemory: 'off' }).map((d) => d.function.name)).not.toContain('remember');
    expect(toolDefinitions({ autoMemory: 'on' }).map((d) => d.function.name)).toContain('remember');
    expect(remember({ fact: 'Likes tea' }).result).toMatchObject({ error: expect.stringContaining('switched off') });
    expect(store.memories.list()).toHaveLength(0);
  });

  it('can ask first: the note waits, is not used, and is kept only on a yes', () => {
    store.setSetting('autoMemory', 'ask');
    const out = remember({ fact: 'Likes tea' });
    expect(out.action?.type).toBe('memory_pending');
    expect(store.memories.list()).toHaveLength(0);
    expect(store.memories.search('tea')).toEqual([]);
    const waiting = store.memories.pendingList();
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ text: 'Likes tea', source: 'lyra', sourceRef: 'msg-1' });
    expect(store.memories.approve(waiting[0]!.id)).toMatchObject({ pending: false });
    expect(store.memories.list().map((m) => m.text)).toEqual(['Likes tea']);
    expect(store.memories.approve(waiting[0]!.id)).toBeNull();
  });
});

describe('what Lyra gets to see', () => {
  it('always includes pinned notes and preferences, then what matches the message, within a size limit', () => {
    store.memories.add({ text: 'Allergic to peanuts', pinned: true });
    store.memories.add({ text: 'Likes short answers', kind: 'preference' });
    for (let i = 0; i < 80; i++) store.memories.add({ text: `Unrelated fact ${i} about hobby${i}x and its ${'details '.repeat(10)}` });
    store.memories.add({ text: 'Bio exam is in room 204' });
    const { memories, hidden } = store.memories.relevant('where is my bio exam', { maxChars: 1500 });
    const texts = memories.map((m) => m.text);
    expect(texts).toContain('Allergic to peanuts');
    expect(texts).toContain('Likes short answers');
    expect(texts).toContain('Bio exam is in room 204');
    expect(memories.length).toBeLessThan(20);
    expect(hidden).toBe(83 - memories.length);
  });

  it('shows late tasks, ones they mention, and ones coming up, and says how many it left out', () => {
    const now = Date.parse('2027-01-05T08:00:00Z');
    const task = (id: string, title: string, due: string | null, createdAt = 1): Task =>
      ({ id, title, note: '', due, done: false, repeat: '', doneAt: null, createdAt, source: 'user', sourceRef: null, spaceId: null });
    const tasks = [
      task('late', 'Parking ticket', '2027-01-01'),
      task('soon', 'Lab report', '2027-01-08'),
      task('far', 'Dentist', '2027-06-01'),
      task('mentioned', 'Return library books', '2027-09-01'),
      ...Array.from({ length: 30 }, (_, i) => task(`n${i}`, `Someday thing ${i}`, null, 10 + i)),
      { ...task('done', 'Finished', null), done: true },
    ];
    const { tasks: shown, hidden } = pickTasks(tasks, 'when do i return the library books', now, 4);
    // Late first, then what they asked about, then what is coming up, then anything else with a date before "someday" items.
    expect(shown.map((t) => t.id).sort()).toEqual(['far', 'late', 'mentioned', 'soon']);
    expect(shown.some((t) => t.id === 'done')).toBe(false);
    expect(hidden).toBe(34 - 4);
    // A short list is returned whole.
    expect(pickTasks(tasks.slice(0, 3), '', now, 25)).toMatchObject({ hidden: 0 });
  });

  it('tells Lyra when it left things out, so she never calls a partial list complete', () => {
    const prompt = systemPrompt({ now: new Date(), timeZone: 'UTC', tasks: [], canUseTools: true, hidden: { tasks: 30, memories: 5 } });
    expect(prompt).toContain('30 more open tasks are not shown');
    expect(prompt).toContain('5 more saved notes are not shown');
    expect(prompt).toContain('Never say a list is complete');
    expect(systemPrompt({ now: new Date(), timeZone: 'UTC', tasks: [], canUseTools: true })).not.toContain('not shown');
  });

  it('trims long chats from the old end, but keeps the newest few whatever their size', () => {
    const msg = (seq: number, chars: number): Message =>
      ({ seq, id: String(seq), role: seq % 2 ? 'user' : 'assistant', text: 'x'.repeat(chars), images: [], actions: [], model: null, status: 'ok', error: null, clientId: null, createdAt: seq }) as unknown as Message;
    const many = Array.from({ length: 40 }, (_, i) => msg(i + 1, 1000));
    const trimmed = trimHistory(many, 10_000);
    expect(trimmed.at(-1)!.seq).toBe(40);
    expect(trimmed.length).toBeGreaterThan(5);
    expect(trimmed.length).toBeLessThan(15);
    expect(trimmed.map((m) => m.seq)).toEqual([...trimmed.map((m) => m.seq)].sort((a, b) => a - b));
    const huge = [msg(1, 100), msg(2, 100), msg(3, 100), msg(4, 100_000), msg(5, 100_000)];
    expect(trimHistory(huge, 1000).map((m) => m.seq)).toEqual([2, 3, 4, 5]);
  });
});

describe('through the app', () => {
  let provider: Awaited<ReturnType<typeof startFakeProvider>>;
  let built: Awaited<ReturnType<typeof buildApp>>;
  let cookie: string;
  let appDir: string;
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    built.app.inject({ method, url, payload: payload as object, headers: { cookie } });

  beforeEach(async () => {
    provider = await startFakeProvider();
    appDir = mkdtempSync(path.join(tmpdir(), 'uncooked-memory-app-'));
    built = await buildApp({
      ...loadConfig({}), dataDir: appDir, webDir: path.join(appDir, 'no-web'),
      mistralBaseUrl: provider.mistralBaseUrl, openrouterBaseUrl: provider.openrouterBaseUrl,
    });
    const { code } = built.store.createPairCode(60_000);
    const paired = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'phone' } });
    cookie = `${paired.cookies[0]!.name}=${paired.cookies[0]!.value}`;
  });
  afterEach(async () => {
    await built.app.close();
    await provider.close();
    rmSync(appDir, { recursive: true, force: true });
  });

  it('adds, edits, searches, filters and removes notes', async () => {
    const made = await call('POST', '/api/memories', { text: 'Has a chem lab on Fridays', category: 'School', kind: 'long', pinned: true });
    expect(made.statusCode).toBe(201);
    const id = made.json().memory.id as string;
    await call('POST', '/api/memories', { text: 'Plans a trip next week', kind: 'temporary' });
    expect((await call('GET', '/api/memories')).json().memories).toHaveLength(2);
    expect((await call('GET', '/api/memories?q=lab')).json().memories.map((m: { id: string }) => m.id)).toEqual([id]);
    expect((await call('GET', '/api/memories?kind=temporary')).json().memories).toHaveLength(1);
    expect((await call('GET', '/api/memories')).json().categories).toEqual(['school']);

    const edited = await call('PATCH', `/api/memories/${id}`, { text: 'Has a chem lab on Thursdays', pinned: false });
    expect(edited.json().memory).toMatchObject({ text: 'Has a chem lab on Thursdays', pinned: false });
    expect((await call('PATCH', `/api/memories/${randomUUID()}`, { text: 'whatever' })).statusCode).toBe(404);
    expect((await call('PATCH', `/api/memories/${id}`, { kind: 'nonsense' })).statusCode).toBe(400);

    expect((await call('DELETE', `/api/memories/${id}`)).statusCode).toBe(200);
    expect((await call('GET', '/api/state')).json().memories).toHaveLength(1);
  });

  it('warns about a similar note without refusing it', async () => {
    await call('POST', '/api/memories', { text: 'Works Tuesdays until 6pm' });
    const second = await call('POST', '/api/memories', { text: 'Works Thursdays until 6pm' });
    expect(second.statusCode).toBe(201);
    expect(second.json().similar.map((m: { text: string }) => m.text)).toEqual(['Works Tuesdays until 6pm']);
  });

  it('controls automatic memory from settings, and shows what is waiting', async () => {
    expect((await call('GET', '/api/state')).json().autoMemory).toBe('on');
    await call('PUT', '/api/settings', { spendCap: null, autoMemory: 'ask' });
    await call('PUT', '/api/keys/mistral', { key: GOOD_MISTRAL });
    await call('PUT', '/api/keys/openrouter', { key: GOOD_ROUTER });
    await call('POST', '/api/messages', { text: 'remember that I take the 7:40 bus', images: [], clientId: randomUUID(), timeZone: 'UTC' });
    while (built.engine.busy) await built.engine.idle();
    const state = (await call('GET', '/api/state')).json();
    expect(state.autoMemory).toBe('ask');
    expect(state.memories).toHaveLength(0);
    expect(state.pendingMemories).toHaveLength(1);
    const approved = await call('POST', `/api/memories/${state.pendingMemories[0].id}/approve`);
    expect(approved.statusCode).toBe(200);
    expect((await call('GET', '/api/state')).json().memories).toHaveLength(1);
    expect((await call('POST', `/api/memories/${state.pendingMemories[0].id}/approve`)).statusCode).toBe(404);
    expect((await call('PUT', '/api/settings', { spendCap: null, autoMemory: 'sometimes' })).statusCode).toBe(400);
  });

  it('puts only the relevant things in front of the model, and says so when it leaves things out', async () => {
    await call('PUT', '/api/keys/mistral', { key: GOOD_MISTRAL });
    await call('PUT', '/api/keys/openrouter', { key: GOOD_ROUTER });
    for (let i = 0; i < 40; i++) await call('POST', '/api/tasks', { title: `Someday thing ${i}`, clientId: randomUUID() });
    await call('POST', '/api/tasks', { title: 'Return library books', clientId: randomUUID() });
    for (let i = 0; i < 120; i++) built.store.memories.add({ text: `Unrelated fact ${i} about hobby${i}x with ${'padding '.repeat(12)}` });
    built.store.memories.add({ text: 'Bio exam is in room 204' });
    await call('POST', '/api/messages', { text: 'where is my bio exam and when do I return the library books', images: [], clientId: randomUUID(), timeZone: 'UTC' });
    while (built.engine.busy) await built.engine.idle();
    const system = provider.seen[0]!.body.messages[0].content as string;
    expect(system).toContain('Bio exam is in room 204');
    expect(system).toContain('Return library books');
    expect(system).toMatch(/\d+ more open tasks are not shown/);
    expect(system).toMatch(/\d+ more saved notes are not shown/);
    expect(system.length).toBeLessThan(14_000);
    // Lyra can still ask for the rest.
    expect(provider.seen[0]!.body.tools?.map((t: { function: { name: string } }) => t.function.name)).toEqual(expect.arrayContaining(['recall', 'list_tasks']));
  });
});
