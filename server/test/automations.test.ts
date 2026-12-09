// Automations: do what was asked, at the right moment, exactly once, and stay quiet when told to.
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { AutomationEngine, inQuietHours } from '../src/automation-engine.ts';
import {
  AUTOMATION_TEMPLATES, AutomationError, AutomationInput, DEFAULT_QUIET, GRACE_MS, KEEP_RUNS, MAX_AUTOMATIONS,
  type Automation, type Quiet,
} from '../src/automations.ts';
import { loadConfig } from '../src/config.ts';
import { Vault } from '../src/crypto.ts';
import type { Hub } from '../src/hub.ts';
import { MIGRATIONS, migrate } from '../src/migrations.ts';
import { Store } from '../src/store.ts';
import { dateOf, instantOf, wallIn } from '../src/time.ts';

const NY = 'America/New_York';
const HOUR = 3_600_000;
const DAY = 86_400_000;
const at = (year: number, month: number, day: number, hour = 0, minute = 0, second = 0) =>
  instantOf({ year, month, day, hour, minute }, NY) + second * 1000;

let dir: string;
let store: Store;
let events: { type: string; [key: string]: unknown }[];
let nudged: { title: string; body: string }[];
let touched: number;
let engine: AutomationEngine;

const makeEngine = () => {
  const hub = { broadcast: (event: { type: string }) => events.push(event) } as unknown as Hub;
  const push = { nudge: vi.fn(async (n: { title: string; body: string }) => void nudged.push({ title: n.title, body: n.body })) };
  return new AutomationEngine({ store, hub, push, changed: () => void touched++ });
};

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'uncooked-auto-'));
  store = new Store(dir, new Vault(dir, 'a-secret'));
  store.setSetting('timeZone', NY);
  events = [];
  nudged = [];
  touched = 0;
  engine = makeEngine();
});
afterEach(() => {
  engine.stop();
  store.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const texts = () => store.recentMessages(500).filter((m) => m.role === 'assistant').map((m) => m.text);
const runs = (automation?: Automation) => store.automations.runs({ automationId: automation?.id, limit: 500 });

/** Makes one and switches it on at `enabledAt`. */
const make = (input: Partial<AutomationInput> & Pick<AutomationInput, 'trigger' | 'actions'>, enabledAt: number): Automation => {
  const made = store.automations.create({ name: 'Test', conditions: [], ...input }, enabledAt - 1000);
  return store.automations.update(made.id, { enabled: true }, enabledAt)!;
};

const morning: Pick<AutomationInput, 'trigger' | 'actions'> = {
  trigger: { type: 'daily', time: '08:00', days: [0, 1, 2, 3, 4, 5, 6] },
  actions: [{ type: 'message', text: 'rise and shine' }],
};

describe('what an automation is', () => {
  it('starts switched off, and nothing runs until it is on', () => {
    const made = store.automations.create({ name: 'Morning', conditions: [], ...morning });
    expect(made.enabled).toBe(false);
    expect(made.enabledAt).toBeNull();
    engine.tick(at(2026, 6, 10, 8, 30));
    expect(texts()).toEqual([]);
    expect(runs()).toEqual([]);
  });

  it('every ready-made one is valid and starts off', () => {
    for (const template of AUTOMATION_TEMPLATES) {
      expect(() => AutomationInput.parse(template.input)).not.toThrow();
      expect(store.automations.create(template.input).enabled).toBe(false);
    }
  });

  it('refuses a {task} placeholder that nothing can fill in', () => {
    const input = { name: 'Bad', conditions: [], trigger: morning.trigger, actions: [{ type: 'message' as const, text: '{task} is late' }] };
    expect(() => store.automations.create(input)).toThrow(AutomationError);
    const fine = store.automations.create({ ...input, name: 'Fine', trigger: { type: 'task_overdue' } });
    expect(() => store.automations.update(fine.id, { trigger: morning.trigger })).toThrow(/only works/);
  });

  it('has a limit', () => {
    for (let i = 0; i < MAX_AUTOMATIONS; i++) store.automations.create({ name: `A${i}`, conditions: [], ...morning });
    expect(() => store.automations.create({ name: 'One more', conditions: [], ...morning })).toThrow(AutomationError);
  });

  it('checks times and levels', () => {
    const bad = (trigger: unknown) => AutomationInput.safeParse({ name: 'x', trigger, actions: [{ type: 'summary' }] }).success;
    expect(bad({ type: 'daily', time: '8:00' })).toBe(false);
    expect(bad({ type: 'daily', time: '24:00' })).toBe(false);
    expect(bad({ type: 'daily', time: '08:00', days: [7] })).toBe(false);
    expect(bad({ type: 'cooked', level: 5 })).toBe(false);
    expect(bad({ type: 'cooked', level: 3 })).toBe(true);
    expect(bad({ type: 'daily', time: '08:00' })).toBe(true);
    expect(AutomationInput.safeParse({ name: 'x', trigger: { type: 'task_overdue' }, actions: [] }).success).toBe(false);
  });
});

describe('daily automations', () => {
  it('only react to what happens after they were switched on', () => {
    const a = make(morning, at(2026, 6, 10, 9, 0));
    engine.tick(at(2026, 6, 10, 9, 5));
    expect(texts()).toEqual([]);
    engine.tick(at(2026, 6, 11, 8, 0, 30));
    expect(texts()).toEqual(['rise and shine']);
    expect(runs(a)[0]).toMatchObject({ status: 'done', key: 'd:2026-06-11' });
  });

  it('run once, however often the clock ticks', () => {
    make(morning, at(2026, 6, 9, 12));
    for (let s = 0; s < 40; s++) engine.tick(at(2026, 6, 10, 8, 0, 1) + s * 5000);
    expect(texts()).toEqual(['rise and shine']);
  });

  it('do not repeat after the server restarts', () => {
    make(morning, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 8, 0, 5));
    expect(texts()).toHaveLength(1);
    // A brand new engine on the same data, like after a deploy.
    const restarted = makeEngine();
    restarted.tick(at(2026, 6, 10, 8, 0, 10));
    restarted.tick(at(2026, 6, 10, 8, 30));
    expect(texts()).toHaveLength(1);
  });

  it('write the run down before doing it, so a crash cannot make it happen twice', () => {
    const a = make(morning, at(2026, 6, 9, 12));
    // A run that was cut off halfway: its key is taken, but nothing says it finished.
    store.automations.claim(a.id, 'd:2026-06-10', 'running', '', at(2026, 6, 10, 8, 0, 1));
    engine.tick(at(2026, 6, 10, 8, 0, 30));
    expect(texts()).toEqual([]);
    expect(store.automations.recoverInterrupted()).toBe(1);
    expect(runs(a)[0]).toMatchObject({ status: 'failed' });
    expect(runs(a)[0]!.detail).toMatch(/not repeated/);
    engine.tick(at(2026, 6, 10, 8, 1));
    expect(texts()).toEqual([]);
  });

  it('clear a half-finished run when the server starts', () => {
    const a = make(morning, at(2026, 6, 9, 12));
    store.automations.claim(a.id, 'd:2026-06-09', 'running', '', at(2026, 6, 9, 13));
    engine.start();
    engine.stop();
    expect(runs(a).find((r) => r.key === 'd:2026-06-09')!.status).toBe('failed');
  });

  it('respect the chosen days', () => {
    // 2026-06-10 is a Wednesday (3).
    make({ ...morning, trigger: { type: 'daily', time: '08:00', days: [1, 5] } }, at(2026, 6, 7, 12));
    for (let d = 8; d <= 14; d++) engine.tick(at(2026, 6, d, 8, 1));
    // Mon 8th and Fri 12th only.
    expect(runs().map((r) => r.key).sort()).toEqual(['d:2026-06-08', 'd:2026-06-12']);
  });

  it('can be switched off and on again without replaying what was missed', () => {
    const a = make(morning, at(2026, 6, 9, 12));
    store.automations.update(a.id, { enabled: false }, at(2026, 6, 10, 6));
    engine.tick(at(2026, 6, 10, 8, 1));
    expect(texts()).toEqual([]);
    store.automations.update(a.id, { enabled: true }, at(2026, 6, 10, 9));
    engine.tick(at(2026, 6, 10, 9, 5));
    expect(texts()).toEqual([]);
    engine.tick(at(2026, 6, 11, 8, 1));
    expect(texts()).toHaveLength(1);
  });

  it('skip a moment that was missed by more than the grace window, and say so', () => {
    const a = make(morning, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 8, 0) + GRACE_MS + 60_000);
    expect(texts()).toEqual([]);
    expect(runs(a)[0]).toMatchObject({ status: 'skipped' });
    expect(runs(a)[0]!.detail).toMatch(/Missed/);
  });

  it('still run a little late, within the grace window', () => {
    make(morning, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 9, 30));
    expect(texts()).toEqual(['rise and shine']);
  });

  it('keep going after the server was off for days, without a flood', () => {
    make(morning, at(2026, 6, 1, 12));
    engine.tick(at(2026, 6, 10, 12));
    expect(texts()).toEqual([]);
    expect(runs().length).toBeLessThanOrEqual(2);
  });

  it('run once a day through the daylight saving changes', () => {
    for (const [start, end, time] of [
      [[2026, 3, 5], [2026, 3, 12], '02:30'], // the clock jumps over 2:30 on the 8th
      [[2026, 10, 29], [2026, 11, 4], '01:30'], // 1:30 happens twice on Nov 1
      [[2026, 3, 5], [2026, 3, 12], '03:00'],
    ] as const) {
      const dstDir = mkdtempSync(path.join(tmpdir(), 'uncooked-dst-'));
      const fresh = new Store(dstDir, new Vault(dstDir, 'a-secret'));
      fresh.setSetting('timeZone', NY);
      const local = (made: Store) => {
        const hub = { broadcast: () => undefined } as unknown as Hub;
        return new AutomationEngine({ store: made, hub, push: { nudge: async () => undefined }, changed: () => undefined });
      };
      const e = local(fresh);
      const made = fresh.automations.create({ name: 'DST', conditions: [], trigger: { type: 'daily', time, days: [0, 1, 2, 3, 4, 5, 6] }, actions: [{ type: 'message', text: 'hi' }] });
      fresh.automations.update(made.id, { enabled: true }, at(start[0], start[1], start[2] - 1, 12));
      const perDay = new Map<string, number>();
      for (let now = at(start[0], start[1], start[2]); now <= at(end[0], end[1], end[2], 12); now += 10 * 60_000) {
        const before = fresh.recentMessages(500).length;
        e.tick(now);
        const sent = fresh.recentMessages(500).length - before;
        if (sent > 0) perDay.set(dateOf(wallIn(now, NY)), (perDay.get(dateOf(wallIn(now, NY))) ?? 0) + sent);
      }
      // One a day, every day, never two and never none.
      expect([...perDay.values()].every((n) => n === 1)).toBe(true);
      expect(perDay.size).toBe(Math.round((at(end[0], end[1], end[2]) - at(start[0], start[1], start[2])) / DAY) + 1);
      fresh.db.close();
      rmSync(dstDir, { recursive: true, force: true });
    }
  });
});

describe('conditions', () => {
  const summary: Pick<AutomationInput, 'trigger' | 'actions'> = { trigger: morning.trigger, actions: [{ type: 'summary' }] };

  it('stop a run and write down why', () => {
    const a = make({ ...summary, conditions: [{ type: 'cooked_at_least', level: 2 }] }, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 8, 1));
    expect(texts()).toEqual([]);
    expect(runs(a)[0]).toMatchObject({ status: 'skipped' });
    expect(runs(a)[0]!.detail).toMatch(/below the level/);
    // It does not keep retrying that day.
    engine.tick(at(2026, 6, 10, 8, 30));
    expect(runs(a)).toHaveLength(1);
  });

  it('let a run through when they hold', () => {
    store.addTask({ title: 'Overdue thing', due: '2026-06-09' });
    make({ ...summary, conditions: [{ type: 'cooked_at_least', level: 2 }, { type: 'open_tasks_at_least', count: 1 }] }, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 8, 1));
    expect(texts()).toHaveLength(1);
  });

  it('can ask for a number of open tasks', () => {
    const a = make({ ...summary, conditions: [{ type: 'open_tasks_at_least', count: 3 }] }, at(2026, 6, 9, 12));
    store.addTask({ title: 'One' });
    store.addTask({ title: 'Two' });
    engine.tick(at(2026, 6, 10, 8, 1));
    expect(runs(a)[0]!.detail).toBe('Only 2 open, and it needs 3.');
  });

  it('can limit to days of the week', () => {
    const a = make({ ...summary, trigger: { type: 'daily', time: '08:00', days: [0, 1, 2, 3, 4, 5, 6] }, conditions: [{ type: 'weekdays', days: [6] }] }, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 8, 1)); // a Wednesday
    expect(runs(a)[0]).toMatchObject({ status: 'skipped' });
    expect(texts()).toEqual([]);
  });

  it('say so when the meter is off, instead of guessing', () => {
    store.setSetting('cooked', { enabled: false, tone: 'playful', sensitivity: 'normal', lookahead: 'tomorrow' });
    store.addTask({ title: 'Late', due: '2026-06-09' });
    const a = make({ ...summary, conditions: [{ type: 'cooked_at_least', level: 1 }] }, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 8, 1));
    expect(runs(a)[0]!.detail).toBe('The Cooked Meter is off.');
  });
});

describe('quiet hours', () => {
  const quiet: Quiet = { on: true, from: '22:00', to: '07:00' };

  it('work across midnight, and mean nothing when off or empty', () => {
    expect(inQuietHours(quiet, at(2026, 6, 10, 23), NY)).toBe(true);
    expect(inQuietHours(quiet, at(2026, 6, 10, 3), NY)).toBe(true);
    expect(inQuietHours(quiet, at(2026, 6, 10, 7), NY)).toBe(false);
    expect(inQuietHours(quiet, at(2026, 6, 10, 21, 59), NY)).toBe(false);
    expect(inQuietHours({ ...quiet, on: false }, at(2026, 6, 10, 23), NY)).toBe(false);
    expect(inQuietHours({ on: true, from: '09:00', to: '09:00' }, at(2026, 6, 10, 9), NY)).toBe(false);
    expect(inQuietHours({ on: true, from: '12:00', to: '14:00' }, at(2026, 6, 10, 13), NY)).toBe(true);
    expect(inQuietHours(DEFAULT_QUIET, at(2026, 6, 10, 23), NY)).toBe(false);
  });

  it('hold a text back until quiet hours end', () => {
    store.setSetting('automationQuiet', quiet);
    make({ ...morning, trigger: { type: 'daily', time: '06:00', days: [0, 1, 2, 3, 4, 5, 6] } }, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 6, 5));
    expect(texts()).toEqual([]);
    expect(runs()).toEqual([]);
    engine.tick(at(2026, 6, 10, 7, 0, 5));
    expect(texts()).toEqual(['rise and shine']);
  });

  it('let go of one that waited too long, and say why', () => {
    store.setSetting('automationQuiet', quiet);
    const a = make({ ...morning, trigger: { type: 'daily', time: '23:00', days: [0, 1, 2, 3, 4, 5, 6] } }, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 9, 23, 30));
    expect(texts()).toEqual([]);
    engine.tick(at(2026, 6, 10, 1, 30));
    engine.tick(at(2026, 6, 10, 7, 30));
    expect(texts()).toEqual([]);
    expect(runs(a)[0]).toMatchObject({ status: 'skipped', detail: 'Quiet hours were on, so it stayed quiet.' });
  });

  it('do not hold back quiet work, like adding a task', () => {
    store.setSetting('automationQuiet', quiet);
    make({ trigger: { type: 'daily', time: '23:00', days: [0, 1, 2, 3, 4, 5, 6] }, actions: [{ type: 'add_task', title: 'Plan tomorrow' }] }, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 9, 23, 1));
    expect(store.listTasks().map((t) => t.title)).toEqual(['Plan tomorrow']);
    expect(nudged).toEqual([]);
  });

  it('hold the whole run when it both adds a task and speaks', () => {
    store.setSetting('automationQuiet', quiet);
    make({ trigger: { type: 'daily', time: '06:00', days: [0, 1, 2, 3, 4, 5, 6] }, actions: [{ type: 'add_task', title: 'X' }, { type: 'message', text: 'hi' }] }, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 6, 10));
    expect(store.listTasks()).toEqual([]);
    expect(texts()).toEqual([]);
  });
});

describe('when a task goes overdue', () => {
  const overdue: Pick<AutomationInput, 'trigger' | 'actions'> = {
    trigger: { type: 'task_overdue' },
    actions: [{ type: 'notify', title: 'Past due', body: '{task} is overdue' }],
  };
  const due = (hour: number) => `2026-06-10T${String(hour).padStart(2, '0')}:00:00-04:00`;

  it('notifies once, right after the deadline passes', () => {
    store.addTask({ title: 'Send form', due: due(15) });
    const a = make(overdue, at(2026, 6, 10, 12));
    engine.tick(at(2026, 6, 10, 14, 59));
    expect(nudged).toEqual([]);
    engine.tick(at(2026, 6, 10, 15, 0, 30));
    engine.tick(at(2026, 6, 10, 15, 1));
    expect(nudged).toEqual([{ title: 'Past due', body: 'Send form is overdue' }]);
    expect(runs(a)[0]).toMatchObject({ status: 'done' });
    expect(events.some((e) => e.type === 'automations')).toBe(true);
  });

  it('groups several that go overdue together into one', () => {
    store.addTask({ title: 'A', due: due(15) });
    store.addTask({ title: 'B', due: due(15) });
    store.addTask({ title: 'C', due: due(15) });
    const a = make(overdue, at(2026, 6, 10, 12));
    engine.tick(at(2026, 6, 10, 15, 1));
    expect(nudged).toHaveLength(1);
    expect(nudged[0]!.body).toMatch(/^A, B and 1 more is overdue$/);
    // Every one of them is handled, so none comes back on the next tick.
    engine.tick(at(2026, 6, 10, 15, 2));
    expect(nudged).toHaveLength(1);
    expect(runs(a)).toHaveLength(3);
  });

  it('ignores what was already late when it was switched on', () => {
    store.addTask({ title: 'Old', due: due(9) });
    make(overdue, at(2026, 6, 10, 12));
    engine.tick(at(2026, 6, 10, 12, 5));
    expect(nudged).toEqual([]);
  });

  it('ignores done tasks', () => {
    const t = store.addTask({ title: 'Done already', due: due(15) });
    store.updateTask(t.id, { done: true });
    make(overdue, at(2026, 6, 10, 12));
    engine.tick(at(2026, 6, 10, 15, 5));
    expect(nudged).toEqual([]);
  });

  it('speaks up again when a task is moved and then goes late again', () => {
    const t = store.addTask({ title: 'Report', due: due(15) });
    make(overdue, at(2026, 6, 10, 12));
    engine.tick(at(2026, 6, 10, 15, 1));
    store.updateTask(t.id, { due: due(17) });
    engine.tick(at(2026, 6, 10, 17, 1));
    expect(nudged).toHaveLength(2);
  });

  it('does not tell you about something that went late hours ago while the server was off', () => {
    store.addTask({ title: 'Report', due: due(15) });
    const a = make(overdue, at(2026, 6, 10, 12));
    engine.tick(at(2026, 6, 10, 15, 0) + GRACE_MS + 120_000);
    expect(nudged).toEqual([]);
    expect(runs(a)[0]!.detail).toMatch(/Missed/);
  });

  it('keeps task names from turning into formatting in the chat', () => {
    store.addTask({ title: '**bold** [link](x) _it_', due: due(15) });
    make({ trigger: { type: 'task_overdue' }, actions: [{ type: 'message', text: 'late: {task}' }] }, at(2026, 6, 10, 12));
    engine.tick(at(2026, 6, 10, 15, 1));
    expect(texts()[0]).toBe('late: \\*\\*bold\\*\\* \\[link\\](x) \\_it\\_');
  });

  it('can add a follow-up task, once', () => {
    store.addTask({ title: 'Report', due: due(15) });
    make({ trigger: { type: 'task_overdue' }, actions: [{ type: 'add_task', title: 'Follow up on {task}' }] }, at(2026, 6, 10, 12));
    engine.tick(at(2026, 6, 10, 15, 1));
    engine.tick(at(2026, 6, 10, 15, 2));
    const made = store.listTasks().filter((t) => t.title === 'Follow up on Report');
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ source: 'automation' });
  });
});

describe('when the meter climbs', () => {
  const cooked: Pick<AutomationInput, 'trigger' | 'actions'> = {
    trigger: { type: 'cooked', level: 2 },
    actions: [{ type: 'message', text: 'you are getting cooked' }],
  };

  it('speaks up the first time each day it reaches the level, and not before', () => {
    make(cooked, at(2026, 6, 10, 6));
    engine.tick(at(2026, 6, 10, 9));
    expect(texts()).toEqual([]);
    store.addTask({ title: 'Late', due: '2026-06-09' });
    engine.tick(at(2026, 6, 10, 9, 1));
    engine.tick(at(2026, 6, 10, 9, 2));
    engine.tick(at(2026, 6, 10, 18));
    expect(texts()).toEqual(['you are getting cooked']);
    engine.tick(at(2026, 6, 11, 9));
    expect(texts()).toHaveLength(2);
  });

  it('waits out quiet hours instead of using up the day', () => {
    store.setSetting('automationQuiet', { on: true, from: '22:00', to: '07:00' });
    store.addTask({ title: 'Late', due: '2026-06-09' });
    make(cooked, at(2026, 6, 10, 6));
    engine.tick(at(2026, 6, 10, 23));
    expect(texts()).toEqual([]);
    engine.tick(at(2026, 6, 11, 7, 1));
    expect(texts()).toEqual(['you are getting cooked']);
  });
});

describe('what they do', () => {
  it('texts a plain summary made from the tasks, with no model', () => {
    store.addTask({ title: 'Late one', due: '2026-06-09' });
    store.addTask({ title: 'Today one', due: '2026-06-10T15:00:00-04:00' });
    store.addTask({ title: 'Tomorrow one', due: '2026-06-11' });
    store.addTask({ title: 'Far away', due: '2026-07-30' });
    store.addTask({ title: 'No date' });
    make({ trigger: morning.trigger, actions: [{ type: 'summary' }] }, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 8, 1));
    const text = texts()[0]!;
    expect(text).toMatch(/- \*\*Overdue:\*\* \*\*Late one\*\*/);
    expect(text).toMatch(/- \*\*Today:\*\* \*\*Today one\*\* \(3 PM\)/);
    expect(text).toMatch(/- \*\*Tomorrow:\*\* \*\*Tomorrow one\*\*/);
    expect(text).not.toMatch(/Far away|No date/);
    expect(text).toMatch(/Right now you're at \*\*/);
  });

  it('says so when nothing is due', () => {
    make({ trigger: morning.trigger, actions: [{ type: 'summary' }] }, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 8, 1));
    expect(texts()).toEqual(['nothing is due today or tomorrow. enjoy it.']);
  });

  it('adds a task only once, and never doubles one that is already there', () => {
    store.addTask({ title: 'Weekly review', due: '2026-06-10' });
    const a = make({ trigger: morning.trigger, actions: [{ type: 'add_task', title: 'Weekly review', dueInDays: 0 }] }, at(2026, 6, 9, 12));
    engine.tick(at(2026, 6, 10, 8, 1));
    expect(store.listTasks().filter((t) => t.title === 'Weekly review')).toHaveLength(1);
    expect(runs(a)[0]!.detail).toMatch(/already on the list/);
    // And the next day it adds its own, dated that day.
    engine.tick(at(2026, 6, 11, 8, 1));
    expect(store.listTasks().map((t) => t.due).sort()).toEqual(['2026-06-10', '2026-06-11']);
    expect(touched).toBeGreaterThan(0);
  });

  it('keeps going when one step fails, and says which', () => {
    const a = make({ trigger: morning.trigger, actions: [{ type: 'notify', title: 'x', body: 'y' }, { type: 'message', text: 'still sent' }] }, at(2026, 6, 9, 12));
    vi.spyOn(store, 'addNudge').mockImplementation(() => {
      throw new Error('disk full');
    });
    engine.tick(at(2026, 6, 10, 8, 1));
    expect(texts()).toEqual(['still sent']);
    expect(runs(a)[0]).toMatchObject({ status: 'failed' });
    expect(runs(a)[0]!.detail).toMatch(/notify failed: disk full/);
  });

  it('labels a test run, and a test does not use up the real one', () => {
    const a = make(morning, at(2026, 6, 9, 12));
    const result = engine.test(a, at(2026, 6, 10, 7));
    expect(result.status).toBe('done');
    expect(texts()).toEqual(['(test) rise and shine']);
    expect(runs(a)[0]!.detail).toMatch(/^Test run\./);
    engine.tick(at(2026, 6, 10, 8, 1));
    expect(texts()).toEqual(['(test) rise and shine', 'rise and shine']);
  });
});

describe('history', () => {
  it('keeps only the newest runs for each automation', () => {
    const a = make(morning, at(2026, 6, 9, 12));
    const b = make({ ...morning }, at(2026, 6, 9, 12));
    const now = at(2026, 6, 10, 8);
    for (let i = 0; i < KEEP_RUNS + 25; i++) store.automations.claim(a.id, `k${i}`, 'done', '', now + i);
    store.automations.claim(b.id, 'only', 'done', '', now);
    store.automations.tidy(now + 1000);
    expect(runs(a)).toHaveLength(KEEP_RUNS);
    expect(runs(a)[0]!.key).toBe(`k${KEEP_RUNS + 24}`);
    expect(runs(b)).toHaveLength(1);
  });

  it('forgets old runs, and deleting an automation takes its history with it', () => {
    const a = make(morning, at(2026, 6, 9, 12));
    store.automations.claim(a.id, 'old', 'done', '', 1000);
    store.automations.claim(a.id, 'new', 'done', '', Date.now());
    store.automations.tidy();
    expect(runs(a).map((r) => r.key)).toEqual(['new']);
    expect(store.automations.remove(a.id)).toBe(true);
    expect(runs()).toEqual([]);
    expect(store.automations.remove(a.id)).toBe(false);
  });

  it('is a real, versioned part of the database', () => {
    expect(MIGRATIONS.map((m) => m.version)).toContain(7);
    expect(() => store.db.prepare('SELECT 1 FROM automations').get()).not.toThrow();
  });

  it('upgrades an older database without touching what is in it', () => {
    const db = new DatabaseSync(':memory:');
    migrate(db, { migrations: MIGRATIONS.filter((m) => m.version <= 6) });
    db.prepare('INSERT INTO tasks (id, title, created_at) VALUES (?, ?, ?)').run('t1', 'Old task', 1);
    const result = migrate(db, { migrations: MIGRATIONS.filter((m) => m.version <= 7) });
    expect(result.applied).toEqual([expect.stringMatching(/^automations/)]);
    expect(db.prepare('SELECT title FROM tasks').get()).toMatchObject({ title: 'Old task' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM automations').get()).toEqual({ n: 0 });
    db.close();
  });
});

describe('through the app', () => {
  let dataDir: string;
  let built: Awaited<ReturnType<typeof buildApp>>;
  let cookie: string;

  beforeEach(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'uncooked-auto-app-'));
    built = await buildApp({ ...loadConfig({}), dataDir, webDir: path.join(dataDir, 'no-web') });
    const { code } = built.store.createPairCode(60_000);
    const paired = await built.app.inject({ method: 'POST', url: '/api/pair', payload: { code, name: 'phone' } });
    cookie = `${paired.cookies[0]!.name}=${paired.cookies[0]!.value}`;
  });
  afterEach(async () => {
    await built.app.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    built.app.inject({ method, url, payload: payload as object, headers: { cookie } });

  it('needs a paired device', async () => {
    expect((await built.app.inject({ method: 'GET', url: '/api/automations' })).statusCode).toBe(401);
  });

  it('lists, creates (off), switches on, changes, tests and deletes', async () => {
    const listed = (await call('GET', '/api/automations')).json();
    expect(listed).toMatchObject({ automations: [], quiet: DEFAULT_QUIET, runs: [] });
    expect(listed.templates.map((t: { id: string }) => t.id)).toEqual(AUTOMATION_TEMPLATES.map((t) => t.id));

    const created = await call('POST', '/api/automations', AUTOMATION_TEMPLATES[0]!.input);
    expect(created.statusCode).toBe(201);
    const { id } = created.json().automation;
    expect(created.json().automation).toMatchObject({ enabled: false, name: 'Morning heads-up' });

    const on = (await call('PATCH', `/api/automations/${id}`, { enabled: true })).json().automation;
    expect(on.enabled).toBe(true);
    expect(on.enabledAt).toBeGreaterThan(0);
    const renamed = (await call('PATCH', `/api/automations/${id}`, { name: 'Wake up' })).json().automation;
    expect(renamed).toMatchObject({ name: 'Wake up', enabled: true, enabledAt: on.enabledAt });
    expect(renamed.actions).toEqual([{ type: 'summary' }]);

    const test = (await call('POST', `/api/automations/${id}/test`)).json();
    expect(test.status).toBe('done');
    expect(built.store.recentMessages(10).at(-1)!.text).toMatch(/^\(test\) /);
    expect((await call('GET', '/api/automations')).json().runs[0].detail).toMatch(/^Test run\./);

    expect((await call('DELETE', `/api/automations/${id}`)).statusCode).toBe(200);
    expect((await call('DELETE', `/api/automations/${id}`)).statusCode).toBe(404);
    expect((await call('PATCH', `/api/automations/${id}`, { enabled: true })).statusCode).toBe(404);
  });

  it('says why when something is not allowed', async () => {
    expect((await call('POST', '/api/automations', { name: 'x' })).statusCode).toBe(400);
    const bad = await call('POST', '/api/automations', { name: 'x', trigger: { type: 'daily', time: '08:00' }, actions: [{ type: 'message', text: '{task}' }] });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/only works/);
    expect((await call('PUT', '/api/automations/quiet', { on: true, from: '25:00', to: '07:00' })).statusCode).toBe(400);
  });

  it('saves quiet hours', async () => {
    const quiet = { on: true, from: '23:00', to: '06:30' };
    expect((await call('PUT', '/api/automations/quiet', quiet)).json().quiet).toEqual(quiet);
    expect((await call('GET', '/api/automations')).json().quiet).toEqual(quiet);
  });
});
