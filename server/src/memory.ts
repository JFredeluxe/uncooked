// What Lyra remembers about you. Every note says where it came from, can be searched,
// edited, expired or forgotten, and warns when it seems to disagree with another one.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const MEMORY_KINDS = ['long', 'temporary', 'preference', 'project'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type MemorySource = 'user' | 'lyra' | 'import';
export const MAX_MEMORIES = 500;
export const TEMPORARY_DAYS = 7;
const DAY = 86_400_000;
const FORGET_UNDO_DAYS = 30;

export interface Memory {
  id: string;
  text: string;
  /** long: lasts. temporary: expires. preference: how they like things. project: about one piece of work. */
  kind: MemoryKind;
  category: string;
  /** Who made it: they typed it, Lyra noticed it in a chat, or it came from an import. */
  source: MemorySource;
  /** The message (or file) it was learned from, when there is one. */
  sourceRef: string | null;
  createdAt: number;
  updatedAt: number;
  expiresAt: number | null;
  pinned: boolean;
  /** Waiting for a yes, because automatic memory is set to ask first. */
  pending: boolean;
  /** The space it belongs to. null means it applies everywhere. */
  spaceId: string | null;
}

interface Row {
  id: string; text: string; kind: MemoryKind; category: string; source: MemorySource; source_ref: string | null;
  created_at: number; updated_at: number | null; expires_at: number | null; pinned: number; pending: number;
  space_id: string | null;
}

const toMemory = (r: Row): Memory => ({
  id: r.id, text: r.text, kind: r.kind, category: r.category, source: r.source, sourceRef: r.source_ref,
  createdAt: r.created_at, updatedAt: r.updated_at ?? r.created_at, expiresAt: r.expires_at,
  pinned: r.pinned === 1, pending: r.pending === 1, spaceId: r.space_id ?? null,
});

export interface NewMemory {
  text: string;
  kind?: MemoryKind;
  category?: string;
  source?: MemorySource;
  sourceRef?: string | null;
  /** For temporary notes. Defaults to a week. */
  expiresInDays?: number;
  pinned?: boolean;
  /** Waits for a yes before Lyra uses it. */
  pending?: boolean;
  /** Which space it belongs to. Leave empty for "everywhere". */
  spaceId?: string | null;
}

export type AddOutcome =
  | { status: 'saved'; memory: Memory; similar: Memory[] }
  | { status: 'duplicate'; memory: Memory }
  /** Held back because it looks like it disagrees with something already saved. */
  | { status: 'conflict'; similar: Memory[] }
  | { status: 'full' };

const STOP = new Set(
  'the and for are but not you your his her its our their with that this have has had was were will would can could should from into about they them she him who what when where why how also than then just very really only some any all one has did does done get got been being out off over under again more most such own same too'.split(' '),
);

/** The words that carry the meaning, lowercased, for judging whether two notes are about the same thing. */
export const contentWords = (text: string): string[] =>
  [...new Set((text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)))];

const jaccard = (a: string[], b: string[]): number => {
  if (a.length === 0 || b.length === 0) return 0;
  const inB = new Set(b);
  const shared = a.filter((w) => inB.has(w)).length;
  return shared / (a.length + b.length - shared);
};

/** An FTS5 query that matches any of the words, so a loose question still finds the note. */
export function ftsQuery(text: string): string | null {
  const words = contentWords(text).slice(0, 12);
  return words.length ? words.map((w) => `"${w.replace(/"/g, '')}"*`).join(' OR ') : null;
}

export class Memories {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private live(now: number): string {
    return `forgotten_at IS NULL AND pending = 0 AND (expires_at IS NULL OR expires_at > ${Math.trunc(now)})`;
  }

  /** What Lyra uses: everything saved, not expired, not waiting for a yes. */
  list(options: { kind?: MemoryKind; category?: string; now?: number } = {}): Memory[] {
    const rows = this.db
      .prepare(`SELECT * FROM memories WHERE ${this.live(options.now ?? Date.now())} ORDER BY pinned DESC, created_at, rowid`)
      .all() as unknown as Row[];
    return rows
      .map(toMemory)
      .filter((m) => (!options.kind || m.kind === options.kind) && (!options.category || m.category === options.category));
  }

  pendingList(): Memory[] {
    return (
      this.db.prepare('SELECT * FROM memories WHERE forgotten_at IS NULL AND pending = 1 ORDER BY created_at').all() as unknown as Row[]
    ).map(toMemory);
  }

  get(id: string): Memory | null {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id) as unknown as Row | undefined;
    return row ? toMemory(row) : null;
  }

  categories(): string[] {
    return (
      this.db
        .prepare(`SELECT DISTINCT category FROM memories WHERE category != '' AND forgotten_at IS NULL ORDER BY category`)
        .all() as { category: string }[]
    ).map((r) => r.category);
  }

  /** Best matches first. Searches the words and the category. */
  search(query: string, limit = 10, now = Date.now()): Memory[] {
    const match = ftsQuery(query);
    if (!match) return [];
    const rows = this.db
      .prepare(
        `SELECT m.* FROM memories_fts f JOIN memories m ON m.id = f.id
         WHERE memories_fts MATCH ? AND m.forgotten_at IS NULL AND m.pending = 0
           AND (m.expires_at IS NULL OR m.expires_at > ?)
         ORDER BY bm25(memories_fts) LIMIT ?`,
      )
      .all(match, now, limit) as unknown as Row[];
    return rows.map(toMemory);
  }

  /** Saved notes that look like they are about the same thing as this text. */
  similarTo(text: string, excludeId?: string, now = Date.now()): Memory[] {
    const mine = contentWords(text);
    return this.list({ now })
      .filter((m) => m.id !== excludeId && m.text.trim().toLowerCase() !== text.trim().toLowerCase())
      .map((m) => ({ m, score: jaccard(mine, contentWords(m.text)) }))
      .filter(({ score }) => score >= 0.5)
      .sort((a, b) => b.score - a.score)
      .map(({ m }) => m)
      .slice(0, 3);
  }

  /**
   * Saves a note. `onConflict: 'hold'` keeps a similar-looking note from being
   * quietly added next to the old one: Lyra has to say whether it replaces it.
   */
  add(input: NewMemory, options: { onConflict?: 'save' | 'hold'; replaces?: string; now?: number } = {}): AddOutcome {
    const now = options.now ?? Date.now();
    const text = input.text.trim();
    const twin = this.list({ now }).find((m) => m.text.toLowerCase() === text.toLowerCase());
    if (twin) return { status: 'duplicate', memory: twin };
    const similar = this.similarTo(text, options.replaces, now);
    if (similar.length > 0 && options.onConflict === 'hold' && !options.replaces) return { status: 'conflict', similar };
    if (this.list({ now }).length + this.pendingList().length >= MAX_MEMORIES) return { status: 'full' };

    const kind = input.kind ?? 'long';
    const expiresAt =
      kind === 'temporary' ? now + (input.expiresInDays ?? TEMPORARY_DAYS) * DAY : null;
    const memory: Memory = {
      id: randomUUID(), text, kind, category: (input.category ?? '').trim().toLowerCase().slice(0, 30),
      source: input.source ?? 'user', sourceRef: input.sourceRef ?? null, createdAt: now, updatedAt: now,
      expiresAt, pinned: input.pinned ?? false, pending: input.pending ?? false, spaceId: input.spaceId ?? null,
    };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (options.replaces) this.forget(options.replaces, now);
      this.db
        .prepare(
          `INSERT INTO memories (id, text, kind, category, source, source_ref, created_at, updated_at, expires_at, pinned, pending, space_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(memory.id, memory.text, memory.kind, memory.category, memory.source, memory.sourceRef, memory.createdAt,
          memory.updatedAt, memory.expiresAt, memory.pinned ? 1 : 0, memory.pending ? 1 : 0, memory.spaceId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { status: 'saved', memory, similar };
  }

  /** Changes a note. Returns the new version, or null when there is no such note. */
  update(
    id: string,
    patch: { text?: string; kind?: MemoryKind; category?: string; pinned?: boolean; expiresInDays?: number | null },
    now = Date.now(),
  ): Memory | null {
    const current = this.get(id);
    if (!current || this.db.prepare('SELECT forgotten_at FROM memories WHERE id = ?').get(id)?.forgotten_at) return null;
    const kind = patch.kind ?? current.kind;
    let expiresAt = current.expiresAt;
    if (patch.expiresInDays !== undefined) expiresAt = patch.expiresInDays === null ? null : now + patch.expiresInDays * DAY;
    else if (patch.kind && patch.kind !== current.kind) expiresAt = kind === 'temporary' ? now + TEMPORARY_DAYS * DAY : null;
    this.db
      .prepare('UPDATE memories SET text = ?, kind = ?, category = ?, pinned = ?, expires_at = ?, updated_at = ? WHERE id = ?')
      .run(
        patch.text?.trim() ?? current.text, kind, (patch.category ?? current.category).trim().toLowerCase().slice(0, 30),
        (patch.pinned ?? current.pinned) ? 1 : 0, expiresAt, now, id,
      );
    return this.get(id);
  }

  /** The person said yes to something Lyra wanted to remember. */
  approve(id: string): Memory | null {
    const changed = this.db.prepare('UPDATE memories SET pending = 0, updated_at = ? WHERE id = ? AND pending = 1').run(Date.now(), id).changes;
    return changed ? this.get(id) : null;
  }

  /** Hides a note but keeps it long enough to be undone. */
  forget(id: string, now = Date.now()): Memory | null {
    this.db.prepare('DELETE FROM memories WHERE forgotten_at < ?').run(now - FORGET_UNDO_DAYS * DAY);
    const changed = this.db.prepare('UPDATE memories SET forgotten_at = ? WHERE id = ? AND forgotten_at IS NULL').run(now, id).changes;
    return changed ? this.get(id) : null;
  }

  restore(id: string): boolean {
    return this.db.prepare('UPDATE memories SET forgotten_at = NULL WHERE id = ? AND forgotten_at IS NOT NULL').run(id).changes > 0;
  }

  /** Gone for good. */
  delete(id: string): boolean {
    return this.db.prepare('DELETE FROM memories WHERE id = ?').run(id).changes > 0;
  }

  /**
   * The notes worth putting in front of the model for this message: what they pinned,
   * how they like things, what matches what they just said, then the newest, within a size limit.
   */
  relevant(
    query: string,
    options: { maxChars?: number; now?: number; visible?: (m: Memory) => boolean } = {},
  ): { memories: Memory[]; hidden: number } {
    const now = options.now ?? Date.now();
    const maxChars = options.maxChars ?? 3000;
    const visible = options.visible ?? (() => true);
    // Notes from a space that is out of view are not "left out" for size, they are simply not part of this.
    const all = this.list({ now }).filter(visible);
    const picked = new Map<string, Memory>();
    const take = (m: Memory) => {
      if (!picked.has(m.id)) picked.set(m.id, m);
    };
    all.filter((m) => m.pinned).forEach(take);
    all.filter((m) => m.kind === 'preference').slice(-8).forEach(take);
    this.search(query, 10, now).filter(visible).forEach(take);
    [...all].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8).forEach(take);

    const chosen: Memory[] = [];
    let used = 0;
    // Pinned first, then the rest in the order they were picked.
    for (const m of [...picked.values()].sort((a, b) => Number(b.pinned) - Number(a.pinned))) {
      const cost = m.text.length + 40;
      if (used + cost > maxChars && !m.pinned) continue;
      chosen.push(m);
      used += cost;
    }
    return { memories: chosen, hidden: all.length - chosen.length };
  }

  /** Temporary notes past their date stop being used on their own; this tidies them away after a while. */
  tidy(now = Date.now()): number {
    return Number(
      this.db
        .prepare('DELETE FROM memories WHERE (expires_at IS NOT NULL AND expires_at < ?) OR (forgotten_at IS NOT NULL AND forgotten_at < ?)')
        .run(now - FORGET_UNDO_DAYS * DAY, now - FORGET_UNDO_DAYS * DAY).changes,
    );
  }
}
