// What the School screens share: the shapes the server sends, and a few small helpers.
// Only types come from the server here (they are erased), so none of its Node code reaches the page.
import type { NeededResult } from '../../../../server/src/grades.ts';
import type { Card, Guide, Session } from '../../../../server/src/school.ts';
import type { ClassView, ItemView } from '../../../../server/src/school-service.ts';
import type { Grade, StudyBlock } from '../../../../server/src/srs.ts';
import type { Candidate, ScanResult, WeightGuess } from '../../../../server/src/syllabus.ts';
import type { Task } from '../../types.ts';

export type { Candidate, Card, ClassView, Grade, Guide, ItemView, NeededResult, ScanResult, Session, StudyBlock, WeightGuess };

export interface SchoolState {
  today: string;
  classes: ClassView[];
  items: ItemView[];
  dueCards: number;
}

export interface ClassDetail {
  class: ClassView;
  items: ItemView[];
  guides: Guide[];
  sessions: Session[];
  cards: Card[];
}

export type ScanReply = ScanResult & { doc: { id: string; name: string }; already: string[]; hasGrading: boolean };
export type QuizCard = Card & { next: Record<Grade, number> };
export type Plan = { item: ItemView; blocks: StudyBlock[] };

export const KIND_NAMES = { assignment: 'Assignment', exam: 'Exam', quiz: 'Quiz', project: 'Project' } as const;

/** Ticked once its task is ticked, or once a score is in. Follows the task list the app already has. */
export function isDone(item: ItemView, tasks: Task[]): boolean {
  if (item.earned !== null) return true;
  const task = item.taskId ? tasks.find((t) => t.id === item.taskId) : undefined;
  return task ? task.done : item.done;
}

export const percent = (n: number | null): string => (n === null ? 'No scores yet' : `${n}%`);

/** "3 days", "tomorrow": a plain gap for the buttons on a flashcard. */
export const gap = (days: number): string => (days <= 0 ? 'soon' : days === 1 ? '1 day' : days < 30 ? `${days} days` : `${Math.round(days / 30)} mo`);

/** What a "need" answer says, in plain words and without pressure. */
export function neededText(result: NeededResult, target: number): string {
  switch (result.kind) {
    case 'already': return `You're already at ${target}% or more, whatever the next one scores.`;
    case 'score': return `A ${result.earned} (${result.percent}%) would get you to ${target}%.`;
    case 'out_of_reach': return `${target}% isn't reachable from here. The most it could give you is ${result.best}%. Another target might work better.`;
    case 'unknown': return result.why;
  }
}

/** A study guide is a few "## heading" lines with "- point" lines under each. */
export function guideSections(body: string): { heading: string; points: string[] }[] {
  const out: { heading: string; points: string[] }[] = [];
  for (const line of body.split('\n')) {
    if (line.startsWith('## ')) out.push({ heading: line.slice(3), points: [] });
    else if (line.startsWith('- ') && out.length) out.at(-1)!.points.push(line.slice(2));
  }
  return out;
}
