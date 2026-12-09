// The server is the source of truth for these shapes. Types only, no runtime import.
export type {
  Action, Call, Device, GroupName, Memory, Message, Model, ModelGroup, Proposal, Repeat, Route, Routines, Task,
} from '../../server/src/types.ts';
import type { Call, Device, Memory, Message, ModelGroup, Proposal, Route, Routines, Task } from '../../server/src/types.ts';
import type { CookedSettings } from '../../server/src/cooked.ts';
import type { Space } from '../../server/src/spaces.ts';

export type { Space, SpaceTemplate } from '../../server/src/spaces.ts';
export type {
  AutoAction, Automation, AutomationInput, Condition, Quiet, Run as AutomationRun, Trigger,
} from '../../server/src/automations.ts';

export type { CookedSettings, Meter } from '../../server/src/cooked.ts';

export type Keys = Record<Route, { last4: string } | null>;
export type Logos = Record<Route, string | null>;

export interface Spend {
  spent: number;
  cap: number | null;
  /** Left under the cap, or null with no cap. */
  remaining?: number | null;
  /** warn from 80% of the cap, over at the cap. */
  level?: 'ok' | 'warn' | 'over';
}

export interface Snapshot {
  device: Device;
  messages: Message[];
  tasks: Task[];
  keys: Keys;
  spend: Spend;
  busy: boolean;
  logos: Logos;
  ringing: Call | null;
  upcomingCalls: Call[];
  /** The server's public key for call notifications. */
  pushKey: string;
  memories: Memory[];
  /** Notes Lyra wants to keep, waiting for a yes. */
  pendingMemories: Memory[];
  autoMemory: 'on' | 'ask' | 'off';
  /** Plans Lyra made, newest first: waiting for a yes, running, or finished. */
  proposals: Proposal[];
  routines: Routines;
  /** How the Cooked Meter is set up. */
  cooked: CookedSettings;
  /** Every space, archived ones last-seen included. */
  spaces: Space[];
  /** The space you are in, or null for All. */
  activeSpace: string | null;
}

export interface Catalog {
  groups: ModelGroup[];
  selected: string | null;
  errors: Partial<Record<Route, string>>;
  custom: { route: Route; id: string }[];
  /** Auto model picking: off unless the owner turned it on. */
  router?: { mode: 'manual' | 'auto'; pool: string[] };
}

export type ServerEvent =
  | { type: 'message'; message: Message }
  | { type: 'message_removed'; id: string }
  | { type: 'cleared' }
  | { type: 'busy'; busy: boolean }
  | { type: 'tasks'; tasks: Task[] }
  | { type: 'spend'; spent: number; cap?: number | null; remaining?: number | null; level?: 'ok' | 'warn' | 'over' }
  | { type: 'keys'; keys: Keys }
  | { type: 'models' }
  | { type: 'devices' }
  | { type: 'automations' }
  | { type: 'vault' }
  | { type: 'school' }
  | { type: 'calendar' }
  | { type: 'call'; call: Call; upcoming: Call[] }
  | { type: 'calls'; upcoming: Call[] }
  | { type: 'memories'; memories: Memory[]; pending?: Memory[] }
  | { type: 'proposal'; proposal: Proposal }
  | { type: 'cooked'; cooked: CookedSettings }
  | { type: 'spaces'; spaces: Space[]; activeSpace: string | null }
  | { type: 'routines'; routines: Routines };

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
