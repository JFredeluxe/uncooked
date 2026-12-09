// Runs automations on time, exactly once, and only when it is okay to speak up.
// No model is called here and nothing is sent anywhere but the owner's own devices.
import {
  GRACE_MS, type AutoAction, type Automation, type Condition, type Quiet, DEFAULT_QUIET,
} from './automations.ts';
import { cookedMeter, DEFAULT_COOKED, type CookedSettings } from './cooked.ts';
import type { Hub } from './hub.ts';
import type { Push } from './push.ts';
import { visibleIn } from './spaces.ts';
import type { Store } from './store.ts';
import { dateOf, daysBetween, deadline, instantOf, spokenTime, wallIn, type Wall } from './time.ts';
import type { Task } from './types.ts';

const CHECK_MS = 5000;
const SHOWN = 5;

const minutes = (hhmm: string): number => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Whether a clock in `timeZone` is inside the quiet window at `at`. A window can cross midnight. */
export function inQuietHours(quiet: Quiet, at: number, timeZone: string): boolean {
  if (!quiet.on) return false;
  const w = wallIn(at, timeZone);
  const now = w.hour * 60 + w.minute;
  const from = minutes(quiet.from);
  const to = minutes(quiet.to);
  if (from === to) return false;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

/** Whether any action makes noise. Quiet hours hold those back. */
export const speaks = (automation: Pick<Automation, 'actions'>): boolean => automation.actions.some((a) => a.type !== 'add_task');

const weekdayOf = (wall: Pick<Wall, 'year' | 'month' | 'day'>): number => new Date(Date.UTC(wall.year, wall.month - 1, wall.day)).getUTCDay();

/** Keeps a title from being read as formatting in the chat. */
const plain = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>]/g, '\\$&');

/** "A", "A and B", "A, B and 2 more". */
const nameThem = (titles: string[]): string => {
  if (titles.length <= 2) return titles.join(' and ');
  return `${titles.slice(0, 2).join(', ')} and ${titles.length - 2} more`;
};

const fill = (text: string, titles: string[]): string => text.replaceAll('{task}', nameThem(titles));

export interface Moment {
  /** Stops the same moment running twice: one key per local day, or per task and due date. */
  key: string;
  at: number;
  /** For "a task goes overdue": which tasks. */
  tasks?: Task[];
}

export interface EngineParts {
  store: Store;
  hub: Hub;
  push: Pick<Push, 'nudge'>;
  /** Wakes the phone app, which is waiting on the list of calls and reminders. */
  changed: () => void;
}

export class AutomationEngine {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly parts: EngineParts;

  constructor(parts: EngineParts) {
    this.parts = parts;
  }

  start(): void {
    // Anything cut off by the last shutdown is written off, never repeated.
    this.parts.store.automations.recoverInterrupted();
    this.tick();
    this.timer = setInterval(() => this.tick(), CHECK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private get store(): Store {
    return this.parts.store;
  }

  quiet(): Quiet {
    return this.store.getSetting<Quiet>('automationQuiet', DEFAULT_QUIET);
  }

  /** Everything in view across all spaces. Archived spaces stay out, like everywhere else. */
  private openTasks(): Task[] {
    const spaces = this.store.spaces.list({ includeArchived: true });
    return this.store.listTasks().filter((t) => !t.done && visibleIn(null, spaces, t.spaceId));
  }

  /** The moments an automation should have run by now and has not been written down yet. */
  private moments(automation: Automation, now: number, zone: string, tasks: Task[]): Moment[] {
    const { trigger, enabledAt } = automation;
    if (enabledAt === null) return [];
    const store = this.store.automations;
    if (trigger.type === 'daily') {
      const today = wallIn(now, zone);
      const found: Moment[] = [];
      for (const back of [1, 0]) {
        const day = new Date(Date.UTC(today.year, today.month - 1, today.day - back));
        const date = { year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate() };
        if (!trigger.days.includes(weekdayOf(date))) continue;
        const [hour = 8, minute = 0] = trigger.time.split(':').map(Number);
        const at = instantOf({ ...date, hour, minute }, zone);
        // Only things that happen after it was switched on, and only once per local date.
        if (at < enabledAt || at > now) continue;
        const key = `d:${dateOf({ ...date, hour: 0, minute: 0 })}`;
        if (!store.hasRun(automation.id, key)) found.push({ key, at });
      }
      return found;
    }
    if (trigger.type === 'task_overdue') {
      const late: Moment[] = [];
      for (const task of tasks) {
        if (!task.due) continue;
        const at = deadline(task.due, zone);
        // Already late when it was switched on is old news: only tasks that go late from now on.
        if (at < enabledAt || at > now) continue;
        const key = `o:${task.id}:${task.due}`;
        if (!store.hasRun(automation.id, key)) late.push({ key, at, tasks: [task] });
      }
      return late;
    }
    // "cooked": the first time each local day the meter reaches the level.
    const w = wallIn(now, zone);
    const key = `c:${dateOf(w)}`;
    if (store.hasRun(automation.id, key)) return [];
    const meter = this.meter(tasks, now, zone);
    return meter.level >= trigger.level ? [{ key, at: now }] : [];
  }

  private meter(tasks: Task[], now: number, zone: string) {
    const settings = this.store.getSetting<CookedSettings>('cooked', DEFAULT_COOKED);
    return cookedMeter(tasks, { now, timeZone: zone, settings });
  }

  /** Why a condition says no, or null when it is fine. */
  private blocked(condition: Condition, now: number, zone: string, tasks: Task[]): string | null {
    if (condition.type === 'weekdays') {
      return condition.days.includes(weekdayOf(wallIn(now, zone))) ? null : 'It was not one of the chosen days.';
    }
    if (condition.type === 'open_tasks_at_least') {
      return tasks.length >= condition.count ? null : `Only ${tasks.length} open, and it needs ${condition.count}.`;
    }
    const meter = this.meter(tasks, now, zone);
    if (!meter.enabled) return 'The Cooked Meter is off.';
    return meter.level >= condition.level ? null : `The meter was at ${meter.name}, below the level it needs.`;
  }

  tick(now = Date.now()): void {
    if (this.running) return;
    this.running = true;
    try {
      this.run(now);
    } finally {
      this.running = false;
    }
  }

  private run(now: number): void {
    const enabled = this.store.automations.list().filter((a) => a.enabled);
    if (enabled.length === 0) return;
    const zone = this.store.timeZone();
    const tasks = this.openTasks();
    const quiet = inQuietHours(this.quiet(), now, zone);
    let changed = false;
    for (const automation of enabled) {
      const due = this.moments(automation, now, zone, tasks).sort((a, b) => a.at - b.at);
      if (due.length === 0) continue;
      const noisy = speaks(automation);
      const fresh = due.filter((m) => now - m.at <= GRACE_MS);
      for (const moment of due) {
        if (!fresh.includes(moment)) {
          const reason = quiet && noisy ? 'Quiet hours were on, so it stayed quiet.' : 'Missed: the server was not running at the time.';
          this.store.automations.claim(automation.id, moment.key, 'skipped', reason, now);
          changed = true;
        }
      }
      // Held back until quiet hours end, as long as it is still worth saying.
      if (fresh.length === 0 || (quiet && noisy)) continue;
      if (this.fire(automation, fresh, now, zone, tasks)) changed = true;
    }
    if (changed) this.parts.hub.broadcast({ type: 'automations' });
  }

  /** Runs one automation for the moments that are ready. Several overdue tasks at once make one message. */
  private fire(automation: Automation, moments: Moment[], now: number, zone: string, tasks: Task[]): boolean {
    const log = this.store.automations;
    const [first, ...rest] = moments as [Moment, ...Moment[]];
    // Written down before anything happens, so a crash in the middle can never make it happen twice.
    const runId = log.claim(automation.id, first.key, 'running', '', now);
    if (runId === null) return false;
    const titles = moments.flatMap((m) => m.tasks?.map((t) => t.title) ?? []);
    for (const other of rest) {
      log.claim(automation.id, other.key, 'skipped', `Sent together with "${titles[0] ?? 'another'}".`, now);
    }
    const stopped = automation.conditions.map((c) => this.blocked(c, now, zone, tasks)).find((reason) => reason !== null);
    if (stopped) {
      log.finish(runId, 'skipped', stopped, automation.id, now);
      return true;
    }
    const results = automation.actions.map((action) => this.act(automation, action, titles, now, zone, tasks));
    const failed = results.find((r) => r.error);
    log.finish(runId, failed ? 'failed' : 'done', results.map((r) => r.detail).filter(Boolean).join(' '), automation.id, now);
    this.parts.changed();
    return true;
  }

  /** Runs once, right now, whatever the clock says. For the Test now button: conditions are ignored, history says so. */
  test(automation: Automation, now = Date.now()): { status: 'done' | 'failed'; detail: string } {
    const zone = this.store.timeZone();
    const tasks = this.openTasks();
    const titles = automation.trigger.type === 'task_overdue' ? ['Example task'] : [];
    const results = automation.actions.map((action) => this.act(automation, action, titles, now, zone, tasks, true));
    const failed = results.find((r) => r.error);
    const detail = `Test run. ${results.map((r) => r.detail).filter(Boolean).join(' ')}`.trim();
    const status = failed ? 'failed' : 'done';
    this.store.automations.claim(automation.id, `t:${now}:${Math.random().toString(36).slice(2, 8)}`, status, detail, now);
    this.parts.hub.broadcast({ type: 'automations' });
    this.parts.changed();
    return { status, detail };
  }

  private act(
    automation: Automation, action: AutoAction, titles: string[], now: number, zone: string, tasks: Task[], testing = false,
  ): { detail: string; error?: true } {
    const { store, hub, push } = this.parts;
    try {
      if (action.type === 'message' || action.type === 'summary') {
        const text = action.type === 'message' ? fill(action.text, titles.map(plain)) : this.summary(tasks, now, zone);
        // A test is labeled, so nobody mistakes it for a real one.
        const body = testing ? `(test) ${text}` : text;
        hub.broadcast({ type: 'message', message: store.addMessage({ role: 'assistant', text: body }) });
        return { detail: action.type === 'summary' ? 'Texted a summary.' : 'Sent a text.' };
      }
      if (action.type === 'notify') {
        const nudge = store.addNudge(
          fill(action.title, titles).slice(0, 80), `${testing ? '(test) ' : ''}${fill(action.body, titles)}`.slice(0, 200), now,
        );
        void push.nudge(nudge);
        return { detail: 'Sent a notification.' };
      }
      // add_task
      const title = fill(action.title, titles).slice(0, 200);
      let due: string | null = null;
      if (action.dueInDays !== undefined) {
        const w = wallIn(now, zone);
        const day = new Date(Date.UTC(w.year, w.month - 1, w.day + action.dueInDays));
        due = dateOf({ year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: 0, minute: 0 });
      }
      const { fresh } = store.addTaskOnce({ title, due, source: 'automation', sourceRef: automation.id }, { avoidTwin: true });
      if (fresh) hub.broadcast({ type: 'tasks', tasks: store.listTasks() });
      return { detail: fresh ? `Added "${title}".` : `"${title}" was already on the list.` };
    } catch (error) {
      return { detail: `${action.type} failed: ${error instanceof Error ? error.message : 'unknown error'}.`, error: true };
    }
  }

  /** A plain list of what is due, from the tasks themselves. No model involved. */
  summary(tasks: Task[], now: number, zone: string): string {
    const groups = { overdue: [] as string[], today: [] as string[], tomorrow: [] as string[] };
    for (const task of [...tasks].sort((a, b) => deadline(a.due ?? '9999-12-31', zone) - deadline(b.due ?? '9999-12-31', zone))) {
      if (!task.due) continue;
      const at = deadline(task.due, zone);
      const label = `**${plain(task.title)}**`;
      if (at < now) groups.overdue.push(label);
      else if (daysBetween(now, at, zone) === 0) groups.today.push(task.due.length > 10 ? `${label} (${spokenTime(at, zone)})` : label);
      else if (daysBetween(now, at, zone) === 1) groups.tomorrow.push(label);
    }
    const line = (name: string, items: string[]) =>
      items.length === 0 ? [] : [`- **${name}:** ${items.slice(0, SHOWN).join(', ')}${items.length > SHOWN ? `, and ${items.length - SHOWN} more` : ''}`];
    const lines = [...line('Overdue', groups.overdue), ...line('Today', groups.today), ...line('Tomorrow', groups.tomorrow)];
    const meter = this.meter(tasks, now, zone);
    const mood = meter.enabled && meter.level > 0 ? `\n\nRight now you're at **${meter.name}**. ${meter.quip}` : '';
    if (lines.length === 0) return 'nothing is due today or tomorrow. enjoy it.';
    return `quick look at what's due:\n\n${lines.join('\n')}${mood}`;
  }
}
