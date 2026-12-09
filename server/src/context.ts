// Decides what Lyra gets to see for one reply. Everything is on file, but only what
// matters to this message goes in front of the model, inside a size limit, and it is
// told when something was left out so it never presents a partial list as the whole.
import { contentWords } from './memory.ts';
import { visibleIn } from './spaces.ts';
import type { Store } from './store.ts';
import type { Memory, Message, Task } from './types.ts';

export interface ContextBudget {
  /** Characters of saved notes. */
  memoryChars: number;
  /** Most open tasks listed. */
  tasks: number;
  /** Characters of recent chat. */
  historyChars: number;
}

export const DEFAULT_BUDGET: ContextBudget = { memoryChars: 3000, tasks: 25, historyChars: 24_000 };
const SOON_MS = 14 * 86_400_000;
const MIN_HISTORY = 4;

export interface Picked {
  tasks: Task[];
  tasksHidden: number;
  memories: Memory[];
  memoriesHidden: number;
}

const dueAt = (t: Task): number | null => {
  if (!t.due) return null;
  const at = Date.parse(t.due.length === 10 ? `${t.due}T23:59:00` : t.due);
  return Number.isNaN(at) ? null : at;
};

/** Open tasks that are late, coming up, or mentioned by what the person just said. */
export function pickTasks(tasks: Task[], query: string, now: number, limit: number): { tasks: Task[]; hidden: number } {
  const open = tasks.filter((t) => !t.done);
  const wanted = new Set(contentWords(query));
  const scored = open.map((t) => {
    const at = dueAt(t);
    const words = contentWords(`${t.title} ${t.note}`);
    const mentioned = words.some((w) => wanted.has(w));
    // Lower is more important.
    const rank = at !== null && at < now ? 0 : mentioned ? 1 : at !== null && at - now < SOON_MS ? 2 : 3;
    return { t, rank, at };
  });
  scored.sort((a, b) => a.rank - b.rank || (a.at ?? Infinity) - (b.at ?? Infinity) || b.t.createdAt - a.t.createdAt);
  const kept = scored.slice(0, limit).map((s) => s.t);
  // Show what is kept in date order, which is how a list reads.
  kept.sort((a, b) => (dueAt(a) ?? Infinity) - (dueAt(b) ?? Infinity) || a.createdAt - b.createdAt);
  return { tasks: kept, hidden: open.length - kept.length };
}

export function pickContext(store: Store, query: string, now = Date.now(), budget: ContextBudget = DEFAULT_BUDGET): Picked {
  // Only what is in the current space (plus shared spaces and things with no space) is put in front of the model.
  const active = store.activeSpace();
  const spaces = store.spaces.list({ includeArchived: true });
  const inScope = (spaceId: string | null) => visibleIn(active, spaces, spaceId);
  const t = pickTasks(store.listTasks().filter((task) => inScope(task.spaceId)), query, now, budget.tasks);
  const m = store.memories.relevant(query, { maxChars: budget.memoryChars, now, visible: (memory) => inScope(memory.spaceId) });
  return { tasks: t.tasks, tasksHidden: t.hidden, memories: m.memories, memoriesHidden: m.hidden };
}

const size = (m: Message): number => m.text.length + m.actions.length * 60 + 20;

/** The newest messages that fit. The newest few always stay, so a long paste can't push out the question. */
export function trimHistory<T extends Message>(messages: T[], maxChars: number): T[] {
  const kept: T[] = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (kept.length >= MIN_HISTORY && used + size(m) > maxChars) break;
    kept.push(m);
    used += size(m);
  }
  return kept.reverse();
}

/** A rough count for budgets and for showing the person what a reply cost to prepare. */
export const roughTokens = (chars: number): number => Math.ceil(chars / 4);
