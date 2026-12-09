// Plans that change things. Anything risky waits for a yes, every step is checked after
// it runs, nothing is called done until it was seen to be done, and all of it can be
// undone. This is also the log of what Lyra did and what you approved.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { due, repeat } from './schemas.ts';
import type { Store } from './store.ts';
import type { Proposal, ProposalStatus, PublicStep, StepStatus, StepTool } from './types.ts';

export const STEP_TOOLS = ['add_task', 'update_task', 'complete_task', 'delete_task', 'forget_memory'] as const satisfies readonly StepTool[];
export type { Proposal, ProposalStatus, StepStatus, StepTool };

export interface Step extends PublicStep {
  /** What it takes to put this step back. Never shown. */
  undo?: unknown;
}

/** What the model or a person did wrong in a plan, in words it can fix. */
export class PlanError extends Error {}

const MAX_STEPS = 20;
const BIG_PLAN = 5;
const MAX_WAITING = 10;
const WAIT_MS = 24 * 3_600_000;
const KEEP_MS = 30 * 86_400_000;

interface Executor<A> {
  schema: z.ZodType<A>;
  /** True when this step changes something a person would want to approve first. */
  approval: boolean;
  describe(store: Store, args: A): string;
  /** A reason this can't be done, or null. */
  check(store: Store, args: A): string | null;
  run(store: Store, args: A): { detail: string; undo: unknown };
  /** A reason the change did not actually happen, or null when it did. */
  verify(store: Store, args: A, undo: unknown): string | null;
  revert(store: Store, undo: unknown): void;
}

const taskTitle = (store: Store, id: string): string => store.getTask(id)?.title ?? 'a task';
const noTask = (store: Store, id: string): string | null => (store.getTask(id) ? null : 'There is no task with that id.');

const EXECUTORS: { [T in StepTool]: Executor<any> } = {
  add_task: {
    schema: z.object({ title: z.string().trim().min(1).max(200), due: due.optional(), note: z.string().max(1000).optional(), repeat: repeat.optional() }),
    approval: false,
    describe: (_s, a) => `Add "${a.title}"${a.due ? ` (${a.due.slice(0, 10)})` : ''}`,
    check: (_s, a) => (a.repeat && !a.due ? 'A repeating task needs a due date.' : null),
    run(store, a) {
      const { task, fresh } = store.addTaskOnce({ ...a, source: 'lyra' }, { avoidTwin: true });
      return fresh
        ? { detail: 'Added', undo: { created: task.id } }
        : { detail: 'It was already on the list', undo: { created: null, existing: task.id } };
    },
    verify(store, a, undo) {
      const id = (undo as { created: string | null; existing?: string }).created ?? (undo as { existing?: string }).existing;
      const task = id ? store.getTask(id) : null;
      return task && task.title === a.title ? null : 'the task is not on the list';
    },
    revert(store, undo) {
      const { created } = undo as { created: string | null };
      if (created) store.deleteTask(created);
    },
  },
  update_task: {
    schema: z.object({
      id: z.string(), title: z.string().trim().min(1).max(200).optional(), due: due.nullable().optional(),
      note: z.string().max(1000).optional(), repeat: repeat.or(z.literal('none')).optional(),
    }),
    approval: false,
    describe: (s, a) => `Change "${taskTitle(s, a.id)}"${a.title ? ` to "${a.title}"` : ''}${a.due ? `, due ${a.due.slice(0, 10)}` : a.due === null ? ', no date' : ''}`,
    check: (s, a) => noTask(s, a.id),
    run(store, a) {
      const before = store.taskSnapshot(a.id);
      const { id, repeat: every, ...patch } = a;
      store.updateTask(id, { ...patch, ...(every ? { repeat: every === 'none' ? '' : every } : {}) });
      return { detail: 'Changed', undo: { before } };
    },
    verify(store, a) {
      const task = store.getTask(a.id);
      if (!task) return 'the task is gone';
      if (a.title !== undefined && task.title !== a.title) return 'the title did not change';
      if (a.due !== undefined && task.due !== a.due) return 'the date did not change';
      return null;
    },
    revert(store, undo) {
      const { before } = undo as { before: Record<string, unknown> | null };
      if (before) store.restoreTaskSnapshot(before);
    },
  },
  complete_task: {
    schema: z.object({ id: z.string() }),
    approval: false,
    describe: (s, a) => `Mark "${taskTitle(s, a.id)}" done`,
    check: (s, a) => noTask(s, a.id),
    run(store, a) {
      const before = store.taskSnapshot(a.id);
      store.updateTask(a.id, { done: true });
      return { detail: 'Marked done', undo: { before } };
    },
    verify: (store, a) => (store.getTask(a.id)?.done ? null : 'the task is not marked done'),
    revert(store, undo) {
      const { before } = undo as { before: Record<string, unknown> | null };
      if (!before) return;
      // Un-ticking also removes the next copy of a repeating task.
      store.updateTask(String(before.id), { done: false });
      store.restoreTaskSnapshot(before);
    },
  },
  delete_task: {
    schema: z.object({ id: z.string() }),
    approval: true,
    describe: (s, a) => `Delete "${taskTitle(s, a.id)}"`,
    check: (s, a) => noTask(s, a.id),
    run(store, a) {
      const before = store.taskSnapshot(a.id);
      store.deleteTask(a.id);
      return { detail: 'Deleted', undo: { before } };
    },
    verify: (store, a) => (store.getTask(a.id) ? 'the task is still there' : null),
    revert(store, undo) {
      const { before } = undo as { before: Record<string, unknown> | null };
      if (before) store.restoreTaskSnapshot(before);
    },
  },
  forget_memory: {
    schema: z.object({ id: z.string() }),
    approval: false,
    describe: (s, a) => `Forget "${s.memories.get(a.id)?.text ?? 'a note'}"`,
    check: (s, a) => (s.memories.list().some((m) => m.id === a.id) ? null : 'There is no saved note with that id.'),
    run(store, a) {
      store.memories.forget(a.id);
      return { detail: 'Forgotten', undo: { id: a.id } };
    },
    verify: (store, a) => (store.memories.list().some((m) => m.id === a.id) ? 'the note is still saved' : null),
    revert(store, undo) {
      store.memories.restore((undo as { id: string }).id);
    },
  },
};

interface Row {
  id: string; title: string; reason: string; steps: string; needs_approval: number; status: ProposalStatus; source: Proposal['source'];
  message_id: string | null; error: string | null; created_at: number; decided_at: number | null; finished_at: number | null; expires_at: number;
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

export class Proposals {
  private readonly store: Store;
  private readonly notify: (proposal: Proposal) => void;
  private readonly tasksChanged: () => void;
  private readonly cancelling = new Set<string>();
  private readonly running = new Map<string, Promise<void>>();

  constructor(store: Store, notify: (proposal: Proposal) => void = () => {}, tasksChanged: () => void = () => {}) {
    this.store = store;
    this.notify = notify;
    this.tasksChanged = tasksChanged;
  }

  // --- reading ---

  private load(id: string): { row: Row; steps: Step[] } | null {
    const row = this.store.db.prepare('SELECT * FROM proposals WHERE id = ?').get(id) as unknown as Row | undefined;
    return row ? { row, steps: JSON.parse(row.steps) as Step[] } : null;
  }

  private shape(row: Row, steps: Step[]): Proposal {
    return {
      id: row.id, title: row.title, reason: row.reason, needsApproval: row.needs_approval === 1, status: row.status,
      source: row.source, messageId: row.message_id, error: row.error, createdAt: row.created_at, decidedAt: row.decided_at,
      finishedAt: row.finished_at, expiresAt: row.expires_at,
      // The undo notes stay on the server.
      steps: steps.map(({ undo: _undo, ...rest }) => rest),
    };
  }

  get(id: string): Proposal | null {
    this.expire();
    const found = this.load(id);
    return found ? this.shape(found.row, found.steps) : null;
  }

  list(limit = 30): Proposal[] {
    this.expire();
    const rows = this.store.db.prepare('SELECT * FROM proposals ORDER BY created_at DESC LIMIT ?').all(limit) as unknown as Row[];
    return rows.map((row) => this.shape(row, JSON.parse(row.steps) as Step[]));
  }

  waiting(): Proposal[] {
    return this.list(50).filter((p) => p.status === 'proposed');
  }

  private save(id: string, patch: Partial<{ steps: Step[]; status: ProposalStatus; error: string | null; decided: number; finished: number }>): void {
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    if (patch.steps) { sets.push('steps = ?'); values.push(JSON.stringify(patch.steps)); }
    if (patch.status) { sets.push('status = ?'); values.push(patch.status); }
    if (patch.error !== undefined) { sets.push('error = ?'); values.push(patch.error); }
    if (patch.decided) { sets.push('decided_at = ?'); values.push(patch.decided); }
    if (patch.finished) { sets.push('finished_at = ?'); values.push(patch.finished); }
    if (sets.length === 0) return;
    this.store.db.prepare(`UPDATE proposals SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
    const found = this.load(id);
    if (found) this.notify(this.shape(found.row, found.steps));
  }

  // --- making a plan ---

  /** Checks a plan and saves it. Throws PlanError, in words the model can act on, if it can't work. */
  propose(input: {
    title: string;
    reason?: string;
    steps: { tool: string; args: unknown }[];
    source?: Proposal['source'];
    messageId?: string | null;
    now?: number;
  }): Proposal {
    const now = input.now ?? Date.now();
    this.expire(now);
    if (input.steps.length === 0) throw new PlanError('A plan needs at least one step.');
    if (input.steps.length > MAX_STEPS) throw new PlanError(`A plan can have at most ${MAX_STEPS} steps. Split it up.`);
    if (this.waiting().length >= MAX_WAITING) throw new PlanError('Too many plans are already waiting for approval. Ask them to deal with those first.');

    const steps: Step[] = [];
    const touched = new Set<string>();
    input.steps.forEach((raw, index) => {
      const n = index + 1;
      if (!Object.hasOwn(EXECUTORS, raw.tool)) {
        throw new PlanError(`Step ${n}: there is no step called "${raw.tool}". Use one of: ${STEP_TOOLS.join(', ')}.`);
      }
      const tool = raw.tool as StepTool;
      const executor = EXECUTORS[tool];
      const parsed = executor.schema.safeParse(raw.args ?? {});
      if (!parsed.success) throw new PlanError(`Step ${n} (${tool}): ${z.prettifyError(parsed.error)}`);
      const id = (parsed.data as { id?: string }).id;
      if (id) {
        const key = `${tool === 'forget_memory' ? 'm' : 't'}:${id}`;
        if (touched.has(key) && (tool === 'delete_task' || tool === 'forget_memory')) {
          throw new PlanError(`Step ${n}: the same item is changed more than once in this plan.`);
        }
        touched.add(key);
      }
      const problem = executor.check(this.store, parsed.data);
      if (problem) throw new PlanError(`Step ${n} (${tool}): ${problem}`);
      steps.push({ tool, args: parsed.data as Record<string, unknown>, label: executor.describe(this.store, parsed.data), status: 'pending' });
    });

    const needsApproval = steps.some((s) => EXECUTORS[s.tool].approval) || steps.length > BIG_PLAN;
    const id = randomUUID();
    this.store.db
      .prepare(
        `INSERT INTO proposals (id, title, reason, steps, needs_approval, status, source, message_id, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, 'proposed', ?, ?, ?, ?)`,
      )
      .run(id, input.title.trim().slice(0, 120), (input.reason ?? '').trim().slice(0, 300), JSON.stringify(steps),
        needsApproval ? 1 : 0, input.source ?? 'lyra', input.messageId ?? null, now, now + WAIT_MS);
    const made = this.get(id)!;
    this.notify(made);
    return made;
  }

  // --- deciding ---

  /** Says yes. Starts the plan and returns at once; the steps run one after another. */
  approve(id: string, now = Date.now()): Proposal {
    this.expire(now);
    const claimed = this.store.db
      .prepare("UPDATE proposals SET status = 'running', decided_at = ? WHERE id = ? AND status = 'proposed'")
      .run(now, id).changes;
    if (!claimed) throw new PlanError('That is no longer waiting for a yes.');
    this.running.set(id, this.execute(id).finally(() => this.running.delete(id)));
    return this.get(id)!;
  }

  /** A plan with nothing risky in it starts by itself. Returns whether it did. */
  startIfSafe(id: string): boolean {
    const found = this.load(id);
    if (!found || found.row.needs_approval === 1 || found.row.status !== 'proposed') return false;
    this.approve(id);
    return true;
  }

  decline(id: string, now = Date.now()): Proposal {
    const changed = this.store.db
      .prepare("UPDATE proposals SET status = 'declined', decided_at = ?, finished_at = ? WHERE id = ? AND status = 'proposed'")
      .run(now, now, id).changes;
    if (!changed) throw new PlanError('That is no longer waiting for a yes.');
    const made = this.get(id)!;
    this.notify(made);
    return made;
  }

  /** Stops a plan that is waiting, or one that is part way through (after the step it is on). */
  cancel(id: string): Proposal {
    const found = this.load(id);
    if (!found) throw new PlanError('No such plan.');
    if (found.row.status === 'proposed') return this.decline(id);
    if (found.row.status !== 'running') throw new PlanError('That has already finished.');
    this.cancelling.add(id);
    return this.get(id)!;
  }

  /** Resolves when a plan that is running has finished. For tests and for shutting down cleanly. */
  async settled(id?: string): Promise<void> {
    if (id) await this.running.get(id);
    else await Promise.all([...this.running.values()]);
  }

  private async execute(id: string): Promise<void> {
    const found = this.load(id);
    if (!found) return;
    const { steps } = found;
    let touchedTasks = false;
    const finish = (status: ProposalStatus, error: string | null = null) => {
      this.cancelling.delete(id);
      this.save(id, { steps, status, error, finished: Date.now() });
      if (touchedTasks) this.tasksChanged();
    };

    for (let i = 0; i < steps.length; i++) {
      await tick();
      const step = steps[i]!;
      if (this.cancelling.has(id)) {
        for (const rest of steps.slice(i)) rest.status = 'skipped';
        return finish('cancelled', `Stopped before step ${i + 1} of ${steps.length}. What was already done stays done, and can be undone.`);
      }
      step.status = 'running';
      this.save(id, { steps });
      const executor = EXECUTORS[step.tool];
      try {
        const problem = executor.check(this.store, step.args);
        if (problem) throw new Error(problem);
        const out = executor.run(this.store, step.args);
        step.undo = out.undo;
        step.detail = out.detail;
        touchedTasks ||= step.tool !== 'forget_memory';
        // Only now does it count: look at the result, don't trust that the call worked.
        const unconfirmed = executor.verify(this.store, step.args, out.undo);
        if (unconfirmed) throw new Error(`could not confirm it: ${unconfirmed}`);
        step.status = 'done';
        this.save(id, { steps });
      } catch (error) {
        step.status = 'failed';
        step.error = error instanceof Error ? error.message : String(error);
        const back = this.rollBack(steps, i);
        for (const rest of steps.slice(i + 1)) rest.status = 'skipped';
        return finish(
          'failed',
          `Step ${i + 1} (${step.label}) failed: ${step.error}. ${
            back.failed ? 'Some earlier steps could not be put back, so check your list.' : back.count > 0 ? 'Everything it had already done was put back.' : 'Nothing was changed.'
          }`,
        );
      }
    }
    finish('done');
  }

  /** Puts back, newest first, whatever was done up to and including the step at `upTo`. */
  private rollBack(steps: Step[], upTo: number): { count: number; failed: boolean } {
    let count = 0;
    let failed = false;
    for (let i = upTo; i >= 0; i--) {
      const step = steps[i]!;
      if (step.undo === undefined || step.status === 'undone') continue;
      try {
        EXECUTORS[step.tool].revert(this.store, step.undo);
        if (step.status === 'done') count++;
        step.status = step.status === 'failed' ? 'failed' : 'undone';
        step.undo = undefined;
      } catch {
        failed = true;
      }
    }
    return { count, failed };
  }

  /** Takes a finished plan back, newest step first. */
  undo(id: string): Proposal {
    const found = this.load(id);
    if (!found) throw new PlanError('No such plan.');
    const { row, steps } = found;
    const doneSteps = steps.filter((s) => s.status === 'done' && s.undo !== undefined);
    if (!['done', 'cancelled', 'failed'].includes(row.status) || doneSteps.length === 0) {
      throw new PlanError('There is nothing left to undo.');
    }
    const back = this.rollBack(steps, steps.length - 1);
    this.tasksChanged();
    if (back.failed) {
      this.save(id, { steps, error: 'Some steps could not be put back. Check your list.' });
      throw new PlanError('Some steps could not be put back. Check your list.');
    }
    this.save(id, { steps, status: 'undone', error: null, finished: Date.now() });
    return this.get(id)!;
  }

  // --- keeping it tidy ---

  /** Plans nobody answered stop waiting after a day, so an old request can't be approved by accident. */
  expire(now = Date.now()): void {
    this.store.db
      .prepare("UPDATE proposals SET status = 'expired', finished_at = ? WHERE status = 'proposed' AND expires_at < ?")
      .run(now, now);
  }

  /** After a restart, a plan that was running did not finish. Say so, honestly. */
  recover(): number {
    const rows = this.store.db.prepare("SELECT * FROM proposals WHERE status = 'running'").all() as unknown as Row[];
    for (const row of rows) {
      const steps = JSON.parse(row.steps) as Step[];
      const done = steps.filter((s) => s.status === 'done').length;
      for (const step of steps) {
        if (step.status === 'running') {
          step.status = 'failed';
          step.error = 'The server restarted while this step was running.';
        } else if (step.status === 'pending') step.status = 'skipped';
      }
      this.save(row.id, {
        steps, status: 'failed', finished: Date.now(),
        error: `The server restarted part way through. ${done} of ${steps.length} steps were done. You can undo them.`,
      });
    }
    this.store.db.prepare('DELETE FROM proposals WHERE created_at < ? AND status != ?').run(Date.now() - KEEP_MS, 'proposed');
    return rows.length;
  }
}
