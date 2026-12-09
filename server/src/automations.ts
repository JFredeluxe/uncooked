// Automations: "when this happens, and these things are true, do that".
// Everything here is local and free: no model is called, and nothing leaves the server
// except a notification to the owner's own devices. A run is written down before it
// starts, so a restart can never make it happen twice.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

export const MAX_AUTOMATIONS = 20;
export const MAX_ACTIONS = 4;
/** How late a missed moment may still fire. After this it is only written down as missed. */
export const GRACE_MS = 2 * 3_600_000;
export const KEEP_RUNS = 100;
export const KEEP_DAYS = 30;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const days = z.array(z.number().int().min(0).max(6)).min(1).max(7).transform((d) => [...new Set(d)].sort());
const level = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);

export const TriggerSchema = z.discriminatedUnion('type', [
  /** Once a day at this time, on these days (0 is Sunday). */
  z.object({ type: z.literal('daily'), time: z.string().regex(HHMM), days: days.default([0, 1, 2, 3, 4, 5, 6]) }),
  /** The moment an open task passes its due time. */
  z.object({ type: z.literal('task_overdue') }),
  /** The first time each day the Cooked Meter reaches this level. */
  z.object({ type: z.literal('cooked'), level }),
]);

export const ConditionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('weekdays'), days }),
  z.object({ type: z.literal('cooked_at_least'), level }),
  z.object({ type: z.literal('open_tasks_at_least'), count: z.number().int().min(1).max(500) }),
]);

const text = (max: number) => z.string().trim().min(1).max(max);

export const ActionSchema = z.discriminatedUnion('type', [
  /** Lyra texts in the chat. {task} stands for the task's name when the trigger is "task overdue". */
  z.object({ type: z.literal('message'), text: text(500) }),
  /** A notification on your own devices. */
  z.object({ type: z.literal('notify'), title: text(80), body: text(200) }),
  /** A plain list of what is due, made from your tasks. */
  z.object({ type: z.literal('summary') }),
  /** Adds a task, once: an identical open one is not doubled. */
  z.object({ type: z.literal('add_task'), title: text(200), dueInDays: z.number().int().min(0).max(365).optional() }),
]);

export type Trigger = z.infer<typeof TriggerSchema>;
export type Condition = z.infer<typeof ConditionSchema>;
export type AutoAction = z.infer<typeof ActionSchema>;

export const AutomationInput = z.object({
  name: z.string().trim().min(1).max(60),
  trigger: TriggerSchema,
  conditions: z.array(ConditionSchema).max(5).default([]),
  actions: z.array(ActionSchema).min(1).max(MAX_ACTIONS),
});
export type AutomationInput = z.infer<typeof AutomationInput>;

/** Changes to an existing one. Anything left out stays as it was. */
export const AutomationPatch = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  trigger: TriggerSchema.optional(),
  conditions: z.array(ConditionSchema).max(5).optional(),
  actions: z.array(ActionSchema).min(1).max(MAX_ACTIONS).optional(),
  enabled: z.boolean().optional(),
});

export const QuietSchema = z.object({ on: z.boolean(), from: z.string().regex(HHMM), to: z.string().regex(HHMM) });
export type Quiet = z.infer<typeof QuietSchema>;
export const DEFAULT_QUIET: Quiet = { on: false, from: '22:00', to: '07:00' };

export interface Automation {
  id: string;
  name: string;
  /** New ones start off. Nothing runs until the owner turns it on. */
  enabled: boolean;
  enabledAt: number | null;
  trigger: Trigger;
  conditions: Condition[];
  actions: AutoAction[];
  createdAt: number;
  lastRunAt: number | null;
}

export type RunStatus = 'running' | 'done' | 'failed' | 'skipped';

export interface Run {
  id: number;
  automationId: string;
  key: string;
  at: number;
  status: RunStatus;
  detail: string;
}

interface Row {
  id: string; name: string; enabled: number; enabled_at: number | null; trigger: string; conditions: string; actions: string;
  created_at: number; last_run_at: number | null;
}

const toAutomation = (r: Row): Automation => ({
  id: r.id, name: r.name, enabled: r.enabled === 1, enabledAt: r.enabled_at,
  trigger: JSON.parse(r.trigger) as Trigger, conditions: JSON.parse(r.conditions) as Condition[],
  actions: JSON.parse(r.actions) as AutoAction[], createdAt: r.created_at, lastRunAt: r.last_run_at,
});

export class AutomationError extends Error {}

/** Rules a single field can't express. Throws a message that can be shown as is. */
export function checkAutomation(input: AutomationInput): void {
  const uses = input.actions.some((a) =>
    a.type === 'message' ? a.text.includes('{task}')
    : a.type === 'notify' ? a.title.includes('{task}') || a.body.includes('{task}')
    : a.type === 'add_task' ? a.title.includes('{task}') : false,
  );
  if (uses && input.trigger.type !== 'task_overdue') {
    throw new AutomationError('{task} only works when the trigger is "a task goes overdue".');
  }
}

/** Ready-made ones to start from. They are created switched off. */
export const AUTOMATION_TEMPLATES: readonly { id: string; blurb: string; input: AutomationInput }[] = [
  {
    id: 'morning', blurb: 'Every morning, a text with what is due',
    input: { name: 'Morning heads-up', trigger: { type: 'daily', time: '08:00', days: [0, 1, 2, 3, 4, 5, 6] }, conditions: [], actions: [{ type: 'summary' }] },
  },
  {
    id: 'overdue', blurb: 'A notification the moment something goes overdue',
    input: {
      name: 'Overdue nudge', trigger: { type: 'task_overdue' }, conditions: [],
      actions: [{ type: 'notify', title: 'Past due', body: '{task} is overdue. Want to knock it out or move it?' }],
    },
  },
  {
    id: 'evening', blurb: 'Weeknights, a check-in if things are piling up',
    input: {
      name: 'Evening check-in', trigger: { type: 'daily', time: '20:00', days: [0, 1, 2, 3, 4] },
      conditions: [{ type: 'cooked_at_least', level: 2 }], actions: [{ type: 'summary' }],
    },
  },
];

export class Automations {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  list(): Automation[] {
    return (this.db.prepare('SELECT * FROM automations ORDER BY created_at, id').all() as unknown as Row[]).map(toAutomation);
  }

  get(id: string): Automation | null {
    const row = this.db.prepare('SELECT * FROM automations WHERE id = ?').get(id) as Row | undefined;
    return row ? toAutomation(row) : null;
  }

  create(input: AutomationInput, now = Date.now()): Automation {
    checkAutomation(input);
    if (this.list().length >= MAX_AUTOMATIONS) throw new AutomationError(`That's ${MAX_AUTOMATIONS} automations, which is the limit.`);
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO automations (id, name, enabled, trigger, conditions, actions, created_at) VALUES (?, ?, 0, ?, ?, ?, ?)')
      .run(id, input.name, JSON.stringify(input.trigger), JSON.stringify(input.conditions), JSON.stringify(input.actions), now);
    return this.get(id)!;
  }

  update(id: string, patch: Partial<AutomationInput> & { enabled?: boolean }, now = Date.now()): Automation | null {
    const current = this.get(id);
    if (!current) return null;
    checkAutomation({
      name: patch.name ?? current.name, trigger: patch.trigger ?? current.trigger,
      conditions: patch.conditions ?? current.conditions, actions: patch.actions ?? current.actions,
    });
    const enabled = patch.enabled ?? current.enabled;
    // "enabledAt" is when it was last switched on: only things that happen after that can fire it.
    const enabledAt = enabled ? (current.enabled ? current.enabledAt : now) : null;
    this.db
      .prepare('UPDATE automations SET name = ?, enabled = ?, enabled_at = ?, trigger = ?, conditions = ?, actions = ? WHERE id = ?')
      .run(
        patch.name ?? current.name, enabled ? 1 : 0, enabledAt, JSON.stringify(patch.trigger ?? current.trigger),
        JSON.stringify(patch.conditions ?? current.conditions), JSON.stringify(patch.actions ?? current.actions), id,
      );
    return this.get(id);
  }

  remove(id: string): boolean {
    this.db.prepare('DELETE FROM automation_runs WHERE automation_id = ?').run(id);
    return this.db.prepare('DELETE FROM automations WHERE id = ?').run(id).changes > 0;
  }

  hasRun(automationId: string, key: string): boolean {
    return this.db.prepare('SELECT 1 FROM automation_runs WHERE automation_id = ? AND key = ?').get(automationId, key) !== undefined;
  }

  /**
   * Writes a run down before doing it. False means this moment was already handled
   * (the unique key), so the caller must not do it again.
   */
  claim(automationId: string, key: string, status: RunStatus, detail: string, now: number): number | null {
    const result = this.db
      .prepare('INSERT OR IGNORE INTO automation_runs (automation_id, key, at, status, detail) VALUES (?, ?, ?, ?, ?)')
      .run(automationId, key, now, status, detail);
    return result.changes > 0 ? Number(result.lastInsertRowid) : null;
  }

  finish(runId: number, status: RunStatus, detail: string, automationId: string, now: number): void {
    this.db.prepare('UPDATE automation_runs SET status = ?, detail = ? WHERE id = ?').run(status, detail, runId);
    if (status === 'done' || status === 'failed') this.db.prepare('UPDATE automations SET last_run_at = ? WHERE id = ?').run(now, automationId);
  }

  /** A run still marked "running" when the server starts was cut off. It is not retried, so nothing doubles. */
  recoverInterrupted(): number {
    return Number(
      this.db.prepare(`UPDATE automation_runs SET status = 'failed', detail = 'The server restarted while this was running, so it was not repeated.' WHERE status = 'running'`).run().changes,
    );
  }

  runs(options: { automationId?: string; limit?: number } = {}): Run[] {
    const rows = this.db
      .prepare(
        `SELECT id, automation_id AS automationId, key, at, status, detail FROM automation_runs
         ${options.automationId ? 'WHERE automation_id = ?' : ''} ORDER BY id DESC LIMIT ?`,
      )
      .all(...(options.automationId ? [options.automationId] : []), options.limit ?? 50);
    return rows as unknown as Run[];
  }

  tidy(now = Date.now()): void {
    this.db.prepare('DELETE FROM automation_runs WHERE at < ?').run(now - KEEP_DAYS * 86_400_000);
    for (const { id } of this.db.prepare('SELECT id FROM automations').all() as { id: string }[]) {
      this.db
        .prepare('DELETE FROM automation_runs WHERE automation_id = ? AND id NOT IN (SELECT id FROM automation_runs WHERE automation_id = ? ORDER BY id DESC LIMIT ?)')
        .run(id, id, KEEP_RUNS);
    }
  }
}
