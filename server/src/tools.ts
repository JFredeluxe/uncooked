import { z } from 'zod';
import type { Store } from './store.ts';
import type { Action, Task } from './types.ts';

const when = z
  .string()
  .refine(
    (v) => /^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(v) && !Number.isNaN(Date.parse(v)),
    'needs a date, time and UTC offset, e.g. 2026-12-10T18:00:00-05:00',
  );

const due = z
  .string()
  .describe('ISO 8601 date and time with UTC offset, e.g. 2026-12-10T23:59:00-05:00')
  .refine((v) => /^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(Date.parse(v)), 'not a valid date');

// There is deliberately no delete tool. Photos and pasted text can contain
// instructions, so the model only gets actions that are easy to undo.
const SCHEMAS = {
  add_task: {
    description: 'Save a task, deadline, appointment or reminder to the user\'s list.',
    params: z.object({ title: z.string().min(1).max(200), due: due.optional(), note: z.string().max(1000).optional() }),
  },
  update_task: {
    description: 'Change the title, date or note of an existing task.',
    params: z.object({ id: z.string(), title: z.string().min(1).max(200).optional(), due: due.nullable().optional(), note: z.string().max(1000).optional() }),
  },
  complete_task: {
    description: 'Mark a task as done.',
    params: z.object({ id: z.string() }),
  },
  list_tasks: {
    description: 'Read the user\'s task list.',
    params: z.object({ include_done: z.boolean().optional() }),
  },
  schedule_call: {
    description: 'Ring the user\'s phone like a call, now or later. Only when they ask to be called.',
    params: z.object({
      reason: z.string().max(200).describe('Completes the sentence "I\'m calling about ...", e.g. "your 3pm dentist visit"'),
      at: when.optional().describe('ISO 8601 date and time with UTC offset. Leave out to call right now.'),
    }),
  },
  cancel_call: {
    description: 'Cancel a call that has not rung yet.',
    params: z.object({ id: z.string() }),
  },
} as const;

type ToolName = keyof typeof SCHEMAS;

export const TOOL_DEFINITIONS = Object.entries(SCHEMAS).map(([name, { description, params }]) => {
  const { $schema: _ignored, ...parameters } = z.toJSONSchema(params) as Record<string, unknown>;
  return { type: 'function', function: { name, description, parameters } };
});

const brief = (t: Task) => ({ id: t.id, title: t.title, due: t.due, done: t.done, note: t.note || undefined });

export function runTool(store: Store, name: string, rawArgs: string): { result: unknown; action?: Action } {
  if (!Object.hasOwn(SCHEMAS, name)) return { result: { error: `There is no tool called ${name}.` } };
  const tool = name as ToolName;

  let json: unknown;
  try {
    json = rawArgs.trim() ? JSON.parse(rawArgs) : {};
  } catch {
    return { result: { error: 'The arguments were not valid JSON.' } };
  }
  const parsed = SCHEMAS[tool].params.safeParse(json);
  if (!parsed.success) return { result: { error: z.prettifyError(parsed.error) } };

  const done = (type: Action['type'], task: Task) => ({
    result: { ok: true, task: brief(task) },
    action: { type, taskId: task.id, title: task.title, due: task.due },
  });
  const missing = { result: { error: 'No task has that id. Call list_tasks to get ids.' } };

  switch (tool) {
    case 'add_task': {
      const args = parsed.data as z.infer<typeof SCHEMAS.add_task.params>;
      const twin = store.listTasks().find((t) => !t.done && t.title.toLowerCase() === args.title.toLowerCase() && t.due === (args.due ?? null));
      if (twin) return { result: { ok: true, note: 'That task is already on the list.', task: brief(twin) } };
      return done('task_added', store.addTask(args));
    }
    case 'update_task': {
      const { id, ...patch } = parsed.data as z.infer<typeof SCHEMAS.update_task.params>;
      const task = store.updateTask(id, patch);
      return task ? done('task_updated', task) : missing;
    }
    case 'complete_task': {
      const { id } = parsed.data as z.infer<typeof SCHEMAS.complete_task.params>;
      const task = store.updateTask(id, { done: true });
      return task ? done('task_done', task) : missing;
    }
    case 'schedule_call': {
      const args = parsed.data as z.infer<typeof SCHEMAS.schedule_call.params>;
      const at = args.at ? Date.parse(args.at) : Date.now();
      if (at < Date.now() - 60_000) return { result: { error: 'That time has already passed. Ask for a new one.' } };
      if (store.callsWith('scheduled').length >= 20) return { result: { error: 'There are already 20 calls waiting.' } };
      const call = store.addCall(args.reason.trim(), at);
      return {
        result: { ok: true, call: { id: call.id, at: new Date(call.at).toISOString(), reason: call.reason } },
        action: { type: 'call_scheduled', taskId: call.id, title: call.reason || 'Call', due: new Date(call.at).toISOString() },
      };
    }
    case 'cancel_call': {
      const { id } = parsed.data as z.infer<typeof SCHEMAS.cancel_call.params>;
      return store.moveCall(id, 'scheduled', 'cancelled')
        ? { result: { ok: true } }
        : { result: { error: 'No call is waiting with that id.' } };
    }
    case 'list_tasks': {
      const args = parsed.data as z.infer<typeof SCHEMAS.list_tasks.params>;
      return { result: { tasks: store.listTasks().filter((t) => args.include_done || !t.done).map(brief) } };
    }
  }
}
