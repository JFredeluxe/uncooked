// The Cooked Meter: how much is on your plate right now, said kindly.
// Pure on purpose (no database, no clock of its own), so the app, the server and the
// tests all work it out the same way. The web app imports this file as-is.
import { deadline, wallIn } from './time.ts';

export interface MeterTask {
  id: string;
  title: string;
  due: string | null;
  done: boolean;
}

export type MeterTone = 'playful' | 'plain';
export type Sensitivity = 'chill' | 'normal' | 'strict';
export type Lookahead = 'today' | 'tomorrow' | 'week';

export interface CookedSettings {
  /** Off hides the meter everywhere and nothing is computed from it. */
  enabled: boolean;
  /** Playful names ("Kinda cooked") or plain ones ("Busy"). */
  tone: MeterTone;
  /** How quickly a pile of tasks counts as a lot. */
  sensitivity: Sensitivity;
  /** How far ahead things start to add heat. */
  lookahead: Lookahead;
}

export const DEFAULT_COOKED: CookedSettings = { enabled: true, tone: 'playful', sensitivity: 'normal', lookahead: 'tomorrow' };

export const LEVEL_NAMES: Record<MeterTone, readonly [string, string, string, string, string]> = {
  playful: ['Uncooked', 'Warming up', 'Kinda cooked', 'Cooked', 'Burnt'],
  plain: ['Clear', 'Light', 'Busy', 'Heavy', 'Overloaded'],
};

/** One kind line per level. Never about the person, only about the pile. */
export const LEVEL_QUIPS: Record<MeterTone, readonly [string, string, string, string, string]> = {
  playful: [
    "Nothing's on fire. Enjoy it.",
    'A little warm. Totally fine.',
    "Getting toasty, but you've got this.",
    "Okay, that's a lot. One thing at a time.",
    "Big pile, no shame. Let's un-cook this.",
  ],
  plain: [
    'Nothing due soon.',
    'A few things coming up.',
    'A moderate amount is due.',
    'A lot is due soon.',
    'Far more is due than usual.',
  ],
};

export type Level = 0 | 1 | 2 | 3 | 4;

/** Whole points, doubled so "tomorrow" and "this week" can be told apart without fractions. */
const POINTS = { overdue: 6, today: 4, tomorrow: 2, week: 1 } as const;
const SCALE: Record<Sensitivity, number> = { chill: 0.6, normal: 1, strict: 1.5 };
/** Score needed to reach levels 2, 3 and 4. Any score above 0 is at least level 1. */
const THRESHOLDS = [6, 12, 20] as const;

type Bucket = keyof typeof POINTS;

const BUCKET_LABEL: Record<Bucket, string> = {
  overdue: 'overdue', today: 'due today', tomorrow: 'due tomorrow', week: 'due this week',
};

/** Calendar days from today to the day `at` falls on, on a clock in `timeZone`. */
function daysUntil(at: number, now: number, timeZone: string): number {
  const a = wallIn(at, timeZone);
  const b = wallIn(now, timeZone);
  return Math.round((Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(b.year, b.month - 1, b.day)) / 86_400_000);
}

/** Which bucket a task falls in, or null when it does not count right now. */
function bucketOf(task: MeterTask, now: number, timeZone: string, lookahead: Lookahead): Bucket | null {
  if (task.done || !task.due) return null;
  const at = deadline(task.due, timeZone);
  if (at < now) return 'overdue';
  const days = daysUntil(at, now, timeZone);
  if (days === 0) return 'today';
  if (days === 1 && lookahead !== 'today') return 'tomorrow';
  if (days >= 2 && days <= 7 && lookahead === 'week') return 'week';
  return null;
}

const levelFor = (score: number, sensitivity: Sensitivity): Level => {
  const scaled = Math.round(score * SCALE[sensitivity]);
  if (scaled <= 0) return 0;
  return (1 + THRESHOLDS.filter((step) => scaled >= step).length) as Level;
};

export interface Factor {
  bucket: Bucket;
  label: string;
  count: number;
  /** What each one adds, before the sensitivity setting. */
  each: number;
}

export interface UncookStep {
  taskId: string;
  title: string;
  /** Why this one first, in plain words. */
  why: string;
  /** How cooked you would be after finishing this and everything above it. */
  levelAfter: Level;
  nameAfter: string;
}

export interface Meter {
  enabled: boolean;
  level: Level;
  name: string;
  /** "2 overdue, 1 due today". Empty when nothing is pressing. */
  detail: string;
  /** The soonest thing that is not late, for when nothing is pressing. */
  next: { title: string; at: number } | null;
  /** One kind line to go with the level. */
  quip: string;
  /** What adds up to the level, so it is never a mystery. */
  factors: Factor[];
  /** The "Uncook Me" plan: the fewest things to finish to drop a level, most pressing first. */
  plan: UncookStep[];
}

const WHY: Record<Bucket, string> = {
  overdue: 'Already past due, so it weighs the most.',
  today: 'Due today.',
  tomorrow: 'Due tomorrow, so getting ahead of it helps.',
  week: 'Due this week.',
};

const OFF: Meter = { enabled: false, level: 0, name: '', detail: '', next: null, quip: '', factors: [], plan: [] };

export function cookedMeter(
  tasks: MeterTask[],
  options: { now?: number; timeZone: string; settings?: Partial<CookedSettings> },
): Meter {
  const settings = { ...DEFAULT_COOKED, ...options.settings };
  if (!settings.enabled) return OFF;
  const now = options.now ?? Date.now();
  const { timeZone } = options;

  const counted = tasks
    .map((task) => ({ task, bucket: bucketOf(task, now, timeZone, settings.lookahead) }))
    .filter((t): t is { task: MeterTask; bucket: Bucket } => t.bucket !== null)
    .map((t) => ({ ...t, at: deadline(t.task.due!, timeZone) }))
    // Heaviest first, then the soonest deadline.
    .sort((a, b) => POINTS[b.bucket] - POINTS[a.bucket] || a.at - b.at || a.task.title.localeCompare(b.task.title));

  const score = (list: typeof counted) => list.reduce((sum, t) => sum + POINTS[t.bucket], 0);
  const level = levelFor(score(counted), settings.sensitivity);

  const factors = (Object.keys(POINTS) as Bucket[])
    .map((bucket) => ({ bucket, label: BUCKET_LABEL[bucket], count: counted.filter((t) => t.bucket === bucket).length, each: POINTS[bucket] }))
    .filter((f) => f.count > 0);

  // The short line leaves out the "this week" lump, which is context and not pressure.
  const detail = factors.filter((f) => f.bucket !== 'week').map((f) => `${f.count} ${f.label}`).join(', ');
  const soonest = tasks
    .filter((t) => !t.done && t.due)
    .map((t) => ({ title: t.title, at: deadline(t.due!, timeZone) }))
    .filter((x) => x.at >= now)
    .sort((a, b) => a.at - b.at)[0];

  // Uncook Me: finish the heaviest few and see what that does. Stop at the first drop in level.
  const plan: UncookStep[] = [];
  if (level > 0) {
    for (let k = 1; k <= Math.min(5, counted.length); k++) {
      const after = levelFor(score(counted.slice(k)), settings.sensitivity);
      const { task, bucket } = counted[k - 1]!;
      plan.push({
        taskId: task.id, title: task.title, why: WHY[bucket], levelAfter: after, nameAfter: LEVEL_NAMES[settings.tone][after],
      });
      if (after < level) break;
    }
  }

  return {
    enabled: true, level, name: LEVEL_NAMES[settings.tone][level], detail, next: soonest ?? null, quip: LEVEL_QUIPS[settings.tone][level], factors, plan,
  };
}
