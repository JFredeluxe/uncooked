import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
// SQLite that ships inside Node, so installing never needs a compiler.
import { DatabaseSync } from 'node:sqlite';
import { hashToken, newPairCode, newToken, normalizeCode, type Vault } from './crypto.ts';
import type { Action, Call, CallStatus, Device, Message, MessageStatus, Route, Task } from './types.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pair_codes (code_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS api_keys (
  route TEXT PRIMARY KEY, ciphertext BLOB NOT NULL, iv BLOB NOT NULL, tag BLOB NOT NULL,
  last4 TEXT NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, role TEXT NOT NULL,
  text TEXT NOT NULL, images TEXT NOT NULL DEFAULT '[]', actions TEXT NOT NULL DEFAULT '[]',
  model TEXT, status TEXT NOT NULL, error TEXT, client_id TEXT UNIQUE, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, mime TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', due TEXT,
  done INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS spend (month TEXT PRIMARY KEY, usd REAL NOT NULL);
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY, reason TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS push_targets (
  device_id TEXT PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL
);
`;

/** Where to reach a closed app. The same shape browsers hand out. */
export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

interface MessageRow {
  seq: number; id: string; role: 'user' | 'assistant'; text: string; images: string; actions: string;
  model: string | null; status: MessageStatus; error: string | null; client_id: string | null; created_at: number;
}
interface TaskRow { id: string; title: string; note: string; due: string | null; done: number; created_at: number }
interface DeviceRow { id: string; name: string; created_at: number; last_seen: number }
interface CallRow { id: string; reason: string; at: number; status: CallStatus; created_at: number }

const toMessage = (r: MessageRow): Message => ({
  seq: r.seq, id: r.id, role: r.role, text: r.text,
  images: JSON.parse(r.images) as string[], actions: JSON.parse(r.actions) as Action[],
  model: r.model, status: r.status, error: r.error, clientId: r.client_id, createdAt: r.created_at,
});
const toTask = (r: TaskRow): Task => ({
  id: r.id, title: r.title, note: r.note, due: r.due, done: r.done === 1, createdAt: r.created_at,
});
const toDevice = (r: DeviceRow): Device => ({
  id: r.id, name: r.name, createdAt: r.created_at, lastSeen: r.last_seen,
});

const toCall = (r: CallRow): Call => ({ id: r.id, reason: r.reason, at: r.at, status: r.status, createdAt: r.created_at });

export class Store {
  readonly db: DatabaseSync;
  private readonly vault: Vault;

  constructor(dataDir: string, vault: Vault) {
    mkdirSync(dataDir, { recursive: true });
    this.vault = vault;
    this.db = new DatabaseSync(path.join(dataDir, 'lyra.db'), { timeout: 5000 });
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec(SCHEMA);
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

  private transaction<T>(work: () => T): T {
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

  // --- pairing and devices ---

  createPairCode(ttlMs: number): { code: string; expiresAt: number } {
    this.db.prepare('DELETE FROM pair_codes WHERE expires_at < ?').run(Date.now());
    const code = newPairCode();
    const expiresAt = Date.now() + ttlMs;
    this.db.prepare('INSERT INTO pair_codes (code_hash, expires_at) VALUES (?, ?)').run(hashToken(normalizeCode(code)), expiresAt);
    return { code, expiresAt };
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
    return row ? this.vault.open(row) : null;
  }

  deleteKey(route: Route): void {
    this.db.prepare('DELETE FROM api_keys WHERE route = ?').run(route);
  }

  keyStatus(): Record<Route, { last4: string } | null> {
    const rows = this.db.prepare('SELECT route, last4 FROM api_keys').all() as { route: Route; last4: string }[];
    const find = (route: Route) => {
      const row = rows.find((r) => r.route === route);
      return row ? { last4: row.last4 } : null;
    };
    return { mistral: find('mistral'), openrouter: find('openrouter') };
  }

  // --- messages ---

  addMessage(input: {
    role: 'user' | 'assistant'; text?: string; images?: string[]; model?: string | null;
    status?: MessageStatus; clientId?: string | null;
  }): Message {
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO messages (id, role, text, images, model, status, client_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.role, input.text ?? '', JSON.stringify(input.images ?? []), input.model ?? null,
        input.status ?? 'ok', input.clientId ?? null, Date.now());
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

  addTask(input: { title: string; note?: string; due?: string | null }): Task {
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO tasks (id, title, note, due, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, input.title, input.note ?? '', input.due ?? null, Date.now());
    return this.getTask(id)!;
  }

  updateTask(id: string, patch: Partial<Pick<Task, 'title' | 'note' | 'due' | 'done'>>): Task | null {
    const current = this.getTask(id);
    if (!current) return null;
    const next = { ...current, ...patch };
    this.db
      .prepare('UPDATE tasks SET title = ?, note = ?, due = ?, done = ? WHERE id = ?')
      .run(next.title, next.note, next.due, next.done ? 1 : 0, id);
    return next;
  }

  deleteTask(id: string): boolean {
    return this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id).changes > 0;
  }

  // --- calls ---

  addCall(reason: string, at: number): Call {
    const id = randomUUID();
    this.db
      .prepare(`INSERT INTO calls (id, reason, at, status, created_at) VALUES (?, ?, ?, 'scheduled', ?)`)
      .run(id, reason, at, Date.now());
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

  // --- spend ---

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
