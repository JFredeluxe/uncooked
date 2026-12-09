// A calendar feed (.ics) read into events. Pure: no network, no database.
//
// Reads what school and work calendars actually contain: timed and all-day events, time zones,
// cancelled events, single changed occurrences, and the common repeating rules (daily, weekly on
// chosen days, monthly, yearly, with an interval, a count or an end). Anything fancier than that
// is shown once, at its first date, and counted as `partial` so the app can say so.
import { dateOf, instantOf, wallIn, type Wall } from './time.ts';

export interface CalEvent {
  uid: string;
  title: string;
  /** When it starts, in ms since 1970. For an all-day event: the start of that day on the user's clock. */
  start: number;
  end: number | null;
  allDay: boolean;
  location: string;
  notes: string;
}

export interface IcsResult {
  events: CalEvent[];
  /** Events that could not be read at all (no start time, or one that makes no sense). */
  skipped: number;
  /** Repeating events whose rule is more complicated than this reads, shown at their first date only. */
  partial: number;
  /** The name the feed gives itself, if any. */
  name: string;
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

const DAY = 86_400_000;
const MAX_EVENTS = 2000;
const MAX_STEPS = 4000;

/** Lines that continue the one above start with a space or a tab. */
function unfold(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.replace(/^﻿/, '').split(/\r\n|\n|\r/)) {
    if ((raw.startsWith(' ') || raw.startsWith('\t')) && lines.length > 0) lines[lines.length - 1] += raw.slice(1);
    else lines.push(raw);
  }
  return lines;
}

function parseLine(line: string): Prop | null {
  let quoted = false;
  let split = -1;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ':' && !quoted) {
      split = i;
      break;
    }
  }
  if (split <= 0) return null;
  const [name = '', ...rest] = line.slice(0, split).split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
  const params: Record<string, string> = {};
  for (const part of rest) {
    const eq = part.indexOf('=');
    if (eq > 0) params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: name.toUpperCase(), params, value: line.slice(split + 1) };
}

const unescape = (text: string): string =>
  text.replace(/\\([nN,;\\])/g, (_all, c: string) => (c === 'n' || c === 'N' ? '\n' : c)).trim();

const goodZone = (zone: string | undefined): string | null => {
  if (!zone) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
};

interface When {
  at: number;
  allDay: boolean;
  /** The clock the event keeps, so a repeat stays at the same hour across a clock change. */
  zone: string;
  wall: Wall;
}

const DATE_TIME = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/;

function readWhen(prop: Prop, userZone: string): When | null {
  const m = DATE_TIME.exec(prop.value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, , z] = m;
  const wall: Wall = { year: Number(y), month: Number(mo), day: Number(d), hour: Number(h ?? 0), minute: Number(mi ?? 0) };
  if (wall.month < 1 || wall.month > 12 || wall.day < 1 || wall.day > 31 || wall.hour > 23 || wall.minute > 59) return null;
  const allDay = prop.params.VALUE === 'DATE' || h === undefined;
  if (allDay) return { at: instantOf({ ...wall, hour: 0, minute: 0 }, userZone), allDay: true, zone: userZone, wall: { ...wall, hour: 0, minute: 0 } };
  if (z) return { at: Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute), allDay: false, zone: 'UTC', wall };
  // A time zone name this system does not know falls back to the user's clock.
  const zone = goodZone(prop.params.TZID) ?? userZone;
  return { at: instantOf(wall, zone), allDay: false, zone, wall };
}

/** "PT1H30M", "P1D", "P1W" in milliseconds. */
function readDuration(value: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!m || m[0] === 'P') return null;
  const [, sign, w = '0', d = '0', h = '0', mi = '0', s = '0'] = m;
  const ms = ((Number(w) * 7 + Number(d)) * 86_400 + Number(h) * 3600 + Number(mi) * 60 + Number(s)) * 1000;
  return sign === '-' ? -ms : ms;
}

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number | null;
  until: number | null;
  days: number[];
}

/** Null when the rule needs more than this understands. */
function readRule(value: string, userZone: string): Rule | 'unsupported' {
  const parts = Object.fromEntries(
    value.split(';').map((p) => {
      const eq = p.indexOf('=');
      return [p.slice(0, eq).toUpperCase(), p.slice(eq + 1)];
    }),
  ) as Record<string, string>;
  const freq = parts.FREQ;
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return 'unsupported';
  for (const hard of ['BYSETPOS', 'BYMONTHDAY', 'BYYEARDAY', 'BYWEEKNO', 'BYMONTH', 'BYHOUR', 'BYMINUTE', 'BYSECOND']) {
    if (parts[hard]) return 'unsupported';
  }
  let days: number[] = [];
  if (parts.BYDAY) {
    // "1MO" (the first Monday) is more than a weekday.
    if (freq !== 'WEEKLY' || /\d/.test(parts.BYDAY)) return 'unsupported';
    days = parts.BYDAY.split(',').map((d) => WEEKDAYS.indexOf(d.toUpperCase())).filter((d) => d >= 0);
    if (days.length === 0) return 'unsupported';
  }
  let until: number | null = null;
  if (parts.UNTIL) {
    const u = readWhen({ name: 'UNTIL', params: {}, value: parts.UNTIL }, userZone);
    if (!u) return 'unsupported';
    // A date with no time lasts the whole day.
    until = u.allDay ? u.at + DAY - 1 : u.at;
  }
  const count = parts.COUNT ? Number(parts.COUNT) : null;
  if (count !== null && (!Number.isInteger(count) || count < 1)) return 'unsupported';
  const interval = parts.INTERVAL ? Number(parts.INTERVAL) : 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 100) return 'unsupported';
  return { freq, interval, count, until, days };
}

const weekday = (y: number, m: number, d: number): number => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
const daysIn = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The walls a rule produces from its first one, in order. Stops by itself; the caller stops it sooner. */
function* walls(first: Wall, rule: Rule): Generator<Wall> {
  const at = (y: number, m: number, d: number): Wall => ({ ...first, year: y, month: m, day: d });
  if (rule.freq === 'DAILY') {
    for (let i = 0; i < MAX_STEPS; i++) {
      const date = new Date(Date.UTC(first.year, first.month - 1, first.day + i * rule.interval));
      yield at(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
    }
  } else if (rule.freq === 'WEEKLY') {
    const days = rule.days.length ? [...rule.days] : [weekday(first.year, first.month, first.day)];
    // Weeks start on Monday, so Sunday is the last day of its week.
    days.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    const monday = Date.UTC(first.year, first.month - 1, first.day - ((weekday(first.year, first.month, first.day) + 6) % 7));
    for (let week = 0; week < MAX_STEPS; week++) {
      for (const day of days) {
        const date = new Date(monday + (week * rule.interval * 7 + ((day + 6) % 7)) * DAY);
        const wall = at(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
        if (Date.UTC(wall.year, wall.month - 1, wall.day) >= Date.UTC(first.year, first.month - 1, first.day)) yield wall;
      }
    }
  } else if (rule.freq === 'MONTHLY') {
    for (let i = 0; i < MAX_STEPS; i++) {
      const index = first.month - 1 + i * rule.interval;
      const y = first.year + Math.floor(index / 12);
      const m = (index % 12) + 1;
      // The 31st does not happen in a 30-day month; those months are skipped.
      if (first.day <= daysIn(y, m)) yield at(y, m, first.day);
    }
  } else {
    for (let i = 0; i < MAX_STEPS; i++) {
      const y = first.year + i * rule.interval;
      if (first.day <= daysIn(y, first.month)) yield at(y, first.month, first.day);
    }
  }
}

interface Raw {
  props: Prop[];
}

const one = (raw: Raw, name: string): Prop | undefined => raw.props.find((p) => p.name === name);
const all = (raw: Raw, name: string): Prop[] => raw.props.filter((p) => p.name === name);

function split(text: string): { events: Raw[]; name: string } {
  const events: Raw[] = [];
  let name = '';
  let current: Raw | null = null;
  let depth = 0;
  for (const line of unfold(text)) {
    const prop = parseLine(line);
    if (!prop) continue;
    if (prop.name === 'BEGIN') {
      if (prop.value.toUpperCase() === 'VEVENT' && !current) current = { props: [] };
      else if (current) depth++;
    } else if (prop.name === 'END') {
      if (current && depth > 0) depth--;
      else if (current && prop.value.toUpperCase() === 'VEVENT') {
        events.push(current);
        current = null;
      }
    } else if (current) {
      // Alarms and other parts inside an event are not the event.
      if (depth === 0) current.props.push(prop);
    } else if (prop.name === 'X-WR-CALNAME' && !name) {
      name = unescape(prop.value).slice(0, 120);
    }
  }
  return { events, name };
}

/** Everything that happens between `from` and `to`, from one feed. */
export function parseIcs(text: string, options: { timeZone: string; from: number; to: number }): IcsResult {
  const { timeZone, from, to } = options;
  const { events: raws, name } = split(text);
  const events: CalEvent[] = [];
  let skipped = 0;
  let partial = 0;

  // A changed occurrence replaces the one the repeat would have made on that day.
  const replaced = new Set<string>();
  for (const raw of raws) {
    const id = one(raw, 'RECURRENCE-ID');
    const uid = one(raw, 'UID')?.value;
    const when = id ? readWhen(id, timeZone) : null;
    if (when && uid) replaced.add(`${uid}|${when.allDay ? dateOf(when.wall) : when.at}`);
  }

  for (const raw of raws) {
    if (events.length >= MAX_EVENTS) break;
    if (one(raw, 'STATUS')?.value.toUpperCase() === 'CANCELLED') continue;
    const startProp = one(raw, 'DTSTART');
    const start = startProp ? readWhen(startProp, timeZone) : null;
    if (!start) {
      skipped++;
      continue;
    }
    const endProp = one(raw, 'DTEND');
    const durationProp = one(raw, 'DURATION');
    let length: number | null = null;
    if (endProp) {
      const end = readWhen(endProp, timeZone);
      if (end && end.at >= start.at) length = end.at - start.at;
      else if (end) {
        skipped++;
        continue;
      }
    } else if (durationProp) {
      const d = readDuration(durationProp.value);
      if (d !== null && d >= 0) length = d;
    }
    if (length === null && start.allDay) length = DAY;

    const uid = one(raw, 'UID')?.value ?? '';
    const base = {
      uid,
      title: unescape(one(raw, 'SUMMARY')?.value ?? '').slice(0, 200) || '(no title)',
      allDay: start.allDay,
      location: unescape(one(raw, 'LOCATION')?.value ?? '').slice(0, 200),
      notes: unescape(one(raw, 'DESCRIPTION')?.value ?? '').slice(0, 600),
    };
    const make = (at: number): CalEvent => ({ ...base, start: at, end: length === null ? null : at + length });
    const inWindow = (e: CalEvent) => (e.end ?? e.start) >= from && e.start <= to;

    const ruleProp = one(raw, 'RRULE');
    if (!ruleProp || one(raw, 'RECURRENCE-ID')) {
      const event = make(start.at);
      if (inWindow(event)) events.push(event);
      continue;
    }

    const rule = readRule(ruleProp.value, timeZone);
    if (rule === 'unsupported') {
      partial++;
      const event = make(start.at);
      if (inWindow(event)) events.push(event);
      continue;
    }
    const skip = new Set<string>();
    for (const ex of all(raw, 'EXDATE')) {
      for (const piece of ex.value.split(',')) {
        const when = readWhen({ ...ex, value: piece }, timeZone);
        if (when) skip.add(when.allDay ? dateOf(when.wall) : String(when.at));
      }
    }
    let made = 0;
    for (const wall of walls(start.wall, rule)) {
      const at = start.zone === 'UTC' ? Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) : instantOf(wall, start.zone);
      if (rule.until !== null && at > rule.until) break;
      made++;
      if (rule.count !== null && made > rule.count) break;
      if (at > to) break;
      const key = start.allDay ? dateOf(wall) : String(at);
      if (skip.has(key) || replaced.has(`${uid}|${key}`)) continue;
      const event = make(at);
      if (inWindow(event)) events.push(event);
      if (events.length >= MAX_EVENTS) break;
    }
  }

  events.sort((a, b) => a.start - b.start || a.title.localeCompare(b.title));
  return { events, skipped, partial, name };
}

/** The day an event falls on, on the user's clock. */
export const dayOf = (event: Pick<CalEvent, 'start'>, timeZone: string): string => dateOf(wallIn(event.start, timeZone));
