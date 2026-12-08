// The server is the source of truth for these shapes. Types only, no runtime import.
export type {
  Action, Device, GroupName, Message, Model, ModelGroup, Route, Task,
} from '../../server/src/types.ts';
import type { Device, Message, ModelGroup, Route, Task } from '../../server/src/types.ts';

export type Keys = Record<Route, { last4: string } | null>;
export type Logos = Record<Route, string | null>;

export interface Spend {
  spent: number;
  cap: number | null;
}

export interface Snapshot {
  device: Device;
  messages: Message[];
  tasks: Task[];
  keys: Keys;
  spend: Spend;
  busy: boolean;
  logos: Logos;
}

export interface Catalog {
  groups: ModelGroup[];
  selected: string | null;
  errors: Partial<Record<Route, string>>;
  custom: { route: Route; id: string }[];
}

export type ServerEvent =
  | { type: 'message'; message: Message }
  | { type: 'message_removed'; id: string }
  | { type: 'cleared' }
  | { type: 'busy'; busy: boolean }
  | { type: 'tasks'; tasks: Task[] }
  | { type: 'spend'; spent: number; cap?: number | null }
  | { type: 'keys'; keys: Keys }
  | { type: 'models' }
  | { type: 'devices' };

export interface Photo {
  /** Set once the server has the file. */
  id: string | null;
  blob: Blob;
  preview: string;
}

/** A text that is on its way to the server. */
export interface Pending {
  clientId: string;
  text: string;
  photos: Photo[];
  createdAt: number;
  failed: string | null;
}
