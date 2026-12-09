import { describe, expect, it } from 'vitest';
import {
  addDays, adaptiveSet, daysBetween, examPlan, isDue, MATURE_DAYS, MAX_INTERVAL, MIN_EASE, newSchedule,
  previews, progressOf, review, weakness, type Schedule,
} from '../src/srs.ts';

const TODAY = '2026-03-10';
const card = (over: Partial<Schedule> & { id?: string } = {}): Schedule & { id: string } => ({ id: 'c', ...newSchedule(TODAY), ...over });

describe('dates', () => {
  it('adds days across month ends and leap years', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(daysBetween('2026-03-01', '2026-03-10')).toBe(9);
  });
  it('refuses something that is not a date', () => {
    expect(() => addDays('tomorrow', 1)).toThrow();
  });
});

describe('review', () => {
  it('a new card answered good comes back tomorrow, then in 3 days, then stretches by its ease', () => {
    let c = newSchedule(TODAY);
    c = review(c, 'good', TODAY);
    expect([c.interval, c.due]).toEqual([1, '2026-03-11']);
    c = review(c, 'good', '2026-03-11');
    expect(c.interval).toBe(3);
    c = review(c, 'good', '2026-03-14');
    expect(c.interval).toBe(Math.round(3 * 2.5));
  });

  it('forgetting resets the card, makes it a little harder and counts the lapse', () => {
    const c = review({ ...newSchedule(TODAY), interval: 20, reps: 5, ease: 2.5, due: TODAY }, 'again', TODAY);
    expect(c).toMatchObject({ interval: 0, reps: 0, lapses: 1, ease: 2.3, due: TODAY });
  });

  it('ease never drops below its floor, however many times it is forgotten', () => {
    let c = newSchedule(TODAY);
    for (let i = 0; i < 30; i++) c = review(c, 'again', TODAY);
    expect(c.ease).toBe(MIN_EASE);
  });

  it('easy stretches further than good, and hard stretches less', () => {
    const base = { ...newSchedule(TODAY), interval: 10, reps: 4 };
    const [hard, good, easy] = (['hard', 'good', 'easy'] as const).map((g) => review(base, g, TODAY).interval);
    expect(hard!).toBeLessThan(good!);
    expect(good!).toBeLessThan(easy!);
  });

  it('never schedules past a year', () => {
    expect(review({ ...newSchedule(TODAY), interval: 360, reps: 9, ease: 3 }, 'easy', TODAY).interval).toBe(MAX_INTERVAL);
  });

  it('previews match what each answer would do', () => {
    const c = { ...newSchedule(TODAY), interval: 6, reps: 3 };
    const p = previews(c, TODAY);
    expect(p.good).toBe(review(c, 'good', TODAY).interval);
    expect(p.again).toBe(0);
  });
});

describe('progress and the adaptive quiz', () => {
  it('sorts cards into new, learning and well known, and counts what is due', () => {
    const p = progressOf([card(), card({ reps: 2, interval: 3, due: '2026-03-13' }), card({ reps: 6, interval: MATURE_DAYS, due: '2026-04-01' })], TODAY);
    expect(p).toEqual({ total: 3, fresh: 1, learning: 1, mature: 1, due: 1 });
  });

  it('puts the shakiest due cards first', () => {
    const easy = card({ id: 'a', reps: 3, interval: 5, due: TODAY });
    const shaky = card({ id: 'b', reps: 1, interval: 1, lapses: 3, ease: 1.8, due: TODAY });
    const late = card({ id: 'c', reps: 3, interval: 5, due: '2026-03-01' });
    const set = adaptiveSet([easy, shaky, late], 3, TODAY);
    expect(set.map((c) => c.id)).toEqual(['b', 'c', 'a']);
    expect(weakness(shaky, TODAY)).toBeGreaterThan(weakness(easy, TODAY));
  });

  it('fills a short quiz with cards that were forgotten before, and never with ones you know well', () => {
    const due = card({ id: 'due', due: TODAY });
    const forgotten = card({ id: 'forgot', reps: 2, interval: 4, lapses: 2, ease: 2.1, due: '2026-03-20' });
    const known = card({ id: 'known', reps: 8, interval: 60, ease: 2.7, due: '2026-05-01' });
    expect(adaptiveSet([due, forgotten, known], 5, TODAY).map((c) => c.id)).toEqual(['due', 'forgot']);
    expect(adaptiveSet([known], 5, TODAY)).toEqual([]);
  });

  it('is the same every time for the same cards', () => {
    const cards = ['x', 'y', 'z'].map((id) => card({ id }));
    expect(adaptiveSet(cards, 3, TODAY)).toEqual(adaptiveSet([...cards].reverse(), 3, TODAY));
  });

  it('isDue includes today', () => {
    expect(isDue({ due: TODAY }, TODAY)).toBe(true);
    expect(isDue({ due: '2026-03-11' }, TODAY)).toBe(false);
  });
});

describe('examPlan', () => {
  it('plans nothing for an exam that is today or past', () => {
    expect(examPlan({ title: 'Bio', date: TODAY }, TODAY)).toEqual([]);
    expect(examPlan({ title: 'Bio', date: '2026-03-01' }, TODAY)).toEqual([]);
  });

  it('ends with a light evening before, and has nothing on the exam day', () => {
    const plan = examPlan({ title: 'Bio', date: '2026-03-20' }, TODAY);
    expect(plan.at(-1)).toMatchObject({ date: '2026-03-19', kind: 'light', minutes: 15 });
    expect(plan.some((b) => b.date === '2026-03-20')).toBe(false);
    expect(plan.every((b) => b.date >= TODAY)).toBe(true);
  });

  it('goes from understanding to recall to practice, with a rest day when there is room', () => {
    const plan = examPlan({ title: 'Bio', date: '2026-03-24' }, TODAY); // 14 days
    const kinds = plan.map((b) => b.kind);
    expect(kinds[0]).toBe('learn');
    expect(kinds).toContain('recall');
    expect(kinds).toContain('rest');
    expect(kinds.slice(-4)).toEqual(['recall', 'quiz', 'quiz', 'light']);
    expect(plan.find((b) => b.kind === 'rest')!.minutes).toBe(0);
  });

  it('never plans more than two weeks, starting that far out', () => {
    const plan = examPlan({ title: 'Final', date: '2026-06-01' }, TODAY);
    expect(plan).toHaveLength(14);
    expect(plan[0]!.date).toBe('2026-05-18');
  });

  it('a short runway still gets a sensible plan', () => {
    expect(examPlan({ title: 'Quiz', date: '2026-03-12' }, TODAY).map((b) => b.kind)).toEqual(['quiz', 'light']);
    expect(examPlan({ title: 'Quiz', date: '2026-03-11' }, TODAY).map((b) => b.kind)).toEqual(['light']);
  });

  it('keeps the daily time between 10 minutes and 2 hours', () => {
    expect(examPlan({ title: 'x', date: '2026-03-14' }, TODAY, { minutes: 1 })[0]!.minutes).toBe(10);
    expect(examPlan({ title: 'x', date: '2026-03-14' }, TODAY, { minutes: 999 })[0]!.minutes).toBe(120);
  });
});
