import { describe, expect, it } from 'vitest';
import { classGrade, needed, type Category, type Scored } from '../src/grades.ts';

const cats: Category[] = [
  { name: 'Homework', weight: 20 },
  { name: 'Midterm', weight: 30 },
  { name: 'Final', weight: 50 },
];
const s = (category: string, earned: number | null, possible: number | null): Scored => ({ category, earned, possible });

describe('classGrade', () => {
  it('has no grade until something is scored', () => {
    const g = classGrade(cats, [s('Homework', null, 10), s('Final', null, null)]);
    expect(g.percent).toBeNull();
    expect(g.covered).toBe(0);
  });

  it('counts only categories that have a score, so an early quiz does not drag it to zero', () => {
    const g = classGrade(cats, [s('Homework', 18, 20)]);
    expect(g.percent).toBe(90);
    expect(g.covered).toBe(20);
  });

  it('weights each category by its percent, and pools points inside a category', () => {
    const g = classGrade(cats, [s('Homework', 10, 10), s('Homework', 0, 30), s('Midterm', 80, 100), s('Final', 90, 100)]);
    // Homework 10/40 = 25%, Midterm 80%, Final 90%.
    expect(g.categories.map((c) => c.percent)).toEqual([25, 80, 90]);
    expect(g.percent).toBe(74); // 0.25*20 + 0.8*30 + 0.9*50 = 5 + 24 + 45
    expect(g.covered).toBe(100);
  });

  it('matches category names without caring about case or spaces', () => {
    expect(classGrade(cats, [s('  homework ', 5, 10)]).percent).toBe(50);
  });

  it('leaves out scored items whose category is not in the list, and says so', () => {
    const g = classGrade(cats, [s('Homework', 10, 10), s('Extra credit', 5, 5)]);
    expect(g.percent).toBe(100);
    expect(g.unmatched).toBe(1);
  });

  it('treats everything as one pile when there are no categories', () => {
    expect(classGrade([], [s('', 9, 10), s('x', 1, 10)]).percent).toBe(50);
  });

  it('ignores impossible scores instead of dividing by zero', () => {
    expect(classGrade(cats, [s('Homework', 5, 0), s('Homework', -1, 10)]).percent).toBeNull();
  });

  it('reports weights that do not add up to 100', () => {
    expect(classGrade([{ name: 'A', weight: 40 }, { name: 'B', weight: 45 }], []).weightTotal).toBe(85);
  });
});

describe('needed', () => {
  const items = [s('Homework', 18, 20), s('Midterm', 72, 100)];

  it('works out the score on the final that reaches a target', () => {
    const r = needed(cats, items, 85, { category: 'Final', possible: 100 });
    // 0.9*20 + 0.72*30 + x*50 = 85  ->  x = (85 - 18 - 21.6)/50 = 0.908
    expect(r).toEqual({ kind: 'score', earned: 90.8, percent: 90.8 });
    // The answer really does give that grade.
    const check = classGrade(cats, [...items, s('Final', 90.8, 100)]);
    expect(check.percent).toBeCloseTo(85, 0);
  });

  it('says so when the target is already safe', () => {
    // 0.9*20 + 0.72*30 = 39.6 already, so even a zero on the final leaves a 39.6%.
    expect(needed(cats, items, 30, { category: 'Final', possible: 100 })).toEqual({ kind: 'already' });
  });

  it('says so, with the best it could be, when it is out of reach', () => {
    const r = needed(cats, items, 99, { category: 'Final', possible: 100 });
    expect(r.kind).toBe('out_of_reach');
    if (r.kind === 'out_of_reach') expect(r.best).toBe(Math.round(((0.9 * 20 + 0.72 * 30 + 50) / 100) * 1000) / 10);
  });

  it('adds to a category that already has scores', () => {
    const r = needed(cats, [s('Homework', 10, 20)], 80, { category: 'Homework', possible: 20 });
    // Only Homework is graded, so the grade is homework alone: (10 + e) / 40 = 0.8 -> e = 22, more than 20.
    expect(r.kind).toBe('out_of_reach');
  });

  it('explains instead of guessing when it cannot answer', () => {
    expect(needed(cats, items, 90, { category: 'Nope', possible: 10 }).kind).toBe('unknown');
    expect(needed(cats, items, 90, { category: 'Final', possible: 0 }).kind).toBe('unknown');
    expect(needed([{ name: 'Final', weight: 0 }], [], 90, { category: 'Final', possible: 10 }).kind).toBe('unknown');
  });
});
