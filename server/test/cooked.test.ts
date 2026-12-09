// The Cooked Meter: honest, configurable, kind, and right across time zones.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { cookedMeter, DEFAULT_COOKED, LEVEL_NAMES, LEVEL_QUIPS, type MeterTask } from '../src/cooked.ts';

const NY = 'America/New_York';
// 10:00 on Wed 9 Dec 2026 in New York.
const NOW = Date.parse('2026-12-09T15:00:00Z');

let n = 0;
const task = (due: string | null, patch: Partial<MeterTask> = {}): MeterTask => ({ id: `t${++n}`, title: `Task ${n}`, due, done: false, ...patch });
const meter = (tasks: MeterTask[], settings = {}, now = NOW, timeZone = NY) => cookedMeter(tasks, { now, timeZone, settings });

const OVERDUE = '2026-12-08';
const TODAY = '2026-12-09';
const TOMORROW = '2026-12-10';
const THIS_WEEK = '2026-12-14';

describe('how cooked you are', () => {
  it('matches the original meter at the default settings', () => {
    expect(meter([]).level).toBe(0);
    expect(meter([task(TOMORROW)]).level).toBe(1);
    expect(meter([task(TODAY)]).level).toBe(1);
    expect(meter([task(OVERDUE)]).level).toBe(2);
    expect(meter([task(TODAY), task(TODAY)]).level).toBe(2);
    expect(meter([task(TODAY), task(TODAY), task(TODAY)]).level).toBe(3);
    expect(meter([task(OVERDUE), task(OVERDUE), task(OVERDUE), task(OVERDUE)]).level).toBe(4);
  });

  it('ignores finished tasks and tasks with no date', () => {
    const m = meter([task(OVERDUE, { done: true }), task(null), task(TODAY, { done: true })]);
    expect(m).toMatchObject({ level: 0, name: 'Uncooked', detail: '' });
  });

  it('says what adds up to it, so it is never a mystery', () => {
    const m = meter([task(OVERDUE), task(TODAY), task(TODAY), task(TOMORROW)]);
    expect(m.detail).toBe('1 overdue, 2 due today, 1 due tomorrow');
    expect(m.factors.map((f) => [f.label, f.count])).toEqual([['overdue', 1], ['due today', 2], ['due tomorrow', 1]]);
  });

  it('tells you what is next when nothing is pressing', () => {
    const soon = task('2026-12-20', { title: 'Essay' });
    const m = meter([soon, task('2026-12-25')]);
    expect(m.level).toBe(0);
    expect(m.detail).toBe('');
    expect(m.next).toEqual({ title: 'Essay', at: expect.any(Number) });
  });
});

describe('settings', () => {
  it('can be turned off completely', () => {
    const m = meter([task(OVERDUE), task(OVERDUE)], { enabled: false });
    expect(m).toMatchObject({ enabled: false, level: 0, name: '', plan: [], factors: [] });
  });

  it('plain tone swaps the names', () => {
    expect(meter([task(OVERDUE)], { tone: 'plain' }).name).toBe('Busy');
    expect(meter([task(OVERDUE)], { tone: 'playful' }).name).toBe('Kinda cooked');
  });

  it('sensitivity changes how fast a pile counts as a lot', () => {
    const pile = [task(TODAY), task(TODAY)];
    expect(meter(pile, { sensitivity: 'chill' }).level).toBe(1);
    expect(meter(pile, { sensitivity: 'normal' }).level).toBe(2);
    expect(meter(pile, { sensitivity: 'strict' }).level).toBe(3);
  });

  it('lookahead decides how far ahead things count', () => {
    const list = [task(TOMORROW), task(THIS_WEEK), task('2026-12-18')];
    expect(meter(list, { lookahead: 'today' }).level).toBe(0);
    expect(meter(list, { lookahead: 'tomorrow' }).factors.map((f) => f.label)).toEqual(['due tomorrow']);
    expect(meter(list, { lookahead: 'week' }).factors.map((f) => [f.label, f.count])).toEqual([['due tomorrow', 1], ['due this week', 1]]);
  });

  it('defaults are on, playful, normal and tomorrow', () => {
    expect(DEFAULT_COOKED).toEqual({ enabled: true, tone: 'playful', sensitivity: 'normal', lookahead: 'tomorrow' });
  });
});

describe('time zones and daylight saving', () => {
  it('uses your clock, not the server\'s', () => {
    // 10pm in New York on 9 Dec is already 10 Dec in UTC. A date-only task is still due today for you.
    const lateEvening = Date.parse('2026-12-10T03:00:00Z');
    expect(meter([task(TODAY)], {}, lateEvening, NY).factors[0]).toMatchObject({ label: 'due today' });
    expect(meter([task(TODAY)], {}, lateEvening, 'UTC').factors[0]).toMatchObject({ label: 'overdue' });
    // Half past midnight in New York: it has gone by.
    expect(meter([task(TODAY)], {}, Date.parse('2026-12-10T05:30:00Z'), NY).factors[0]).toMatchObject({ label: 'overdue' });
  });

  it('counts "tomorrow" correctly across the spring-forward night', () => {
    // 11:30pm on Sat 13 Mar 2027 in New York; the clocks jump at 2am.
    const before = Date.parse('2027-03-14T04:30:00Z');
    expect(meter([task('2027-03-14')], {}, before, NY).factors[0]).toMatchObject({ label: 'due tomorrow' });
    // The 25-hour day when clocks go back: still one day from today.
    const fallBack = Date.parse('2027-11-07T03:30:00Z'); // 11:30pm Sat 6 Nov
    expect(meter([task('2027-11-07')], {}, fallBack, NY).factors[0]).toMatchObject({ label: 'due tomorrow' });
  });

  it('honours an exact time with an offset', () => {
    // Due 9:30 this morning New York time, and it is 10:00 now.
    expect(meter([task('2026-12-09T09:30:00-05:00')]).factors[0]).toMatchObject({ label: 'overdue' });
    expect(meter([task('2026-12-09T10:30:00-05:00')]).factors[0]).toMatchObject({ label: 'due today' });
  });
});

describe('Uncook Me', () => {
  it('starts with the heaviest thing and stops as soon as you drop a level', () => {
    const tasks = [task(TODAY, { title: 'Read ch 4' }), task(OVERDUE, { title: 'Lab report' }), task(OVERDUE), task(OVERDUE)];
    const m = meter(tasks);
    expect(m.level).toBe(4); // 6+6+6+4 = 22
    expect(m.plan[0]).toMatchObject({ title: 'Lab report', levelAfter: 3, nameAfter: 'Cooked' });
    expect(m.plan).toHaveLength(1);
    expect(m.plan[0]!.why).toMatch(/past due/i);
  });

  it('never promises something that would not happen', () => {
    const piles: MeterTask[][] = [
      [task(OVERDUE)],
      [task(TODAY), task(TODAY), task(TOMORROW)],
      [task(OVERDUE), task(OVERDUE), task(TODAY), task(TOMORROW), task(THIS_WEEK)],
      Array.from({ length: 9 }, () => task(OVERDUE)),
    ];
    for (const tasks of piles) {
      for (const sensitivity of ['chill', 'normal', 'strict'] as const) {
        const settings = { sensitivity, lookahead: 'week' as const };
        const m = meter(tasks, settings);
        // Finish the planned tasks for real, then ask again.
        for (const [i, step] of m.plan.entries()) {
          const finished = new Set(m.plan.slice(0, i + 1).map((s) => s.taskId));
          const after = meter(tasks.map((t) => (finished.has(t.id) ? { ...t, done: true } : t)), settings);
          expect(after.level).toBe(step.levelAfter);
        }
        expect(m.plan.length).toBeLessThanOrEqual(5);
      }
    }
  });

  it('has no plan when there is nothing to uncook', () => {
    expect(meter([]).plan).toEqual([]);
    expect(meter([task(TOMORROW, { done: true })]).plan).toEqual([]);
  });
});

describe('tone', () => {
  it('is about the pile, never about the person', () => {
    const shaming = /\b(lazy|fail\w*|pathetic|behind|bad|worst|should have|your fault|procrastinat\w*|disappoint\w*)\b/i;
    for (const tone of ['playful', 'plain'] as const) {
      for (const text of [...LEVEL_NAMES[tone], ...LEVEL_QUIPS[tone]]) expect(text).not.toMatch(shaming);
    }
    // And it offers a way forward at the top end.
    expect(LEVEL_QUIPS.playful[4]).toMatch(/un-cook/i);
  });
});

describe('the meter settings in the app', () => {
  let dataDir: string;
  let built: Awaited<ReturnType<typeof buildApp>>;
  let cookie: string;

  beforeEach(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'uncooked-cooked-'));
    built = await buildApp({ ...loadConfig({}), dataDir, webDir: path.join(dataDir, 'no-web') });
    const { code } = built.store.createPairCode(60_000);
    const paired = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'phone' } });
    cookie = `${paired.cookies[0]!.name}=${paired.cookies[0]!.value}`;
  });
  afterEach(async () => {
    await built.app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const call = (method: 'GET' | 'PUT', url: string, payload?: unknown) =>
    built.app.inject({ method, url, payload: payload as object, headers: { cookie } });

  it('starts on the defaults, saves changes, and keeps them for every device', async () => {
    expect((await call('GET', '/api/state')).json().cooked).toEqual(DEFAULT_COOKED);
    const next = { enabled: false, tone: 'plain', sensitivity: 'chill', lookahead: 'week' };
    expect((await call('PUT', '/api/cooked', next)).json()).toEqual(next);
    expect((await call('GET', '/api/state')).json().cooked).toEqual(next);
  });

  it('refuses values it does not know', async () => {
    const bad = await call('PUT', '/api/cooked', { enabled: true, tone: 'savage', sensitivity: 'normal', lookahead: 'tomorrow' });
    expect(bad.statusCode).toBe(400);
    expect((await call('GET', '/api/state')).json().cooked).toEqual(DEFAULT_COOKED);
  });
});
