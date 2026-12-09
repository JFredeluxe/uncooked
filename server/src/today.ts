// What the Today screen shows: progress, the week ahead, and what is next.
// Pure on purpose (no clock of its own), so the app and the tests work it out the same way.
// The web app imports this file as-is.
import { dateOf, daysBetween, deadline, wallIn } from './time.ts';

export interface TodayTask {
  id: string;
  title: string;
  due: string | null;
  done: boolean;
  doneAt: number | null;
}

export type Section = 'overdue' | 'today' | 'tomorrow' | 'later' | 'undated';

export const SECTION_NAMES: Record<Section, string> = {
  overdue: 'Overdue', today: 'Today', tomorrow: 'Tomorrow', later: 'Later', undated: 'Whenever',
};

export interface WeekDay {
  /** YYYY-MM-DD on the user's calendar. */
  date: string;
  /** "Mon". */
  weekday: string;
  /** Open tasks that fall due on this day. Late ones are not counted again here. */
  count: number;
  today: boolean;
}

export interface TodayPlan<T extends TodayTask> {
  /** Finished since midnight, out of that plus everything still due today or late. */
  progress: { done: number; total: number };
  sections: Record<Section, T[]>;
  week: WeekDay[];
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export function todayPlan<T extends TodayTask>(tasks: T[], options: { now: number; timeZone: string }): TodayPlan<T> {
  const { now, timeZone } = options;
  const open = tasks.filter((t) => !t.done);
  const dated = open
    .filter((t) => t.due)
    .map((task) => ({ task, at: deadline(task.due!, timeZone) }))
    .sort((a, b) => a.at - b.at || a.task.title.localeCompare(b.task.title));
  const sections: Record<Section, T[]> = { overdue: [], today: [], tomorrow: [], later: [], undated: [] };
  const base = wallIn(now, timeZone);
  const counts = new Map<string, number>();
  for (const { task, at } of dated) {
    if (at < now) {
      sections.overdue.push(task);
      continue;
    }
    const days = daysBetween(now, at, timeZone);
    sections[days === 0 ? 'today' : days === 1 ? 'tomorrow' : 'later'].push(task);
    const key = dateOf(wallIn(at, timeZone));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  sections.undated = open.filter((t) => !t.due).sort((a, b) => a.title.localeCompare(b.title));

  const done = tasks.filter((t) => t.done && t.doneAt !== null && daysBetween(now, t.doneAt, timeZone) === 0).length;
  const week: WeekDay[] = [];
  for (let ahead = 0; ahead < 7; ahead++) {
    const day = new Date(Date.UTC(base.year, base.month - 1, base.day + ahead));
    const date = dateOf({ year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(), hour: 0, minute: 0 });
    week.push({ date, weekday: WEEKDAYS[day.getUTCDay()]!, count: counts.get(date) ?? 0, today: ahead === 0 });
  }
  return {
    progress: { done, total: done + sections.overdue.length + sections.today.length },
    sections,
    week,
  };
}

const ORDER: readonly Section[] = ['overdue', 'today', 'tomorrow', 'later', 'undated'];

/** The first few tasks in order of urgency, grouped under headings, and how many did not fit. */
export function upNext<T extends TodayTask>(plan: TodayPlan<T>, limit: number): { groups: { section: Section; tasks: T[] }[]; more: number } {
  let room = limit;
  const groups: { section: Section; tasks: T[] }[] = [];
  let total = 0;
  for (const section of ORDER) {
    const all = plan.sections[section];
    total += all.length;
    if (room <= 0 || all.length === 0) continue;
    const tasks = all.slice(0, room);
    room -= tasks.length;
    groups.push({ section, tasks });
  }
  return { groups, more: total - (limit - room) };
}
