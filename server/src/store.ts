import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
// SQLite that ships inside Node, so installing never needs a compiler.
import { DatabaseSync } from 'node:sqlite';
import { hashToken, newPairCode, newToken, normalizeCode, type Vault } from './crypto.ts';
import { Memories } from './memory.ts';
import { Automations } from './automations.ts';
import { Library } from './library.ts';
import { School } from './school.ts';
import { Calendar } from './calendar.ts';
import { Spaces, visibleIn, type Space } from './spaces.ts';
import { migrate, type MigrationResult } from './migrations.ts';
import { deadline, nextDue, wallIn } from './time.ts';
import {
  DEFAULT_ROUTINES, type Action, type Call, type CallRecord, type CallKind, type CallStatus, type Device, type Memory,
  type Message, type MessageStatus, type Nudge, type Repeat, type Route, type Routines, type Task, type TaskSource,
  type UsageInput, type UsageSummary,
} from './types.ts';

const PAIR_FAIL_LIMIT = 20;
const PAIR_FAIL_WINDOW_MS = 10 * 60 * 1000;
const PAIR_LOCK_MS = 5 * 60 * 1000;

/** Where to reach a closed app. The same shape browsers hand out. */
export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

interface MessageRow {
  seq: number; id: string; role: 'user' | 'assistant'; text: string; images: string; actions: string;
  model: string | null; route_note: string | null; status: MessageStatus; error: string | null; client_id: string | null; created_at: number;
}
interface TaskRow {
  id: string; title: string; note: string; due: string | null; done: number; created_at: number;
  repeat: Repeat; repeat_day: number | null; spawned_from: string | null; reminded: string | null; done_at: number | null;
  client_id: string | null; source: TaskSource; source_ref: string | null; space_id: string | null;
}
interface DeviceRow { id: string; name: string; created_at: number; last_seen: number }
interface CallRow {
  id: string; kind: CallKind; reason: string; at: number; status: CallStatus; created_at: number;
  started_at: number | null; ended_at: number | null; outgoing: number; note: string; summary: string;
}

const toMessage = (r: MessageRow): Message => ({
  seq: r.seq, id: r.id, role: r.role, text: r.text,
  images: JSON.parse(r.images) as string[], actions: JSON.parse(r.actions) as Action[],
  model: r.model, routeNote: r.route_note ?? null, status: r.status, error: r.error, clientId: r.client_id, createdAt: r.created_at,
});
const toTask = (r: TaskRow): Task => ({
  id: r.id, title: r.title, note: r.note, due: r.due, done: r.done === 1,
  repeat: r.repeat, doneAt: r.done_at, createdAt: r.created_at, source: r.source, sourceRef: r.source_ref, spaceId: r.space_id ?? null,
});
const toDevice = (r: DeviceRow): Device => ({
  id: r.id, name: r.name, createdAt: r.created_at, lastSeen: r.last_seen,
});

const toCall = (r: CallRow): Call => ({
  id: r.id, kind: r.kind, reason: r.reason, at: r.at, status: r.status, createdAt: r.created_at,
});
const toCallRecord = (r: CallRow): CallRecord => ({
  ...toCall(r), outgoing: r.outgoing === 1, startedAt: r.started_at, endedAt: r.ended_at, note: r.note, summary: r.summary,
});

export class Store {
  readonly db: DatabaseSync;
  /** What the database upgrade did when this server started. */
  readonly upgrade: MigrationResult;
  readonly memories: Memories;
  readonly spaces: Spaces;
  readonly automations: Automations;
  readonly library: Library;
  readonly school: School;
  readonly calendar: Calendar;
  private readonly vault: Vault;

  constructor(dataDir: string, vault: Vault) {
    mkdirSync(dataDir, { recursive: true });
    this.vault = vault;
    const file = path.join(dataDir, 'lyra.db');
    this.db = new DatabaseSync(file, { timeout: 5000 });
    this.db.exec('PRAGMA journal_mode = WAL');
    this.upgrade = migrate(this.db, { file });
    this.memories = new Memories(this.db);
    this.spaces = new Spaces(this.db);
    this.automations = new Automations(this.db);
    this.library = new Library(this.db, path.join(dataDir, 'vault'), (fn) => this.transaction(fn));
    this.school = new School(this.db, (fn) => this.transaction(fn));
    this.calendar = new Calendar(this.db, vault, (fn) => this.transaction(fn));
    this.memories.tidy();
    this.automations.tidy();
  }

  /** Call once when the server starts, never from a second process. */
  recoverInterrupted(): void {
    // Anything still "streaming" belongs to a process that no longer exists.
    this.db
      .prepare(`UPDATE messages SET status = 'error', error = 'Lyra got cut off. Tap retry.' WHERE status = 'streaming'`)
      .run();
  }

  close(): void {
    this.db.close();
  }

  /** Everything inside succeeds or nothing does. Not nestable: never call it from inside work passed to it. */
  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // --- settings ---

  getSetting<T>(name: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM settings WHERE name = ?').get(name) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : fallback;
  }

  setSetting(name: string, value: unknown): void {
    this.db
      .prepare('INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value')
      .run(name, JSON.stringify(value));
  }

  timeZone(): string {
    return this.getSetting('timeZone', 'UTC');
  }

  routines(): Routines {
    return {
      reminders: this.getSetting('reminders', DEFAULT_ROUTINES.reminders),
      dailyCall: this.getSetting('dailyCall', DEFAULT_ROUTINES.dailyCall),
    };
  }

  // --- pairing and devices ---

  createPairCode(ttlMs: number): { code: string; expiresAt: number } {
    this.db.prepare('DELETE FROM pair_codes WHERE expires_at < ?').run(Date.now());
    const code = newPairCode();
    const expiresAt = Date.now() + ttlMs;
    this.db.prepare('INSERT INTO pair_codes (code_hash, expires_at) VALUES (?, ?)').run(hashToken(normalizeCode(code)), expiresAt);
    return { code, expiresAt };
  }

  /**
   * Counts a wrong code. Past the limit, pairing pauses for a few minutes for everyone.
   * Codes are kept, so the owner is only ever delayed, and a stranger's guessing is
   * held to a few dozen tries an hour against a code of about a trillion.
   */
  noteFailedPair(now = Date.now()): void {
    const window = this.getSetting<{ since: number; count: number }>('pairFails', { since: now, count: 0 });
    const fresh = now - window.since > PAIR_FAIL_WINDOW_MS;
    const count = (fresh ? 0 : window.count) + 1;
    if (count >= PAIR_FAIL_LIMIT) {
      this.setSetting('pairLockedUntil', now + PAIR_LOCK_MS);
      this.setSetting('pairFails', { since: now, count: 0 });
      return;
    }
    this.setSetting('pairFails', { since: fresh ? now : window.since, count });
  }

  /** Milliseconds left on a pairing pause, or 0. */
  pairLockedFor(now = Date.now()): number {
    return Math.max(0, this.getSetting<number>('pairLockedUntil', 0) - now);
  }

  /** Uses up a code. Returns null if the code is wrong or expired. */
  pair(code: string, name: string): { device: Device; token: string } | null {
    return this.transaction(() => {
      const used = this.db
        .prepare('DELETE FROM pair_codes WHERE code_hash = ? AND expires_at >= ?')
        .run(hashToken(normalizeCode(code)), Date.now());
      if (used.changes === 0) return null;
      const token = newToken();
      const now = Date.now();
      const device: Device = { id: randomUUID(), name, createdAt: now, lastSeen: now };
      this.db
        .prepare('INSERT INTO devices (id, name, token_hash, created_at, last_seen) VALUES (?, ?, ?, ?, ?)')
        .run(device.id, device.name, hashToken(token), now, now);
      return { device, token };
    });
  }

  deviceForToken(token: string): Device | null {
    const row = this.db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(hashToken(token)) as DeviceRow | undefined;
    if (!row) return null;
    if (Date.now() - row.last_seen > 60_000) {
      this.db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), row.id);
    }
    return toDevice(row);
  }

  listDevices(): Device[] {
    return (this.db.prepare('SELECT * FROM devices ORDER BY created_at').all() as unknown as DeviceRow[]).map(toDevice);
  }

  removeDevice(id: string): boolean {
    this.db.prepare('DELETE FROM push_targets WHERE device_id = ?').run(id);
    return this.db.prepare('DELETE FROM devices WHERE id = ?').run(id).changes > 0;
  }

  // --- push ---

  setPushTarget(deviceId: string, target: PushTarget): void {
    this.transaction(() => {
      // A browser that was paired again keeps its subscription under the new device.
      this.db.prepare('DELETE FROM push_targets WHERE endpoint = ? OR device_id = ?').run(target.endpoint, deviceId);
      this.db
        .prepare('INSERT INTO push_targets (device_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)')
        .run(deviceId, target.endpoint, target.keys.p256dh, target.keys.auth);
    });
  }

  pushTargets(): PushTarget[] {
    const rows = this.db.prepare('SELECT endpoint, p256dh, auth FROM push_targets').all() as unknown as
      { endpoint: string; p256dh: string; auth: string }[];
    return rows.map((r) => ({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }));
  }

  removePushTarget(endpoint: string): void {
    this.db.prepare('DELETE FROM push_targets WHERE endpoint = ?').run(endpoint);
  }

  // --- API keys (write-only from the app's point of view) ---

  setKey(route: Route, key: string): void {
    const box = this.vault.seal(key);
    this.db
      .prepare(
        `INSERT INTO api_keys (route, ciphertext, iv, tag, last4, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(route) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv,
         tag = excluded.tag, last4 = excluded.last4, updated_at = excluded.updated_at`,
      )
      .run(route, box.ciphertext, box.iv, box.tag, key.slice(-4), Date.now());
  }

  getKey(route: Route): string | null {
    const row = this.db.prepare('SELECT ciphertext, iv, tag FROM api_keys WHERE route = ?').get(route) as
      | { ciphertext: Buffer; iv: Buffer; tag: Buffer }
      | undefined;
    if (!row) return null;
    try {
      const { plain, rotate } = this.vault.reopen(row);
      // Opened with the old SECRET_KEY: lock it again with the current one.
      if (rotate) this.setKey(route, plain);
      return plain;
    } catch {
      return null; // locked with a different SECRET_KEY: ask for it again
    }
  }

  deleteKey(route: Route): void {
    this.db.prepare('DELETE FROM api_keys WHERE route = ?').run(route);
  }

  keyStatus(): Record<Route, { last4: string } | null> {
    const rows = this.db.prepare('SELECT route, last4 FROM api_keys').all() as { route: Route; last4: string }[];
    const find = (route: Route) => {
      const row = rows.find((r) => r.route === route);
      return row && this.getKey(route) !== null ? { last4: row.last4 } : null;
    };
    return { mistral: find('mistral'), openrouter: find('openrouter') };
  }

  // --- messages ---

  addMessage(input: {
    role: 'user' | 'assistant'; text?: string; images?: string[]; model?: string | null;
    routeNote?: string | null; status?: MessageStatus; clientId?: string | null;
  }): Message {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO messages (id, role, text, images, model, route_note, status, client_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.role, input.text ?? '', JSON.stringify(input.images ?? []), input.model ?? null,
        input.routeNote ?? null, input.status ?? 'ok', input.clientId ?? null, Date.now());
    return this.getMessage(id)!;
  }

  getMessage(id: string): Message | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined;
    return row ? toMessage(row) : null;
  }

  messageByClientId(clientId: string): Message | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE client_id = ?').get(clientId) as MessageRow | undefined;
    return row ? toMessage(row) : null;
  }

  updateMessage(id: string, patch: Partial<Pick<Message, 'text' | 'actions' | 'status' | 'error'>>): Message | null {
    const current = this.getMessage(id);
    if (!current) return null;
    const next = { ...current, ...patch };
    this.db
      .prepare('UPDATE messages SET text = ?, actions = ?, status = ?, error = ? WHERE id = ?')
      .run(next.text, JSON.stringify(next.actions), next.status, next.error, id);
    return next;
  }

  deleteMessage(id: string): void {
    this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);
  }

  recentMessages(limit: number): Message[] {
    const rows = this.db.prepare('SELECT * FROM messages ORDER BY seq DESC LIMIT ?').all(limit) as unknown as MessageRow[];
    return rows.reverse().map(toMessage);
  }

  latestUserSeq(): number {
    const row = this.db.prepare(`SELECT MAX(seq) AS seq FROM messages WHERE role = 'user'`).get() as { seq: number | null };
    return row.seq ?? 0;
  }

  allMessages(): Message[] {
    return (this.db.prepare('SELECT * FROM messages ORDER BY seq').all() as unknown as MessageRow[]).map(toMessage);
  }

  /** Deletes the whole chat and returns the ids of the images that went with it. */
  clearChat(): string[] {
    return this.transaction(() => {
      const ids = (this.db.prepare('SELECT id FROM images').all() as { id: string }[]).map((r) => r.id);
      this.db.prepare('DELETE FROM messages').run();
      this.db.prepare('DELETE FROM images').run();
      return ids;
    });
  }

  // --- images ---

  addImage(mime: string): string {
    const id = randomUUID();
    this.db.prepare('INSERT INTO images (id, mime, created_at) VALUES (?, ?, ?)').run(id, mime, Date.now());
    return id;
  }

  imageMime(id: string): string | null {
    const row = this.db.prepare('SELECT mime FROM images WHERE id = ?').get(id) as { mime: string } | undefined;
    return row?.mime ?? null;
  }

  // --- spaces ---

  /** The space you are in, or null for "All". A space that was archived or deleted counts as All. */
  activeSpace(): string | null {
    const id = this.getSetting<string | null>('activeSpace', null);
    const space = id ? this.spaces.get(id) : null;
    return space && space.archivedAt === null ? space.id : null;
  }

  currentSpace(): Space | null {
    const id = this.activeSpace();
    return id ? this.spaces.get(id) : null;
  }

  /** Whether something in this space is in view right now (see visibleIn). */
  inScope(spaceId: string | null): boolean {
    return visibleIn(this.activeSpace(), this.spaces.list({ includeArchived: true }), spaceId);
  }

  // --- tasks ---

  listTasks(): Task[] {
    return (
      this.db.prepare('SELECT * FROM tasks ORDER BY done, due IS NULL, due, created_at').all() as unknown as TaskRow[]
    ).map(toTask);
  }

  getTask(id: string): Task | null {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
    return row ? toTask(row) : null;
  }

  private anchorDay(due: string): number {
    return wallIn(deadline(due, this.timeZone()), this.timeZone()).day;
  }

  addTask(input: {
    title: string; note?: string; due?: string | null; repeat?: Repeat;
    clientId?: string; source?: TaskSource; sourceRef?: string | null; spaceId?: string | null;
  }): Task {
    const id = randomUUID();
    const due = input.due ?? null;
    // Nothing can repeat without a date to repeat from.
    const repeat = due ? (input.repeat ?? '') : '';
    this.db
      .prepare(
        `INSERT INTO tasks (id, title, note, due, repeat, repeat_day, created_at, client_id, source, source_ref, space_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.title, input.note ?? '', due, repeat, due ? this.anchorDay(due) : null, Date.now(),
        input.clientId ?? null, input.source ?? 'user', input.sourceRef ?? null, input.spaceId ?? null);
    return this.getTask(id)!;
  }

  /** An open task with the same title and date. Lyra, automations and imports use this to avoid doubles. */
  openTwin(title: string, due: string | null): Task | null {
    const wanted = title.trim().toLowerCase();
    return this.listTasks().find((t) => !t.done && t.title.trim().toLowerCase() === wanted && t.due === due) ?? null;
  }

  /**
   * Adds a task unless the same request was already handled (same clientId) or,
   * when asked, an identical open task is already there.
   */
  addTaskOnce(
    input: Parameters<Store['addTask']>[0],
    options: { avoidTwin?: boolean } = {},
  ): { task: Task; fresh: boolean } {
    return this.transaction(() => {
      if (input.clientId) {
        const row = this.db.prepare('SELECT * FROM tasks WHERE client_id = ?').get(input.clientId) as TaskRow | undefined;
        if (row) return { task: toTask(row), fresh: false };
      }
      if (options.avoidTwin) {
        const twin = this.openTwin(input.title, input.due ?? null);
        if (twin) return { task: twin, fresh: false };
      }
      return { task: this.addTask(input), fresh: true };
    });
  }

  updateTask(id: string, patch: Partial<Pick<Task, 'title' | 'note' | 'due' | 'done' | 'repeat' | 'spaceId'>>): Task | null {
    return this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
      if (!row) return null;
      const current = toTask(row);
      const next = { ...current, ...patch };
      if (!next.due) next.repeat = '';
      const anchor = next.due && (next.due !== current.due || row.repeat_day === null) ? this.anchorDay(next.due) : row.repeat_day;
      const doneAt = next.done ? (current.done ? current.doneAt : Date.now()) : null;
      this.db
        .prepare('UPDATE tasks SET title = ?, note = ?, due = ?, done = ?, done_at = ?, repeat = ?, repeat_day = ?, space_id = ? WHERE id = ?')
        .run(next.title, next.note, next.due, next.done ? 1 : 0, doneAt, next.repeat, anchor, next.spaceId, id);

      if (!current.done && next.done && next.repeat && next.due && !this.followUp(id)) {
        const due = nextDue(next.due, next.repeat, this.timeZone(), anchor ?? 1);
        this.db
          .prepare(
            `INSERT INTO tasks (id, title, note, due, repeat, repeat_day, spawned_from, created_at, space_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(randomUUID(), next.title, next.note, due, next.repeat, anchor, id, Date.now(), next.spaceId);
      }
      // Un-ticking takes back the next one it made.
      if (current.done && !next.done) this.db.prepare('DELETE FROM tasks WHERE spawned_from = ? AND done = 0').run(id);
      return this.getTask(id);
    });
  }

  /** The next occurrence created when a repeating task was ticked off. */
  followUp(id: string): Task | null {
    const row = this.db.prepare('SELECT * FROM tasks WHERE spawned_from = ?').get(id) as TaskRow | undefined;
    return row ? toTask(row) : null;
  }

  deleteTask(id: string): boolean {
    return this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id).changes > 0;
  }

  /** Every column of a task as stored, so a deleted one can be put back exactly. */
  taskSnapshot(id: string): Record<string, unknown> | null {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    return row ? { ...row } : null;
  }

  restoreTaskSnapshot(row: Record<string, unknown>): void {
    const columns = Object.keys(row);
    this.db
      .prepare(`INSERT OR REPLACE INTO tasks (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
      .run(...(Object.values(row) as (string | number | null)[]));
  }

  /** Open dated tasks that have not had a reminder for their current date. */
  awaitingReminder(): Task[] {
    return (
      this.db
        .prepare('SELECT * FROM tasks WHERE done = 0 AND due IS NOT NULL AND (reminded IS NULL OR reminded != due)')
        .all() as unknown as TaskRow[]
    ).map(toTask);
  }

  markReminded(task: Task): void {
    this.db.prepare('UPDATE tasks SET reminded = ? WHERE id = ?').run(task.due, task.id);
  }

  addNudge(title: string, body: string, now = Date.now()): Nudge {
    const nudge = { id: randomUUID(), title, body, createdAt: now };
    this.db.prepare('DELETE FROM nudges WHERE created_at < ?').run(now - 7 * 86_400_000);
    this.db.prepare('INSERT INTO nudges (id, title, body, created_at) VALUES (?, ?, ?, ?)').run(nudge.id, title, body, now);
    return nudge;
  }

  nudgesSince(since: number): Nudge[] {
    const rows = this.db
      .prepare('SELECT id, title, body, created_at AS createdAt FROM nudges WHERE created_at >= ? ORDER BY created_at DESC LIMIT 10')
      .all(since);
    return rows.map((r) => ({ ...r })) as unknown as Nudge[];
  }

  // --- memories ---

  listMemories(): Memory[] {
    return this.memories.list();
  }

  forgetMemory(id: string): Memory | null {
    return this.memories.forget(id);
  }

  restoreMemory(id: string): boolean {
    return this.memories.restore(id);
  }

  /** Gone for good. Used when the user removes it themselves. */
  deleteMemory(id: string): boolean {
    return this.memories.delete(id);
  }

  // --- calls ---

  addCall(reason: string, at: number, kind: CallKind = ''): Call {
    const id = randomUUID();
    this.db
      .prepare(`INSERT INTO calls (id, kind, reason, at, status, created_at) VALUES (?, ?, ?, ?, 'scheduled', ?)`)
      .run(id, kind, reason, at, Date.now());
    return this.getCall(id)!;
  }

  getCall(id: string): Call | null {
    const row = this.db.prepare('SELECT * FROM calls WHERE id = ?').get(id) as CallRow | undefined;
    return row ? toCall(row) : null;
  }

  /** Calls in a given state, soonest first. */
  callsWith(status: CallStatus): Call[] {
    return (this.db.prepare('SELECT * FROM calls WHERE status = ? ORDER BY at, created_at').all(status) as unknown as CallRow[])
      .map(toCall);
  }

  /** Moves a call on, but only from the state the caller expects. Null if it had already moved. */
  moveCall(id: string, from: CallStatus, to: CallStatus): Call | null {
    const changed = this.db.prepare('UPDATE calls SET status = ? WHERE id = ? AND status = ?').run(to, id, from).changes;
    return changed ? this.getCall(id) : null;
  }

  // --- call history ---

  /** A call the user placed to Lyra. It is in the history from the moment it starts. */
  startOutgoingCall(now = Date.now()): CallRecord {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO calls (id, kind, reason, at, status, created_at, started_at, outgoing)
         VALUES (?, '', '', ?, 'answered', ?, ?, 1)`,
      )
      .run(id, now, now, now);
    return this.callRecord(id)!;
  }

  callRecord(id: string): CallRecord | null {
    const row = this.db.prepare('SELECT * FROM calls WHERE id = ?').get(id) as CallRow | undefined;
    return row ? toCallRecord(row) : null;
  }

  /** Records that a call was picked up. */
  markCallStarted(id: string, now = Date.now()): void {
    this.db.prepare('UPDATE calls SET started_at = ? WHERE id = ? AND started_at IS NULL').run(now, id);
  }

  /** Records the end of a call that was picked up. Null if it was not one, or already ended. */
  endCall(id: string, now = Date.now()): CallRecord | null {
    const changed = this.db
      .prepare(`UPDATE calls SET ended_at = ? WHERE id = ? AND status = 'answered' AND started_at IS NOT NULL AND ended_at IS NULL`)
      .run(now, id).changes;
    return changed ? this.callRecord(id) : null;
  }

  setCallNote(id: string, note: string): void {
    this.db.prepare('UPDATE calls SET note = ? WHERE id = ?').run(note, id);
  }

  setCallSummary(id: string, summary: string): CallRecord | null {
    this.db.prepare('UPDATE calls SET summary = ? WHERE id = ?').run(summary, id);
    return this.callRecord(id);
  }

  /** Calls that are over, newest first. Ones still waiting or ringing are not history. */
  callHistory(limit = 60): CallRecord[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM calls WHERE status IN ('answered', 'declined', 'missed')
           ORDER BY COALESCE(started_at, at) DESC, created_at DESC LIMIT ?`,
        )
        .all(limit) as unknown as CallRow[]
    ).map(toCallRecord);
  }

  /** Removes one finished call from the history. The chat messages from it stay. */
  deleteCallRecord(id: string): boolean {
    return this.db.prepare(`DELETE FROM calls WHERE id = ? AND status IN ('answered', 'declined', 'missed')`).run(id).changes > 0;
  }

  clearCallHistory(): number {
    return Number(this.db.prepare(`DELETE FROM calls WHERE status IN ('answered', 'declined', 'missed')`).run().changes);
  }

  /** What was said between two moments, oldest first. */
  messagesBetween(from: number, to: number, limit = 200): Message[] {
    return (
      this.db
        .prepare(`SELECT * FROM messages WHERE created_at >= ? AND created_at <= ? ORDER BY seq LIMIT ?`)
        .all(from, to, limit) as unknown as MessageRow[]
    ).map(toMessage);
  }

  // --- spend and usage ---

  /** Notes one request and adds its cost to the month. Free requests are kept too, for the counts. */
  recordUsage(u: UsageInput): void {
    const at = u.at ?? Date.now();
    this.db
      .prepare(
        `INSERT INTO usage (at, kind, route, model, input_tokens, output_tokens, usd, ms, ok, estimated, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(at, u.kind, u.route ?? '', u.model ?? '', u.inputTokens ?? 0, u.outputTokens ?? 0, u.usd ?? 0,
        u.ms ?? 0, u.ok === false ? 0 : 1, u.estimated ? 1 : 0, u.source ?? '');
    if (u.usd) this.addSpend(u.usd, new Date(at).toISOString().slice(0, 7));
  }

  /** How many requests were made since a moment, failed ones included. */
  requestsSince(since: number, kind?: string): number {
    const row = (kind
      ? this.db.prepare('SELECT COUNT(*) AS n FROM usage WHERE at >= ? AND kind = ?').get(since, kind)
      : this.db.prepare('SELECT COUNT(*) AS n FROM usage WHERE at >= ?').get(since)) as { n: number };
    return row.n;
  }

  /** Models that failed this many times in a row, most recent first. Used to route around outages. */
  recentFailures(model: string, since: number): { failures: number; lastOk: number | null } {
    const rows = this.db
      .prepare(`SELECT ok, at FROM usage WHERE model = ? AND kind = 'chat' AND at >= ? ORDER BY id DESC LIMIT 20`)
      .all(model, since) as { ok: number; at: number }[];
    let failures = 0;
    for (const row of rows) {
      if (row.ok) break;
      failures++;
    }
    return { failures, lastOk: rows.find((r) => r.ok)?.at ?? null };
  }

  usageSummary(month = currentMonth()): UsageSummary {
    const [year = 1970, mon = 1] = month.split('-').map(Number);
    const start = Date.UTC(year, mon - 1, 1);
    const end = Date.UTC(year, mon, 1);
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) AS requests, COALESCE(SUM(1 - ok), 0) AS failures, COALESCE(SUM(estimated), 0) AS estimated
         FROM usage WHERE at >= ? AND at < ?`,
      )
      .get(start, end) as { requests: number; failures: number; estimated: number };
    const byModel = this.db
      .prepare(
        `SELECT model, route, COUNT(*) AS requests, SUM(input_tokens) AS inputTokens, SUM(output_tokens) AS outputTokens, SUM(usd) AS usd
         FROM usage WHERE at >= ? AND at < ? AND model != '' GROUP BY model, route ORDER BY usd DESC, requests DESC`,
      )
      .all(start, end) as unknown as UsageSummary['byModel'];
    const byKind = this.db
      .prepare('SELECT kind, COUNT(*) AS requests, SUM(usd) AS usd FROM usage WHERE at >= ? AND at < ? GROUP BY kind ORDER BY usd DESC')
      .all(start, end) as unknown as UsageSummary['byKind'];
    const byDay = this.db
      .prepare(
        `SELECT strftime('%Y-%m-%d', at / 1000, 'unixepoch') AS day, COUNT(*) AS requests, SUM(usd) AS usd
         FROM usage WHERE at >= ? AND at < ? GROUP BY day ORDER BY day`,
      )
      .all(start, end) as unknown as UsageSummary['byDay'];
    const plain = <T extends object>(rows: T[]) => rows.map((r) => ({ ...r }));
    return {
      month, spent: this.spent(month), requests: totals.requests, failures: totals.failures,
      estimatedRequests: totals.estimated, byModel: plain(byModel), byKind: plain(byKind), byDay: plain(byDay),
    };
  }

  addSpend(usd: number, month = currentMonth()): void {
    this.db
      .prepare('INSERT INTO spend (month, usd) VALUES (?, ?) ON CONFLICT(month) DO UPDATE SET usd = usd + excluded.usd')
      .run(month, usd);
  }

  spent(month = currentMonth()): number {
    const row = this.db.prepare('SELECT usd FROM spend WHERE month = ?').get(month) as { usd: number } | undefined;
    return row?.usd ?? 0;
  }
}

export const currentMonth = (): string => new Date().toISOString().slice(0, 7);
