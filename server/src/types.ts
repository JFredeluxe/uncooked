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
  custom?: boolean;
}

export interface ModelGroup {
  name: GroupName;
  models: Model[];
}

export type MessageStatus = 'ok' | 'streaming' | 'stopped' | 'error';

export interface Action {
  type: 'task_added' | 'task_updated' | 'task_done' | 'call_scheduled';
  /** The task, or for call_scheduled the call. */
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
  status: MessageStatus;
  error: string | null;
  clientId: string | null;
  createdAt: number;
}

export interface Task {
  id: string;
  title: string;
  note: string;
  /** ISO 8601, or null for "no date". */
  due: string | null;
  done: boolean;
  createdAt: number;
}

export interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastSeen: number;
}

export type CallStatus = 'scheduled' | 'ringing' | 'answered' | 'declined' | 'missed' | 'cancelled';

/** A call Lyra makes to the user. */
export interface Call {
  id: string;
  reason: string;
  /** When it should ring, in ms since 1970. */
  at: number;
  status: CallStatus;
  createdAt: number;
}
