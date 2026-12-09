// Dates in the user's own time zone, which is rarely the server's.
import type { Repeat } from './types.ts';

const DAY_MS = 86_400_000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const HAS_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;

export interface Wall {
  year: number;
  /** 1 to 12. */
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(timeZone, found);
  }
  return found;
}

/** What a clock on the wall in `timeZone` shows at the instant `at`. */
export function wallIn(at: number, timeZone: string): Wall & { second: number } {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(at).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second),
  };
}

const offsetAt = (at: number, timeZone: string): number => {
  const w = wallIn(at, timeZone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(at / 1000) * 1000;
};

/** The instant a wall clock in `timeZone` shows this. Out-of-range days roll over. */
export function instantOf(wall: Wall, timeZone: string): number {
  const naive = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  // The second pass settles times next to a daylight saving change.
  return naive - offsetAt(naive - offsetAt(naive, timeZone), timeZone);
}

export const isDateOnly = (due: string): boolean => DATE_ONLY.test(due);

/** The instant a task becomes late. A bare date lasts until that day ends. */
export function deadline(due: string, timeZone: string): number {
  const date = DATE_ONLY.exec(due);
  if (date) {
    return instantOf({ year: Number(date[1]), month: Number(date[2]), day: Number(date[3]), hour: 23, minute: 59 }, timeZone);
  }
  if (HAS_OFFSET.test(due)) return Date.parse(due);
  // No offset means "on my clock".
  const [, y, mo, d, h = '23', mi = '59'] = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(due) ?? [];
  return instantOf({ year: Number(y), month: Number(mo), day: Number(d), hour: Number(h), minute: Number(mi) }, timeZone);
}

const pad = (n: number) => String(n).padStart(2, '0');

export const dateOf = (wall: Wall): string => `${wall.year}-${pad(wall.month)}-${pad(wall.day)}`;

/** "2026-12-10T18:00:00-05:00" */
export function isoIn(at: number, timeZone: string): string {
  const w = wallIn(at, timeZone);
  const minutes = Math.round(offsetAt(at, timeZone) / 60_000);
  const sign = minutes < 0 ? '-' : '+';
  const size = Math.abs(minutes);
  return `${dateOf(w)}T${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}${sign}${pad(Math.floor(size / 60))}:${pad(size % 60)}`;
}

/** The next time a clock in `timeZone` reads "HH:MM", strictly after `after`. */
export function nextTimeOfDay(time: string, timeZone: string, after: number): number {
  const [hour = 8, minute = 0] = time.split(':').map(Number);
  const today = wallIn(after, timeZone);
  for (let ahead = 0; ; ahead++) {
    const at = instantOf({ ...today, day: today.day + ahead, hour, minute }, timeZone);
    if (at > after || ahead > 2) return at;
  }
}

/** Calendar days from the day of `now` to the day of `at`: 0 today, 1 tomorrow. */
export function daysBetween(now: number, at: number, timeZone: string): number {
  const day = (value: number) => {
    const w = wallIn(value, timeZone);
    return Date.UTC(w.year, w.month - 1, w.day);
  };
  return Math.round((day(at) - day(now)) / DAY_MS);
}

/** "3 PM" or "3:30 PM". */
export function spokenTime(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })
    .format(at)
    .replace(':00', '')
    .replace(/\s/g, ' ');
}

export function spokenDay(at: number, timeZone: string, now: number): string {
  const days = daysBetween(now, at, timeZone);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  const options: Intl.DateTimeFormatOptions = days > 1 && days < 7 ? { weekday: 'long' } : { month: 'long', day: 'numeric' };
  return new Intl.DateTimeFormat('en-US', { timeZone, ...options }).format(at);
}

/** The next occurrence of a repeating task, always in the future. */
export function nextDue(due: string, repeat: Repeat, timeZone: string, anchorDay: number, now = Date.now()): string {
  const dateOnly = isDateOnly(due);
  const base = wallIn(deadline(due, timeZone), timeZone);
  const period = repeat === 'weekly' ? 7 : repeat === 'monthly' ? 28 : 1;
  // Skip most of the way when a task has been ignored for a long time.
  let step = Math.max(0, Math.floor((now - deadline(due, timeZone)) / (period * DAY_MS * 1.2)));
  for (;;) {
    step++;
    let wall: Wall;
    if (repeat === 'monthly') {
      const first = new Date(Date.UTC(base.year, base.month - 1 + step, 1));
      const year = first.getUTCFullYear();
      const month = first.getUTCMonth() + 1;
      const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
      wall = { ...base, year, month, day: Math.min(anchorDay, length) };
    } else {
      wall = { ...base, day: base.day + step * (repeat === 'weekly' ? 7 : 1) };
    }
    const at = instantOf(wall, timeZone);
    if (at <= now) continue;
    const settled = wallIn(at, timeZone);
    if (repeat === 'weekdays') {
      const weekday = new Date(Date.UTC(settled.year, settled.month - 1, settled.day)).getUTCDay();
      if (weekday === 0 || weekday === 6) continue;
    }
    return dateOnly ? dateOf(settled) : isoIn(at, timeZone);
  }
}
