// What Lyra says when she calls about your day, built from the list alone so it
// costs nothing and works even if a model is down.
import { deadline, daysBetween, isDateOnly, spokenDay, spokenTime, wallIn } from './time.ts';
import type { Task } from './types.ts';

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const count = (n: number) => NUMBERS[n] ?? String(n);
const name = (task: Task) => task.title.replace(/\s+/g, ' ').slice(0, 80);

const list = (items: string[]) =>
  items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`;

export function rundown(tasks: Task[], timeZone: string, now = Date.now()): string {
  const dated = tasks
    .filter((t) => !t.done && t.due)
    .map((task) => ({ task, at: deadline(task.due!, timeZone) }))
    .sort((a, b) => a.at - b.at);
  const overdue = dated.filter((d) => d.at < now);
  const today = dated.filter((d) => d.at >= now && daysBetween(now, d.at, timeZone) === 0);
  const later = dated.filter((d) => daysBetween(now, d.at, timeZone) > 0);

  const { hour } = wallIn(now, timeZone);
  const greeting = hour < 12 ? 'Morning' : hour < 17 ? 'Hey' : 'Evening';
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long' }).format(now);
  const lines = [`${greeting}! It's ${weekday}.`];

  if (today.length) {
    const shown = today.slice(0, 4).map(({ task, at }) => (isDateOnly(task.due!) ? name(task) : `${name(task)} at ${spokenTime(at, timeZone)}`));
    if (today.length > 4) shown.push(`${count(today.length - 4)} more`);
    lines.push(`You've got ${count(today.length)} ${today.length === 1 ? 'thing' : 'things'} today: ${list(shown)}.`);
  } else {
    lines.push('Nothing is due today.');
  }
  if (overdue.length) {
    lines.push(
      overdue.length === 1
        ? `${name(overdue[0]!.task)} is overdue.`
        : `${count(overdue.length)[0]!.toUpperCase()}${count(overdue.length).slice(1)} things are overdue, starting with ${name(overdue[0]!.task)}.`,
    );
  }
  const next = later[0];
  if (next) lines.push(`Coming up: ${name(next.task)}, ${spokenDay(next.at, timeZone, now)}.`);
  lines.push(today.length || overdue.length ? 'What are you tackling first?' : 'Anything you want to add?');
  return lines.join(' ').slice(0, 1100);
}
