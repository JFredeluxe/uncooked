// Lyra speaking up before something is due: a text in the chat and a buzz.
import type { Hub } from './hub.ts';
import type { Push } from './push.ts';
import type { Store } from './store.ts';
import { deadline, daysBetween, instantOf, isDateOnly, spokenDay, spokenTime } from './time.ts';
import type { Task } from './types.ts';

const CHECK_MS = 5000;
/** Anything that should have gone off longer ago than this is old news. */
const STALE_MS = 6 * 3_600_000;
const MORNING_HOUR = 9;

/** When a task's reminder should go off, or null if it should not have one. */
export function remindAt(task: Task, lead: number, timeZone: string): number | null {
  if (!task.due || task.done) return null;
  const due = deadline(task.due, timeZone);
  if (isDateOnly(task.due)) {
    // No time given, so the morning of the day (or the day before).
    const [year, month, day] = task.due.split('-').map(Number) as [number, number, number];
    const at = instantOf({ year, month, day: day - (lead >= 1440 ? 1 : 0), hour: MORNING_HOUR, minute: 0 }, timeZone);
    // Added later than that: they are looking at it right now.
    return task.createdAt >= at ? null : at;
  }
  if (task.createdAt >= due - 60_000) return null;
  const early = due - lead * 60_000;
  // Added too close to the time for early notice, so speak up at the time itself.
  return task.createdAt >= early ? due : early;
}

function describe(task: Task, timeZone: string, now: number): string {
  const due = deadline(task.due!, timeZone);
  const day = spokenDay(due, timeZone, now);
  if (isDateOnly(task.due!)) return `Due ${day}`;
  const minutes = Math.round((due - now) / 60_000);
  const time = spokenTime(due, timeZone);
  if (minutes <= 1) return `Due now (${time})`;
  if (minutes < 90) return `Due at ${time}, in ${minutes} min`;
  return daysBetween(now, due, timeZone) === 0 ? `Due today at ${time}` : `Due ${day} at ${time}`;
}

const plain = (text: string) => text.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>]/g, '\\$&');

export class Reminders {
  private timer: NodeJS.Timeout | null = null;
  private readonly store: Store;
  private readonly hub: Hub;
  private readonly push: Push;
  /** Wakes the phone app, which is waiting on the list of calls and reminders. */
  private readonly changed: () => void;

  constructor(store: Store, hub: Hub, push: Push, changed: () => void) {
    this.store = store;
    this.hub = hub;
    this.push = push;
    this.changed = changed;
  }

  start(): void {
    this.tick();
    this.timer = setInterval(() => this.tick(), CHECK_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** The next few moments a reminder is due, so the phone can wake up for them. */
  upcoming(now = Date.now()): number[] {
    const { reminders } = this.store.routines();
    if (!reminders.on) return [];
    const zone = this.store.timeZone();
    return this.store
      .awaitingReminder()
      .flatMap((task) => remindAt(task, reminders.lead, zone) ?? [])
      .filter((at) => at > now)
      .sort((a, b) => a - b)
      .slice(0, 10);
  }

  tick(now = Date.now()): void {
    const { reminders } = this.store.routines();
    if (!reminders.on) return;
    const zone = this.store.timeZone();
    const ready: Task[] = [];
    for (const task of this.store.awaitingReminder()) {
      const at = remindAt(task, reminders.lead, zone);
      if (at === null || at > now) continue;
      this.store.markReminded(task);
      if (now - at < STALE_MS) ready.push(task);
    }
    if (ready.length === 0) return;

    const lines = ready.map((task) => ({ task, when: describe(task, zone, now) }));
    for (const { task, when } of lines) {
      const nudge = this.store.addNudge(task.title, when, now);
      void this.push.nudge(nudge);
    }
    const sentence = ({ task, when }: (typeof lines)[number]) => `**${plain(task.title)}**: ${when[0]!.toLowerCase()}${when.slice(1)}`;
    const text = lines.length === 1
      ? `heads up, ${sentence(lines[0]!)}`
      : `heads up, a few things:\n\n${lines.map((line) => `- ${sentence(line)}`).join('\n')}`;
    this.hub.broadcast({ type: 'message', message: this.store.addMessage({ role: 'assistant', text }) });
    this.changed();
  }
}
