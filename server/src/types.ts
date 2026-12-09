export type Route = 'mistral' | 'openrouter';

export const ROUTES: readonly Route[] = ['mistral', 'openrouter'];

export type GroupName = 'Mistral' | 'GLM' | 'DeepSeek' | 'ChatGPT' | 'Google' | 'Claude' | 'Other';

export interface Model {
  /** Unique across routes: "<route>:<id>". */
  key: string;
  id: string;
  route: Route;
  group: GroupName;
  name: string;
  /** USD per 1M tokens. null when the price is unknown. */
  input: number | null;
  output: number | null;
  vision: boolean;
  tools: boolean;
  /** Context window in tokens, only when the provider reported one. */
  context?: number | null;
  custom?: boolean;
}

export interface ModelGroup {
  name: GroupName;
  models: Model[];
}

export type MessageStatus = 'ok' | 'streaming' | 'stopped' | 'error';

export interface Action {
  type:
    | 'task_added' | 'task_updated' | 'task_done'
    | 'call_scheduled' | 'focus_started' | 'daily_set'
    | 'remembered' | 'memory_pending' | 'forgot' | 'plan';
  /** The task, call or memory this is about. */
  taskId: string;
  title: string;
  due: string | null;
}

export interface Message {
  seq: number;
  id: string;
  role: 'user' | 'assistant';
  text: string;
  images: string[];
  actions: Action[];
  model: string | null;
  /** Why the auto router picked this model. null when the user's own choice was used. */
  routeNote: string | null;
  status: MessageStatus;
  error: string | null;
  clientId: string | null;
  createdAt: number;
}

export type TaskSource = 'user' | 'lyra' | 'automation' | 'syllabus' | 'import';

export interface Task {
  id: string;
  title: string;
  note: string;
  /** ISO 8601, or null for "no date". */
  due: string | null;
  done: boolean;
  /** How it comes back once done. Empty for one-off tasks. */
  repeat: Repeat;
  doneAt: number | null;
  createdAt: number;
  /** Who made it, and where in a document it was read from, when that applies. */
  source: TaskSource;
  sourceRef: string | null;
  /** The space it belongs to. null means it shows everywhere. */
  spaceId: string | null;
}

export type Repeat = '' | 'daily' | 'weekdays' | 'weekly' | 'monthly';

export const REPEATS: readonly Repeat[] = ['', 'daily', 'weekdays', 'weekly', 'monthly'];

/** Something Lyra knows about the user. */
export type { Memory, MemoryKind, MemorySource } from './memory.ts';

/** A reminder that has gone off. */
export interface Nudge {
  id: string;
  title: string;
  body: string;
  createdAt: number;
}

/** The things Lyra does on her own schedule. */
export interface Routines {
  reminders: { on: boolean; lead: number };
  dailyCall: { on: boolean; time: string };
}

export const DEFAULT_ROUTINES: Routines = {
  reminders: { on: true, lead: 30 },
  dailyCall: { on: false, time: '08:00' },
};

export interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastSeen: number;
}

export type CallStatus = 'scheduled' | 'ringing' | 'answered' | 'declined' | 'missed' | 'cancelled';

/** Empty for an ordinary call, "daily" for the rundown, "focus" for the end of a lock-in. */
export type CallKind = '' | 'daily' | 'focus';

/** A call Lyra makes to the user. */
export interface Call {
  id: string;
  kind: CallKind;
  reason: string;
  /** When it should ring, in ms since 1970. */
  at: number;
  status: CallStatus;
  createdAt: number;
}

/** A call after the fact: when it was picked up and ended, and anything worth keeping about it. */
export interface CallRecord extends Call {
  /** True when the user phoned Lyra, false when Lyra rang them. */
  outgoing: boolean;
  startedAt: number | null;
  endedAt: number | null;
  /** Why it did not ring, if it was held back. */
  note: string;
  /** What the call was about, written on request. */
  summary: string;
}

/** One request to a model or a voice service, kept so spending can be explained. */
export interface UsageInput {
  kind: string;
  route?: Route | '';
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  usd?: number;
  ms?: number;
  ok?: boolean;
  /** True when the price is our estimate and not what the provider reported. */
  estimated?: boolean;
  /** Who asked: "chat", "call", "automation:<id>". */
  source?: string;
  at?: number;
}

export interface UsageSummary {
  month: string;
  spent: number;
  requests: number;
  failures: number;
  /** Requests whose price is an estimate, because the provider reported none. */
  estimatedRequests: number;
  byModel: { model: string; route: string; requests: number; inputTokens: number; outputTokens: number; usd: number }[];
  byKind: { kind: string; requests: number; usd: number }[];
  byDay: { day: string; requests: number; usd: number }[];
}

// --- plans that wait for a yes ---

export type StepTool = 'add_task' | 'update_task' | 'complete_task' | 'delete_task' | 'forget_memory';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'undone';
export type ProposalStatus = 'proposed' | 'running' | 'done' | 'failed' | 'cancelled' | 'declined' | 'undone' | 'expired';

export interface PublicStep {
  tool: StepTool;
  args: Record<string, unknown>;
  /** Plain words for the card: what this step does. */
  label: string;
  status: StepStatus;
  detail?: string;
  error?: string;
}

export interface Proposal {
  id: string;
  title: string;
  reason: string;
  steps: PublicStep[];
  needsApproval: boolean;
  status: ProposalStatus;
  source: 'lyra' | 'automation' | 'user';
  messageId: string | null;
  error: string | null;
  createdAt: number;
  decidedAt: number | null;
  finishedAt: number | null;
  expiresAt: number;
}
