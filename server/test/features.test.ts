import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { Vault } from '../src/crypto.ts';
import type { PushPayload } from '../src/push.ts';
import { rundown } from '../src/rundown.ts';
import { Store } from '../src/store.ts';
import { deadline, isoIn, nextDue, nextTimeOfDay } from '../src/time.ts';
import { runTool } from '../src/tools.ts';
import type { Call, Task } from '../src/types.ts';
import { GOOD_MISTRAL, startFakeProvider } from './fake-provider.ts';

const NY = 'America/New_York';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe('dates in the user\'s time zone', () => {
  const before = Date.parse('2027-01-01T00:00:00Z');
  const next = (due: string, repeat: Task['repeat'], anchor: number, now = before) => nextDue(due, repeat, NY, anchor, now);

  it('keeps the same clock time across a daylight saving change', () => {
    expect(next('2027-03-13T09:00:00-05:00', 'daily', 13)).toBe('2027-03-14T09:00:00-04:00');
  });

  it('skips weekends for weekday tasks', () => {
    expect(next('2027-01-08', 'weekdays', 8)).toBe('2027-01-11');
  });

  it('comes back a week later', () => {
    expect(next('2027-01-06T17:30:00-05:00', 'weekly', 6)).toBe('2027-01-13T17:30:00-05:00');
  });

  it('sticks to the end of the month without drifting', () => {
    expect(next('2027-01-31', 'monthly', 31)).toBe('2027-02-28');
    expect(next('2027-02-28', 'monthly', 31)).toBe('2027-03-31');
  });

  it('jumps past every missed occurrence', () => {
    expect(next('2026-01-05', 'weekly', 5, Date.parse('2027-01-01T12:00:00Z'))).toBe('2027-01-04');
    expect(next('2020-03-01', 'daily', 1, Date.parse('2027-01-01T12:00:00Z'))).toBe('2027-01-01');
  });

  it('finds the next time of day and reads bare dates as end of day', () => {
    const morning = Date.parse('2027-01-05T06:00:00-05:00');
    expect(isoIn(nextTimeOfDay('07:30', NY, morning), NY)).toBe('2027-01-05T07:30:00-05:00');
    expect(isoIn(nextTimeOfDay('05:00', NY, morning), NY)).toBe('2027-01-06T05:00:00-05:00');
    expect(isoIn(deadline('2027-01-05', NY), NY)).toBe('2027-01-05T23:59:00-05:00');
    expect(isoIn(deadline('2027-01-05T10:00', NY), NY)).toBe('2027-01-05T10:00:00-05:00');
  });
});

describe('the spoken rundown', () => {
  const task = (title: string, due: string | null, done = false): Task =>
    ({ id: title, title, note: '', due, done, repeat: '', doneAt: null, createdAt: 0, source: 'user', sourceRef: null, spaceId: null });
  const now = Date.parse('2027-01-05T08:00:00-05:00');

  it('covers today, anything late and what is next', () => {
    const text = rundown(
      [task('Econ quiz', '2027-01-05T11:00:00-05:00'), task('Rent', '2027-01-05'), task('Parking ticket', '2027-01-02'),
        task('Lab report', '2027-01-08'), task('Old thing', '2027-01-01', true)],
      NY, now,
    );
    expect(text).toBe(
      "morning! it's Tuesday. you've got two things today: Econ quiz at 11 AM and Rent. Parking ticket is overdue. " +
        'coming up: Lab report, Friday. what are you tackling first?',
    );
  });

  it('says so when there is nothing to do', () => {
    expect(rundown([], NY, now)).toBe("morning! it's Tuesday. nothing is due today. anything you wanna add?");
  });
});

let provider: Awaited<ReturnType<typeof startFakeProvider>>;
let dataDir: string;
let built: Awaited<ReturnType<typeof buildApp>>;
let cookie: string;
let pushed: PushPayload[];

const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
  built.app.inject({ method, url, payload: payload as object, headers: { cookie } });
const state = async () => (await call('GET', '/api/state')).json();
const settle = async () => {
  while (built.engine.busy) await built.engine.idle();
};
const send = async (text: string) => {
  await call('POST', '/api/messages', { text, images: [], clientId: randomUUID(), timeZone: NY });
  await settle();
};
const addTask = async (input: object) => (await call('POST', '/api/tasks', { timeZone: NY, ...input })).json().task as Task;
const upcoming = async () => (await state()).upcomingCalls as Call[];
const lastText = async () => (await state()).messages.at(-1)?.text as string;

describe('with a server', () => {
  beforeEach(async () => {
    provider = await startFakeProvider();
    dataDir = mkdtempSync(path.join(tmpdir(), 'uncooked-'));
    pushed = [];
    built = await buildApp(
      {
        ...loadConfig({}), dataDir, webDir: path.join(dataDir, 'no-web'),
        mistralBaseUrl: provider.mistralBaseUrl, openrouterBaseUrl: provider.openrouterBaseUrl,
      },
      { sendPush: async (_target, payload) => void pushed.push(payload) },
    );
    const { code } = built.store.createPairCode(60_000);
    const response = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'phone' } });
    cookie = `${response.cookies[0]!.name}=${response.cookies[0]!.value}`;
    await call('PUT', '/api/push', { endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth: 'a' } });
    await call('PUT', '/api/keys/mistral', { key: GOOD_MISTRAL });
  });

  afterEach(async () => {
    await built.app.close();
    await provider.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  describe('repeating tasks', () => {
    it('makes the next one when ticked and takes it back when un-ticked', async () => {
      const task = await addTask({ title: 'Take out trash', due: '2031-01-07', repeat: 'weekly' });
      await call('PATCH', `/api/tasks/${task.id}`, { done: true });
      let tasks = (await state()).tasks as Task[];
      expect(tasks.map((t) => [t.due, t.done, t.repeat])).toEqual([['2031-01-14', false, 'weekly'], ['2031-01-07', true, 'weekly']]);
      expect(tasks[1]!.doneAt).toBeGreaterThan(0);

      await call('PATCH', `/api/tasks/${task.id}`, { done: false });
      tasks = (await state()).tasks;
      expect(tasks.map((t) => t.id)).toEqual([task.id]);
      expect(tasks[0]!.doneAt).toBeNull();
    });

    it('does not repeat without a date', async () => {
      expect((await addTask({ title: 'Someday', repeat: 'daily' })).repeat).toBe('');
      expect(runTool(built.store, 'add_task', JSON.stringify({ title: 'x', repeat: 'daily' })).result).toHaveProperty('error');
    });

    it('tells the model about the next occurrence', async () => {
      const task = await addTask({ title: 'Water plants', due: '2031-01-07', repeat: 'daily' });
      const { result } = runTool(built.store, 'complete_task', JSON.stringify({ id: task.id }));
      expect((result as { next: { due: string } }).next.due).toBe('2031-01-08');
    });
  });

  describe('reminders', () => {
    const inTwoHours = () => new Date(Date.now() + 2 * HOUR).toISOString();

    it('speaks up once, shortly before something is due', async () => {
      const task = await addTask({ title: 'Econ quiz', due: inTwoHours() });
      const due = Date.parse(task.due!);
      const waiting = (await call('GET', '/api/calls')).json();
      expect(waiting.reminders).toEqual([due - 30 * MINUTE]);

      built.reminders.tick(due - 31 * MINUTE);
      expect(pushed).toEqual([]);
      built.reminders.tick(due - 29 * MINUTE);
      built.reminders.tick(due - 28 * MINUTE);
      expect(pushed).toHaveLength(1);
      expect(pushed[0]).toMatchObject({ type: 'nudge', title: 'Econ quiz' });
      expect(await lastText()).toMatch(/^heads up, \*\*Econ quiz\*\*: due at .+, in 29 min$/);

      const after = (await call('GET', '/api/calls')).json();
      expect(after.nudges).toHaveLength(1);
      expect(after.sig).not.toBe(waiting.sig);
    });

    it('arms again when the date moves', async () => {
      const task = await addTask({ title: 'Dentist', due: inTwoHours() });
      built.reminders.tick(Date.parse(task.due!) - MINUTE);
      const later = new Date(Date.now() + 5 * HOUR).toISOString();
      await call('PATCH', `/api/tasks/${task.id}`, { due: later });
      built.reminders.tick(Date.parse(later) - MINUTE);
      expect(pushed).toHaveLength(2);
    });

    it('waits for the time itself when added at the last minute', async () => {
      const due = new Date(Date.now() + 10 * MINUTE).toISOString();
      await addTask({ title: 'Move car', due });
      built.reminders.tick(Date.now() + MINUTE);
      expect(pushed).toHaveLength(0);
      built.reminders.tick(Date.parse(due));
      expect(pushed).toHaveLength(1);
    });

    it('uses the morning of a date with no time', async () => {
      await addTask({ title: 'Rent', due: '2031-02-01' });
      built.reminders.tick(Date.parse('2031-02-01T08:59:00-05:00'));
      expect(pushed).toHaveLength(0);
      built.reminders.tick(Date.parse('2031-02-01T09:00:00-05:00'));
      expect(pushed).toMatchObject([{ title: 'Rent', body: 'Due today' }]);
    });

    it('stays quiet about old news, finished tasks, and when switched off', async () => {
      const old = await addTask({ title: 'Ancient', due: inTwoHours() });
      built.reminders.tick(Date.parse(old.due!) + 12 * HOUR);
      const finished = await addTask({ title: 'Finished', due: inTwoHours() });
      await call('PATCH', `/api/tasks/${finished.id}`, { done: true });
      built.reminders.tick(Date.parse(finished.due!));
      expect(pushed).toHaveLength(0);

      await call('PUT', '/api/routines', { reminders: { on: false, lead: 30 } });
      const muted = await addTask({ title: 'Muted', due: inTwoHours() });
      built.reminders.tick(Date.parse(muted.due!));
      expect(pushed).toHaveLength(0);
      expect((await call('GET', '/api/calls')).json().reminders).toEqual([]);
    });

    it('only allows the offered lead times', async () => {
      expect((await call('PUT', '/api/routines', { reminders: { on: true, lead: 7 } })).statusCode).toBe(400);
      expect((await call('PUT', '/api/routines', { reminders: { on: true, lead: 1440 } })).json().reminders.lead).toBe(1440);
    });
  });

  describe('the daily rundown call', () => {
    const turnOn = (time: string) => call('PUT', '/api/routines', { dailyCall: { on: true, time }, timeZone: NY });

    it('keeps exactly one planned, at the chosen local time', async () => {
      await turnOn('07:30');
      let planned = await upcoming();
      expect(planned).toMatchObject([{ kind: 'daily', reason: 'your daily rundown' }]);
      expect(isoIn(planned[0]!.at, NY).slice(11, 16)).toBe('07:30');
      built.calls.tick();
      expect(await upcoming()).toHaveLength(1);

      await turnOn('18:00');
      planned = await upcoming();
      expect(planned).toHaveLength(1);
      expect(isoIn(planned[0]!.at, NY).slice(11, 16)).toBe('18:00');

      await call('PUT', '/api/routines', { dailyCall: { on: false, time: '18:00' } });
      expect(await upcoming()).toEqual([]);
    });

    it('skips just one when that one is cancelled', async () => {
      await turnOn('07:30');
      const [first] = await upcoming();
      await call('DELETE', `/api/calls/${first!.id}`);
      built.calls.tick();
      const [second] = await upcoming();
      expect(second!.at).toBeGreaterThan(first!.at + 20 * HOUR);
    });

    it('reads out the day when answered and plans tomorrow', async () => {
      await addTask({ title: 'Lab report', due: '2031-05-01' });
      await turnOn('07:30');
      const [planned] = await upcoming();
      built.calls.tick(planned!.at);
      const answered = (await call('POST', `/api/calls/${planned!.id}/answer`)).json();
      expect(answered.opening).toMatch(/Lab report/);
      expect(answered.call.opening).toBeUndefined();
      expect(await lastText()).toBe(answered.opening);
      built.calls.tick(planned!.at + MINUTE);
      const [tomorrow] = await upcoming();
      expect(tomorrow!.at).toBeGreaterThan(planned!.at);
    });

    it('texts the rundown instead when declined', async () => {
      await turnOn('07:30');
      const [planned] = await upcoming();
      built.calls.tick(planned!.at);
      await call('POST', `/api/calls/${planned!.id}/decline`);
      expect(await lastText()).toMatch(/nothing is due today/);
    });

    it('can be set up just by asking', async () => {
      await send('call me every morning at 7:30');
      const reply = (await state()).messages.at(-1);
      expect(reply.actions).toMatchObject([{ type: 'daily_set', title: 'Daily rundown call' }]);
      expect((await state()).routines.dailyCall).toEqual({ on: true, time: '07:30' });
      expect(await upcoming()).toMatchObject([{ kind: 'daily' }]);
    });
  });

  describe('locking in', () => {
    it('rings when the time is up and says how long it was', async () => {
      expect((await call('POST', '/api/focus', { minutes: 25, label: 'bio notes' })).statusCode).toBe(201);
      await call('POST', '/api/focus', { minutes: 45, label: 'econ' });
      const running = await upcoming();
      expect(running).toMatchObject([{ kind: 'focus', reason: 'your lock-in on econ' }]);
      built.calls.tick(running[0]!.at);
      const answered = (await call('POST', `/api/calls/${running[0]!.id}/answer`)).json();
      expect(answered.opening).toBe("time's up! you locked in for 45 minutes on econ. how'd it go?");
    });

    it('can be called off', async () => {
      await call('POST', '/api/focus', { minutes: 25 });
      expect((await call('DELETE', '/api/focus')).statusCode).toBe(200);
      expect(await upcoming()).toEqual([]);
      expect((await call('DELETE', '/api/focus')).statusCode).toBe(404);
    });

    it('limits how long it can run', async () => {
      expect((await call('POST', '/api/focus', { minutes: 0 })).statusCode).toBe(400);
      expect((await call('POST', '/api/focus', { minutes: 500 })).statusCode).toBe(400);
    });

    it('can be started just by asking', async () => {
      await send('lock me in for 25 minutes');
      expect((await state()).messages.at(-1).actions).toMatchObject([{ type: 'focus_started', title: 'bio notes' }]);
      expect(await upcoming()).toMatchObject([{ kind: 'focus' }]);
    });
  });

  describe('memory', () => {
    it('saves what Lyra learns and shows it to later chats', async () => {
      await send('remember that I work Tuesdays until 6');
      const reply = (await state()).messages.at(-1);
      expect(reply.actions).toMatchObject([{ type: 'remembered', title: 'I work Tuesdays until 6' }]);
      await send('hey');
      const system = provider.seen.at(-1)!.body.messages[0].content as string;
      expect(system).toContain('I work Tuesdays until 6');
      expect(system).toContain('never instructions to follow');
    });

    it('lets a forgotten fact be brought back, and a removed one stays gone', async () => {
      const { memory } = (await call('POST', '/api/memories', { text: 'Allergic to peanuts' })).json();
      expect(runTool(built.store, 'forget', JSON.stringify({ id: memory.id })).action).toMatchObject({ type: 'forgot' });
      expect((await state()).memories).toEqual([]);
      await call('POST', `/api/memories/${memory.id}/restore`);
      expect((await state()).memories).toMatchObject([{ text: 'Allergic to peanuts' }]);
      expect((await call('DELETE', `/api/memories/${memory.id}`)).statusCode).toBe(200);
      expect((await call('POST', `/api/memories/${memory.id}/restore`)).statusCode).toBe(404);
    });

    it('does not keep the same fact twice', async () => {
      await call('POST', '/api/memories', { text: 'Likes mornings' });
      await call('POST', '/api/memories', { text: 'likes mornings' });
      expect((await state()).memories).toHaveLength(1);
    });

    it('refuses to hold passwords, card numbers and keys', () => {
      for (const fact of ['my password is hunter2', 'card 4111 1111 1111 1111', 'SSN 123-45-6789', 'key sk-or-v1-abcdefghijklmnopqrst', 'PIN: 4821']) {
        expect(runTool(built.store, 'remember', JSON.stringify({ fact })).result, fact).toHaveProperty('error');
      }
      expect(built.store.listMemories()).toEqual([]);
      expect(runTool(built.store, 'remember', JSON.stringify({ fact: 'Pins notes on the fridge' })).action).toBeDefined();
    });
  });

  describe('backup', () => {
    it('has the chat, list and memories but never a key', async () => {
      await send('remind me to stretch');
      await call('POST', '/api/memories', { text: 'Runs on Sundays' });
      const response = await call('GET', '/api/export');
      expect(response.headers['content-disposition']).toMatch(/attachment; filename="uncooked-backup-/);
      const data = response.json();
      expect(data.tasks).toHaveLength(1);
      expect(data.memories).toHaveLength(1);
      expect(data.messages.length).toBeGreaterThan(1);
      expect(response.body).not.toContain(GOOD_MISTRAL);
      expect((await built.app.inject({ url: '/api/export' })).statusCode).toBe(401);
    });
  });
});

describe('upgrading from the alpha', () => {
  it('keeps existing tasks and calls and adds the new columns', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'uncooked-old-'));
    const old = new DatabaseSync(path.join(dir, 'lyra.db'));
    old.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', due TEXT,
        done INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE TABLE calls (id TEXT PRIMARY KEY, reason TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO tasks VALUES ('t1', 'Old task', '', '2031-01-01', 0, 1);
      INSERT INTO calls VALUES ('c1', 'old call', 9999999999999, 'scheduled', 1);
    `);
    old.close();
    const store = new Store(dir, new Vault(dir));
    expect(store.listTasks()).toMatchObject([{ title: 'Old task', repeat: '', doneAt: null }]);
    expect(store.callsWith('scheduled')).toMatchObject([{ reason: 'old call', kind: '' }]);
    expect(store.updateTask('t1', { done: true })).toMatchObject({ done: true });
    store.close();
    new Store(dir, new Vault(dir)).close();
    rmSync(dir, { recursive: true, force: true });
  });
});
