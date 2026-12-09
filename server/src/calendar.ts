// Calendar feeds the owner has added, and the events read from them. A feed link is
// kept sealed, the way API keys are: a "secret address" from a calendar app is as good
// as a password for that calendar, so it is never sent back to a device.
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Vault } from './crypto.ts';
import type { CalEvent } from './ics.ts';

export interface CalendarSource {
  id: string;
  name: string;
  kind: 'url' | 'file' | 'google';
  /** Only the site the link points to, never the link itself. For Google: the account's address. */
  host: string;
  lastSync: number | null;
  lastError: string;
  eventCount: number;
  skipped: number;
  partial: number;
  createdAt: number;
}

export interface StoredEvent extends CalEvent {
  id: number;
  sourceId: string;
  source: string;
}

export class CalendarError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const MAX_SOURCES = 12;

export const SourceInput = z.object({
  name: z.string().trim().min(1, 'Give it a name.').max(60),
  url: z.string().trim().min(8, 'Paste the calendar link.').max(2000),
});

interface SourceRow {
  id: string; name: string; kind: 'url' | 'file' | 'google'; host: string; last_sync: number | null; last_error: string;
  event_count: number; skipped: number; partial: number; created_at: number;
}
interface EventRow {
  id: number; source_id: string; uid: string; title: string; start: number; end: number | null; all_day: number;
  location: string; notes: string; source: string;
}

const toSource = (r: SourceRow): CalendarSource => ({
  id: r.id, name: r.name, kind: r.kind, host: r.host, lastSync: r.last_sync, lastError: r.last_error,
  eventCount: r.event_count, skipped: r.skipped, partial: r.partial, createdAt: r.created_at,
});
const toEvent = (r: EventRow): StoredEvent => ({
  id: r.id, sourceId: r.source_id, source: r.source, uid: r.uid, title: r.title, start: r.start, end: r.end,
  allDay: r.all_day === 1, location: r.location, notes: r.notes,
});

export class Calendar {
  constructor(
    private readonly db: DatabaseSync,
    private readonly vault: Vault,
    private readonly transaction: <T>(fn: () => T) => T,
  ) {}

  sources(): CalendarSource[] {
    return (this.db.prepare('SELECT * FROM calendar_sources ORDER BY created_at, name').all() as unknown as SourceRow[]).map(toSource);
  }

  source(id: string): CalendarSource | null {
    const row = this.db.prepare('SELECT * FROM calendar_sources WHERE id = ?').get(id) as SourceRow | undefined;
    return row ? toSource(row) : null;
  }

  /** Adds a source. What it needs to be read again (a link, or Google's refresh token) is sealed; a file has none. */
  add(input: { name: string; kind: 'url' | 'file' | 'google'; url?: string; secret?: string; host?: string }): CalendarSource {
    if (this.sources().length >= MAX_SOURCES) throw new CalendarError(`That's ${MAX_SOURCES} calendars already. Remove one first.`, 409);
    const id = randomUUID();
    const sealed = input.secret ?? input.url;
    const box = sealed ? this.vault.seal(sealed) : null;
    this.db
      .prepare(
        `INSERT INTO calendar_sources (id, name, kind, ciphertext, iv, tag, host, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.name, input.kind, box?.ciphertext ?? null, box?.iv ?? null, box?.tag ?? null, input.host ?? '', Date.now());
    return this.source(id)!;
  }

  rename(id: string, name: string): CalendarSource | null {
    this.db.prepare('UPDATE calendar_sources SET name = ? WHERE id = ?').run(name, id);
    return this.source(id);
  }

  /** Seals a new secret for a source, such as a fresh Google sign-in. */
  reseal(id: string, secret: string): void {
    const box = this.vault.seal(secret);
    this.db.prepare('UPDATE calendar_sources SET ciphertext = ?, iv = ?, tag = ?, last_error = ? WHERE id = ?').run(box.ciphertext, box.iv, box.tag, '', id);
  }

  /** The source whose host is this (for Google, the account's address), if there is one of that kind. */
  byHost(kind: 'url' | 'file' | 'google', host: string): CalendarSource | null {
    const row = this.db.prepare('SELECT * FROM calendar_sources WHERE kind = ? AND host = ?').get(kind, host) as SourceRow | undefined;
    return row ? toSource(row) : null;
  }

  /** The saved link (or Google refresh token), for syncing. Null for a file, or when the secret key changed. */
  link(id: string): string | null {
    const row = this.db.prepare('SELECT ciphertext, iv, tag FROM calendar_sources WHERE id = ?').get(id) as
      | { ciphertext: Buffer | null; iv: Buffer | null; tag: Buffer | null }
      | undefined;
    if (!row?.ciphertext || !row.iv || !row.tag) return null;
    try {
      return this.vault.open({ ciphertext: row.ciphertext, iv: row.iv, tag: row.tag });
    } catch {
      return null;
    }
  }

  remove(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM calendar_sources WHERE id = ?').run(id).changes) > 0;
  }

  /** Replaces what a source had with what it has now. Untouched if nothing changed. */
  replaceEvents(id: string, events: CalEvent[], info: { skipped: number; partial: number }, now = Date.now()): { changed: boolean } {
    const digest = createHash('sha256').update(JSON.stringify(events)).digest('hex');
    return this.transaction(() => {
      const before = this.db.prepare('SELECT digest FROM calendar_sources WHERE id = ?').get(id) as { digest: string } | undefined;
      if (!before) throw new CalendarError('No such calendar.', 404);
      const changed = before.digest !== digest;
      if (changed) {
        this.db.prepare('DELETE FROM calendar_events WHERE source_id = ?').run(id);
        const insert = this.db.prepare(
          `INSERT INTO calendar_events (source_id, uid, title, start, end, all_day, location, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const e of events) insert.run(id, e.uid, e.title, e.start, e.end, e.allDay ? 1 : 0, e.location, e.notes);
      }
      this.db
        .prepare('UPDATE calendar_sources SET digest = ?, last_sync = ?, last_error = ?, event_count = ?, skipped = ?, partial = ? WHERE id = ?')
        .run(digest, now, '', events.length, info.skipped, info.partial, id);
      return { changed };
    });
  }

  /** A failed sync keeps the events it had, and says why it failed. */
  fail(id: string, message: string, now = Date.now()): void {
    this.db.prepare('UPDATE calendar_sources SET last_error = ?, last_sync = ? WHERE id = ?').run(message.slice(0, 200), now, id);
  }

  /**
   * Events that are on, or start, between two moments. An end is the first moment after the event,
   * so an all-day event ends where the next day begins and must not show up on that day too.
   */
  between(from: number, to: number, limit = 200): StoredEvent[] {
    return (
      this.db
        .prepare(
          `SELECT e.*, s.name AS source FROM calendar_events e JOIN calendar_sources s ON s.id = e.source_id
           WHERE (COALESCE(e.end, e.start) > ? OR e.start >= ?) AND e.start <= ? ORDER BY e.start, e.title LIMIT ?`,
        )
        .all(from, from, to, limit) as unknown as EventRow[]
    ).map(toEvent);
  }
}
