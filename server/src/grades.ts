// Weighted grades, worked out the way a syllabus describes them.
// Pure on purpose: the web app imports this file, so it uses no Node APIs.

export interface Category {
  name: string;
  /** Percent of the final grade. They usually add up to 100, but nothing forces that. */
  weight: number;
}

export interface Scored {
  category: string;
  earned: number | null;
  possible: number | null;
}

export interface CategoryGrade {
  name: string;
  weight: number;
  /** null until something in it has a score. */
  percent: number | null;
  graded: number;
}

export interface ClassGrade {
  /** null until something has a score. */
  percent: number | null;
  categories: CategoryGrade[];
  /** How much of the final grade has a score so far, 0 to 100. */
  covered: number;
  /** Scored things whose category is not in the list, so they were left out. */
  unmatched: number;
  /** Set when the weights don't add up to 100. */
  weightTotal: number;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
const hasScore = (i: Scored): i is Scored & { earned: number; possible: number } =>
  i.earned !== null && i.possible !== null && i.possible > 0 && i.earned >= 0;

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Each category is points earned over points possible. The class grade is those
 * percentages weighted, counting only categories that have a score so far, so one
 * early quiz does not drag the whole grade to zero. With no categories, everything
 * counts as one pile.
 */
export function classGrade(categories: Category[], items: Scored[]): ClassGrade {
  const scored = items.filter(hasScore);
  const weightTotal = round1(categories.reduce((sum, c) => sum + c.weight, 0));

  if (categories.length === 0) {
    const earned = scored.reduce((s, i) => s + i.earned, 0);
    const possible = scored.reduce((s, i) => s + i.possible, 0);
    return {
      percent: possible > 0 ? round1((earned / possible) * 100) : null,
      categories: [], covered: possible > 0 ? 100 : 0, unmatched: 0, weightTotal,
    };
  }

  let unmatched = 0;
  const grades: CategoryGrade[] = categories.map((c) => ({ name: c.name, weight: c.weight, percent: null, graded: 0 }));
  const totals = grades.map(() => ({ earned: 0, possible: 0 }));
  for (const item of scored) {
    const at = categories.findIndex((c) => same(c.name, item.category));
    if (at < 0) { unmatched++; continue; }
    totals[at]!.earned += item.earned;
    totals[at]!.possible += item.possible;
    grades[at]!.graded++;
  }
  let weighted = 0;
  let counted = 0;
  grades.forEach((g, i) => {
    const t = totals[i]!;
    if (t.possible <= 0) return;
    g.percent = round1((t.earned / t.possible) * 100);
    weighted += (t.earned / t.possible) * g.weight;
    counted += g.weight;
  });
  const sum = categories.reduce((s, c) => s + c.weight, 0);
  return {
    percent: counted > 0 ? round1((weighted / counted) * 100) : null,
    categories: grades,
    covered: sum > 0 ? Math.min(100, round1((counted / sum) * 100)) : 0,
    unmatched,
    weightTotal,
  };
}

export type NeededResult =
  | { kind: 'score'; earned: number; percent: number }
  /** Already at or above the target, whatever the next score is. */
  | { kind: 'already' }
  /** Even full marks on it would not get there. `best` is the highest grade it could give. */
  | { kind: 'out_of_reach'; best: number }
  | { kind: 'unknown'; why: string };

/**
 * "What do I need on the final to finish with a 90?" Works for one more thing in a category.
 * Every other score stays as it is.
 */
export function needed(
  categories: Category[], items: Scored[], target: number, next: { category: string; possible: number },
): NeededResult {
  const at = categories.findIndex((c) => same(c.name, next.category));
  if (at < 0) return { kind: 'unknown', why: 'That category is not in the grading list.' };
  if (!(next.possible > 0)) return { kind: 'unknown', why: 'Say how many points it is out of.' };
  const weight = categories[at]!.weight;
  if (!(weight > 0)) return { kind: 'unknown', why: 'That category has no weight.' };

  const scored = items.filter(hasScore);
  let otherSum = 0; // weight * percent over the other categories that have scores
  let otherWeight = 0;
  let earnedHere = 0;
  let possibleHere = 0;
  categories.forEach((c, i) => {
    const mine = scored.filter((s) => same(s.category, c.name));
    const earned = mine.reduce((s, x) => s + x.earned, 0);
    const possible = mine.reduce((s, x) => s + x.possible, 0);
    if (i === at) { earnedHere = earned; possibleHere = possible; return; }
    if (possible > 0) { otherSum += (earned / possible) * c.weight; otherWeight += c.weight; }
  });

  const total = otherWeight + weight;
  const goal = target / 100;
  // goal = (otherSum + weight * (earnedHere + e) / (possibleHere + possible)) / total, solved for e.
  const e = ((goal * total - otherSum) / weight) * (possibleHere + next.possible) - earnedHere;
  const best = ((otherSum + (weight * (earnedHere + next.possible)) / (possibleHere + next.possible)) / total) * 100;
  if (e <= 0) return { kind: 'already' };
  if (e > next.possible + 1e-9) return { kind: 'out_of_reach', best: round1(best) };
  return { kind: 'score', earned: round1(e), percent: round1((e / next.possible) * 100) };
}
