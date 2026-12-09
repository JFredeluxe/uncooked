// Spaced repetition and study planning, kept gentle on purpose: no streaks, no "you
// are behind" counters. A card you forgot simply comes back sooner.
// Pure (the web app imports this file), so dates are plain "YYYY-MM-DD" strings.

export type Grade = 'again' | 'hard' | 'good' | 'easy';
export const GRADES: readonly Grade[] = ['again', 'hard', 'good', 'easy'];

export interface Schedule {
  /** How easy it feels to you: the factor the gap grows by. */
  ease: number;
  /** Days until it comes back after the last review. */
  interval: number;
  reps: number;
  lapses: number;
  /** The day it is next due. */
  due: string;
}

export const START_EASE = 2.5;
export const MIN_EASE = 1.3;
export const MAX_INTERVAL = 365;
/** A card whose gap is this long counts as well known. */
export const MATURE_DAYS = 21;

const DAY = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseDate(date: string): number {
  const m = DATE.exec(date);
  if (!m) throw new Error(`Not a date: ${date}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export const formatDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const addDays = (date: string, days: number): string => formatDate(parseDate(date) + days * DAY);
export const daysBetween = (from: string, to: string): number => Math.round((parseDate(to) - parseDate(from)) / DAY);

export const newSchedule = (today: string): Schedule => ({ ease: START_EASE, interval: 0, reps: 0, lapses: 0, due: today });

/**
 * What happens to a card after you answer it. Close to the classic SM-2 rules: forgotten
 * cards reset and get a little harder, remembered ones come back after a longer gap.
 */
export function review(card: Schedule, grade: Grade, today: string): Schedule {
  let { ease, interval, reps, lapses } = card;
  switch (grade) {
    case 'again':
      lapses += 1; reps = 0; interval = 0; ease = Math.max(MIN_EASE, ease - 0.2);
      break;
    case 'hard':
      reps += 1; ease = Math.max(MIN_EASE, ease - 0.15); interval = Math.max(1, Math.round(interval * 1.2));
      break;
    case 'good':
      reps += 1; interval = reps === 1 ? 1 : reps === 2 ? 3 : Math.round(interval * ease);
      break;
    case 'easy':
      reps += 1; ease += 0.15; interval = reps === 1 ? 3 : Math.round(Math.max(interval, 1) * ease * 1.3);
      break;
  }
  interval = Math.min(MAX_INTERVAL, interval);
  return { ease: Math.round(ease * 100) / 100, interval, reps, lapses, due: addDays(today, interval) };
}

/** Roughly when each answer would bring the card back, for the buttons. */
export const previews = (card: Schedule, today: string): Record<Grade, number> => ({
  again: review(card, 'again', today).interval,
  hard: review(card, 'hard', today).interval,
  good: review(card, 'good', today).interval,
  easy: review(card, 'easy', today).interval,
});

export const isDue = (card: Pick<Schedule, 'due'>, today: string): boolean => card.due <= today;

export interface Progress {
  total: number;
  /** Not answered yet. */
  fresh: number;
  /** Seen, but not yet well known. */
  learning: number;
  mature: number;
  due: number;
}

export function progressOf(cards: Schedule[], today: string): Progress {
  const out: Progress = { total: cards.length, fresh: 0, learning: 0, mature: 0, due: 0 };
  for (const c of cards) {
    if (c.reps === 0 && c.lapses === 0 && c.interval === 0) out.fresh++;
    else if (c.interval >= MATURE_DAYS) out.mature++;
    else out.learning++;
    if (isDue(c, today)) out.due++;
  }
  return out;
}

/** How much a card needs another look: higher means sooner. Overdue, often forgotten and low ease all count. */
export function weakness(card: Schedule, today: string): number {
  const overdue = Math.max(0, daysBetween(card.due, today));
  const fresh = card.reps === 0 && card.lapses === 0 && card.interval === 0;
  return Math.min(overdue, 30) * 0.5 + card.lapses * 2 + (START_EASE - card.ease) * 3 + (fresh ? 1 : 0);
}

/**
 * A short quiz that leans toward what you find hard: due cards first, the shakiest at
 * the top. When fewer are due than asked for, it adds cards that have been forgotten
 * before, and stops there. It never pads a quiz with cards you know well.
 */
export function adaptiveSet<T extends Schedule & { id: string }>(cards: T[], count: number, today: string): T[] {
  const byNeed = (a: T, b: T) => weakness(b, today) - weakness(a, today) || a.id.localeCompare(b.id);
  const due = cards.filter((c) => isDue(c, today)).sort(byNeed);
  const picked = due.slice(0, count);
  if (picked.length < count) {
    const shaky = cards.filter((c) => !isDue(c, today) && (c.lapses > 0 || c.ease < 2.2)).sort(byNeed);
    picked.push(...shaky.slice(0, count - picked.length));
  }
  return picked;
}

// --- exam preparation ---

export type BlockKind = 'learn' | 'recall' | 'quiz' | 'light' | 'rest';

export interface StudyBlock {
  date: string;
  kind: BlockKind;
  title: string;
  minutes: number;
}

/** Longest stretch planned ahead, so a far-off exam does not make a wall of days. */
export const PLAN_DAYS = 14;

/**
 * A calm plan for the days before an exam: understand it, practise recalling it, then
 * test yourself, with a lighter last evening and a rest day when there is room. The exam
 * day itself has no block. Dates already passed are not planned.
 */
export function examPlan(exam: { title: string; date: string }, today: string, options: { minutes?: number } = {}): StudyBlock[] {
  const minutes = Math.min(Math.max(options.minutes ?? 30, 10), 120);
  const left = daysBetween(today, exam.date);
  if (left <= 0) return [];
  const span = Math.min(left, PLAN_DAYS);
  const first = addDays(exam.date, -span);
  const out: StudyBlock[] = [];
  for (let i = 0; i < span; i++) {
    const date = addDays(first, i);
    const remaining = span - i; // 1 is the evening before
    const share = i / span;
    if (remaining === 1) out.push({ date, kind: 'light', title: `Light look over ${exam.title}, then an early night`, minutes: Math.round(minutes / 2) });
    else if (span >= 7 && (i + 1) % 7 === 0 && remaining > 2) out.push({ date, kind: 'rest', title: 'Rest day', minutes: 0 });
    else if (remaining <= 3) out.push({ date, kind: 'quiz', title: `Practice questions for ${exam.title}`, minutes });
    else if (share < 0.4) out.push({ date, kind: 'learn', title: `Go through the material for ${exam.title}`, minutes });
    else out.push({ date, kind: 'recall', title: `Flashcards and recall for ${exam.title}`, minutes });
  }
  return out;
}
