// School: classes, the things that are graded in them, flashcards and study sessions.
// Assignments and exams that have a date are also ordinary tasks, so reminders, Today
// and the list all work for them with no extra code. The item here holds what a task
// can't: its class, its category, its score.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Category } from './grades.ts';
import { GRADES, newSchedule, progressOf, review, type Grade, type Progress, type Schedule } from './srs.ts';
import { ITEM_KINDS, type ItemKind } from './syllabus.ts';

export const MAX_CLASSES = 30;
export const MAX_ITEMS_PER_CLASS = 400;
export const MAX_CARDS_PER_CLASS = 2000;
export const MAX_GUIDES_PER_CLASS = 30;
export const KEEP_SESSIONS = 200;

export class SchoolError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const name = (max: number) => z.string().trim().min(1).max(max);
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const CategorySchema = z.object({ name: name(40), weight: z.number().min(0).max(100) });
const grading = z.array(CategorySchema).max(12).superRefine((list, ctx) => {
  const seen = new Set<string>();
  for (const c of list) {
    const key = c.name.toLowerCase();
    if (seen.has(key)) ctx.addIssue({ code: 'custom', message: `"${c.name}" is in the grading list twice.` });
    seen.add(key);
  }
});

export const ClassInput = z.object({
  name: name(60),
  teacher: z.string().trim().max(60).default(''),
  term: z.string().trim().max(40).default(''),
  grading: grading.default([]),
  notes: z.string().trim().max(2000).default(''),
});
/** Changes to a class. Anything left out stays as it was (so no defaults here, which `.partial()` would apply). */
export const ClassPatch = z.object({
  name: name(60).optional(),
  teacher: z.string().trim().max(60).optional(),
  term: z.string().trim().max(40).optional(),
  grading: grading.optional(),
  notes: z.string().trim().max(2000).optional(),
});

const score = z.number().min(0).max(100_000);
export const ItemInput = z.object({
  classId: z.string().min(1),
  kind: z.enum(['assignment', 'exam', 'quiz', 'project']),
  title: name(200),
  due: dateOnly.nullish(),
  category: z.string().trim().max(40).default(''),
  earned: score.nullish(),
  possible: score.nullish(),
  /** Set when the item came from reading a document. */
  sourceRef: z.string().trim().max(200).nullish(),
});
export const ItemPatch = z.object({
  kind: z.enum(['assignment', 'exam', 'quiz', 'project']).optional(),
  title: name(200).optional(),
  due: dateOnly.nullable().optional(),
  category: z.string().trim().max(40).optional(),
  earned: score.nullable().optional(),
  possible: score.nullable().optional(),
});

export interface SchoolClass {
  id: string;
  name: string;
  teacher: string;
  term: string;
  grading: Category[];
  notes: string;
  /** Vault documents that belong to this class. */
  docIds: string[];
  createdAt: number;
}

export interface Item {
  id: string;
  classId: string;
  kind: ItemKind;
  title: string;
  due: string | null;
  category: string;
  earned: number | null;
  possible: number | null;
  taskId: string | null;
  sourceRef: string | null;
  createdAt: number;
}

export interface Card extends Schedule {
  id: string;
  classId: string;
  front: string;
  back: string;
  /** Where in the documents it came from ("Notes.pdf, p. 4"), empty for ones typed by hand. */
  source: string;
  quote: string;
  docId: string | null;
  createdAt: number;
}

export interface Guide {
  id: string;
  classId: string;
  title: string;
  body: string;
  sources: string[];
  createdAt: number;
}

export type SessionKind = 'review' | 'quiz' | 'tutor';

export interface Session {
  id: string;
  classId: string;
  kind: SessionKind;
  startedAt: number;
  endedAt: number | null;
  summary: string;
}

interface ClassRow { id: string; name: string; teacher: string; term: string; grading: string; notes: string; created_at: number }
interface ItemRow {
  id: string; class_id: string; kind: string; title: string; due: string | null; category: string;
  earned: number | null; possible: number | null; task_id: string | null; source_ref: string | null; created_at: number;
}
interface CardRow {
  id: string; class_id: string; front: string; back: string; source: string; quote: string; doc_id: string | null;
  ease: number; interval: number; reps: number; lapses: number; due: string; created_at: number;
}

const toItem = (r: ItemRow): Item => ({
  id: r.id, classId: r.class_id, kind: r.kind as ItemKind, title: r.title, due: r.due, category: r.category,
  earned: r.earned, possible: r.possible, taskId: r.task_id, sourceRef: r.source_ref, createdAt: r.created_at,
});
const toCard = (r: CardRow): Card => ({
  id: r.id, classId: r.class_id, front: r.front, back: r.back, source: r.source, quote: r.quote, docId: r.doc_id,
  ease: r.ease, interval: r.interval, reps: r.reps, lapses: r.lapses, due: r.due, createdAt: r.created_at,
});

const WEEK = 7 * 86_400_000;

export class School {
  constructor(
    private readonly db: DatabaseSync,
    private readonly transaction: <T>(fn: () => T) => T,
  ) {}

  // --- classes ---

  private toClass(r: ClassRow): SchoolClass {
    const docs = this.db.prepare('SELECT doc_id FROM school_docs WHERE class_id = ? ORDER BY doc_id').all(r.id) as { doc_id: string }[];
    return {
      id: r.id, name: r.name, teacher: r.teacher, term: r.term, grading: JSON.parse(r.grading) as Category[],
      notes: r.notes, docIds: docs.map((d) => d.doc_id), createdAt: r.created_at,
    };
  }

  classes(): SchoolClass[] {
    return (this.db.prepare('SELECT * FROM school_classes ORDER BY created_at, name').all() as unknown as ClassRow[]).map((r) => this.toClass(r));
  }

  getClass(id: string): SchoolClass | null {
    const row = this.db.prepare('SELECT * FROM school_classes WHERE id = ?').get(id) as ClassRow | undefined;
    return row ? this.toClass(row) : null;
  }

  private mustClass(id: string): SchoolClass {
    const found = this.getClass(id);
    if (!found) throw new SchoolError('That class does not exist.', 404);
    return found;
  }

  createClass(input: z.infer<typeof ClassInput>, now = Date.now()): SchoolClass {
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM school_classes').get() as { n: number }).n;
    if (count >= MAX_CLASSES) throw new SchoolError(`That is ${MAX_CLASSES} classes, the most there is room for. Delete one you are finished with.`);
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO school_classes (id, name, teacher, term, grading, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, input.name, input.teacher, input.term, JSON.stringify(input.grading), input.notes, now);
    return this.mustClass(id);
  }

  updateClass(id: string, patch: z.infer<typeof ClassPatch>): SchoolClass {
    const current = this.mustClass(id);
    const next = { ...current, ...patch };
    this.db
      .prepare('UPDATE school_classes SET name = ?, teacher = ?, term = ?, grading = ?, notes = ? WHERE id = ?')
      .run(next.name, next.teacher, next.term, JSON.stringify(next.grading), next.notes, id);
    return this.mustClass(id);
  }

  /** Removes a class and what is kept inside it. Tasks made for its items stay on the list, and Vault documents stay in the Vault. */
  removeClass(id: string): boolean {
    return this.transaction(() => {
      const gone = this.db.prepare('DELETE FROM school_classes WHERE id = ?').run(id).changes > 0;
      if (!gone) return false;
      for (const table of ['school_items', 'school_docs', 'school_cards', 'school_guides', 'school_sessions', 'school_reviews']) {
        this.db.prepare(`DELETE FROM ${table} WHERE class_id = ?`).run(id);
      }
      return true;
    });
  }

  setDocs(classId: string, docIds: string[]): SchoolClass {
    this.mustClass(classId);
    const real = new Set((this.db.prepare('SELECT id FROM vault_docs').all() as { id: string }[]).map((d) => d.id));
    const wanted = [...new Set(docIds)].filter((id) => real.has(id)).slice(0, 100);
    this.transaction(() => {
      this.db.prepare('DELETE FROM school_docs WHERE class_id = ?').run(classId);
      for (const doc of wanted) this.db.prepare('INSERT INTO school_docs (class_id, doc_id) VALUES (?, ?)').run(classId, doc);
    });
    return this.mustClass(classId);
  }

  // --- graded things ---

  items(classId?: string): Item[] {
    const rows = classId
      ? this.db.prepare('SELECT * FROM school_items WHERE class_id = ? ORDER BY due IS NULL, due, created_at').all(classId)
      : this.db.prepare('SELECT * FROM school_items ORDER BY due IS NULL, due, created_at').all();
    return (rows as unknown as ItemRow[]).map(toItem);
  }

  getItem(id: string): Item | null {
    const row = this.db.prepare('SELECT * FROM school_items WHERE id = ?').get(id) as ItemRow | undefined;
    return row ? toItem(row) : null;
  }

  /** An item with the same class, kind, title and date: reading the same syllabus twice must not double things up. */
  itemTwin(classId: string, kind: ItemKind, title: string, due: string | null): Item | null {
    const row = this.db
      .prepare('SELECT * FROM school_items WHERE class_id = ? AND kind = ? AND lower(title) = lower(?) AND due IS ?')
      .get(classId, kind, title, due) as ItemRow | undefined;
    return row ? toItem(row) : null;
  }

  addItem(input: z.infer<typeof ItemInput>, taskId: string | null = null, now = Date.now()): Item {
    this.mustClass(input.classId);
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM school_items WHERE class_id = ?').get(input.classId) as { n: number }).n;
    if (count >= MAX_ITEMS_PER_CLASS) throw new SchoolError(`That class already has ${MAX_ITEMS_PER_CLASS} items. Delete finished ones to add more.`);
    this.checkScore(input.earned ?? null, input.possible ?? null);
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO school_items (id, class_id, kind, title, due, category, earned, possible, task_id, source_ref, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.classId, input.kind, input.title, input.due ?? null, input.category, input.earned ?? null, input.possible ?? null,
        taskId, input.sourceRef ?? null, now);
    return this.getItem(id)!;
  }

  private checkScore(earned: number | null, possible: number | null): void {
    if (earned !== null && possible === null) throw new SchoolError('Say how many points it is out of.');
    if (possible !== null && possible <= 0) throw new SchoolError('Points possible has to be more than zero.');
  }

  updateItem(id: string, patch: z.infer<typeof ItemPatch>): Item {
    const current = this.getItem(id);
    if (!current) throw new SchoolError('No such item.', 404);
    const next = { ...current, ...patch };
    this.checkScore(next.earned, next.possible);
    this.db
      .prepare('UPDATE school_items SET kind = ?, title = ?, due = ?, category = ?, earned = ?, possible = ? WHERE id = ?')
      .run(next.kind, next.title, next.due, next.category, next.earned, next.possible, id);
    return this.getItem(id)!;
  }

  removeItem(id: string): Item | null {
    const item = this.getItem(id);
    if (!item) return null;
    this.db.prepare('DELETE FROM school_items WHERE id = ?').run(id);
    return item;
  }

  itemForTask(taskId: string): Item | null {
    const row = this.db.prepare('SELECT * FROM school_items WHERE task_id = ?').get(taskId) as ItemRow | undefined;
    return row ? toItem(row) : null;
  }

  linkTask(itemId: string, taskId: string | null): void {
    this.db.prepare('UPDATE school_items SET task_id = ? WHERE id = ?').run(taskId, itemId);
  }

  // --- flashcards ---

  cards(options: { classId?: string } = {}): Card[] {
    const rows = options.classId
      ? this.db.prepare('SELECT * FROM school_cards WHERE class_id = ? ORDER BY due, created_at, id').all(options.classId)
      : this.db.prepare('SELECT * FROM school_cards ORDER BY due, created_at, id').all();
    return (rows as unknown as CardRow[]).map(toCard);
  }

  getCard(id: string): Card | null {
    const row = this.db.prepare('SELECT * FROM school_cards WHERE id = ?').get(id) as CardRow | undefined;
    return row ? toCard(row) : null;
  }

  /** Adds cards, skipping any whose front is already in the class. Returns how many were new. */
  addCards(
    classId: string, cards: { front: string; back: string; source?: string; quote?: string; docId?: string | null }[],
    today: string, now = Date.now(),
  ): { added: Card[]; skipped: number } {
    this.mustClass(classId);
    return this.transaction(() => {
      const have = new Set(this.cards({ classId }).map((c) => c.front.trim().toLowerCase()));
      const room = MAX_CARDS_PER_CLASS - have.size;
      const added: Card[] = [];
      let skipped = 0;
      for (const card of cards) {
        const front = card.front.trim();
        const back = card.back.trim();
        if (!front || !back || have.has(front.toLowerCase()) || added.length >= room) { skipped++; continue; }
        have.add(front.toLowerCase());
        const id = randomUUID();
        const fresh = newSchedule(today);
        this.db
          .prepare(
            `INSERT INTO school_cards (id, class_id, front, back, source, quote, doc_id, ease, interval, reps, lapses, due, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(id, classId, front.slice(0, 300), back.slice(0, 600), card.source ?? '', card.quote ?? '', card.docId ?? null,
            fresh.ease, fresh.interval, fresh.reps, fresh.lapses, fresh.due, now);
        added.push(this.getCard(id)!);
      }
      return { added, skipped };
    });
  }

  updateCard(id: string, patch: { front?: string; back?: string }): Card {
    const current = this.getCard(id);
    if (!current) throw new SchoolError('No such card.', 404);
    const front = (patch.front ?? current.front).trim();
    const back = (patch.back ?? current.back).trim();
    if (!front || !back) throw new SchoolError('A card needs both a front and a back.');
    this.db.prepare('UPDATE school_cards SET front = ?, back = ? WHERE id = ?').run(front.slice(0, 300), back.slice(0, 600), id);
    return this.getCard(id)!;
  }

  removeCard(id: string): boolean {
    return this.db.prepare('DELETE FROM school_cards WHERE id = ?').run(id).changes > 0;
  }

  /** Records an answer and moves the card's next date. */
  reviewCard(id: string, grade: Grade, today: string, options: { sessionId?: string | null; now?: number } = {}): Card {
    if (!GRADES.includes(grade)) throw new SchoolError('Answer again, hard, good or easy.');
    const card = this.getCard(id);
    if (!card) throw new SchoolError('No such card.', 404);
    const next = review(card, grade, today);
    this.transaction(() => {
      this.db
        .prepare('UPDATE school_cards SET ease = ?, interval = ?, reps = ?, lapses = ?, due = ? WHERE id = ?')
        .run(next.ease, next.interval, next.reps, next.lapses, next.due, id);
      this.db
        .prepare('INSERT INTO school_reviews (at, class_id, card_id, grade, session_id) VALUES (?, ?, ?, ?, ?)')
        .run(options.now ?? Date.now(), card.classId, id, grade, options.sessionId ?? null);
    });
    return this.getCard(id)!;
  }

  // --- guides ---

  guides(classId: string): Guide[] {
    const rows = this.db.prepare('SELECT * FROM school_guides WHERE class_id = ? ORDER BY created_at DESC').all(classId) as {
      id: string; class_id: string; title: string; body: string; sources: string; created_at: number;
    }[];
    return rows.map((r) => ({ id: r.id, classId: r.class_id, title: r.title, body: r.body, sources: JSON.parse(r.sources) as string[], createdAt: r.created_at }));
  }

  addGuide(classId: string, guide: { title: string; body: string; sources: string[] }, now = Date.now()): Guide {
    this.mustClass(classId);
    const id = randomUUID();
    this.transaction(() => {
      this.db
        .prepare('INSERT INTO school_guides (id, class_id, title, body, sources, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, classId, guide.title.slice(0, 120), guide.body, JSON.stringify(guide.sources), now);
      // Keep the newest few. A guide can be made again any time.
      const old = this.db.prepare('SELECT id FROM school_guides WHERE class_id = ? ORDER BY created_at DESC LIMIT -1 OFFSET ?').all(classId, MAX_GUIDES_PER_CLASS) as { id: string }[];
      for (const g of old) this.db.prepare('DELETE FROM school_guides WHERE id = ?').run(g.id);
    });
    return this.guides(classId).find((g) => g.id === id)!;
  }

  removeGuide(id: string): boolean {
    return this.db.prepare('DELETE FROM school_guides WHERE id = ?').run(id).changes > 0;
  }

  // --- sessions ---

  startSession(classId: string, kind: SessionKind, now = Date.now()): Session {
    this.mustClass(classId);
    const id = randomUUID();
    this.db.prepare('INSERT INTO school_sessions (id, class_id, kind, started_at) VALUES (?, ?, ?, ?)').run(id, classId, kind, now);
    return this.getSession(id)!;
  }

  getSession(id: string): Session | null {
    const r = this.db.prepare('SELECT * FROM school_sessions WHERE id = ?').get(id) as
      { id: string; class_id: string; kind: string; started_at: number; ended_at: number | null; summary: string } | undefined;
    return r ? { id: r.id, classId: r.class_id, kind: r.kind as SessionKind, startedAt: r.started_at, endedAt: r.ended_at, summary: r.summary } : null;
  }

  sessions(classId: string, limit = 10): Session[] {
    const rows = this.db
      .prepare('SELECT id FROM school_sessions WHERE class_id = ? AND ended_at IS NOT NULL ORDER BY started_at DESC LIMIT ?')
      .all(classId, limit) as { id: string }[];
    return rows.map((r) => this.getSession(r.id)!);
  }

  /** Ends a session and writes down, in plain words, how it went. Made from what was answered: no model is asked. */
  finishSession(id: string, now = Date.now()): Session {
    const session = this.getSession(id);
    if (!session) throw new SchoolError('No such session.', 404);
    if (session.endedAt !== null) return session;
    const answers = this.db
      .prepare('SELECT r.grade, c.front FROM school_reviews r LEFT JOIN school_cards c ON c.id = r.card_id WHERE r.session_id = ? ORDER BY r.id')
      .all(id) as { grade: Grade; front: string | null }[];
    const summary = summarize(answers, now - session.startedAt);
    this.db.prepare('UPDATE school_sessions SET ended_at = ?, summary = ? WHERE id = ?').run(now, summary, id);
    // A long tail of old sessions helps nobody.
    this.db
      .prepare(`DELETE FROM school_sessions WHERE id IN (SELECT id FROM school_sessions ORDER BY started_at DESC LIMIT -1 OFFSET ?)`)
      .run(KEEP_SESSIONS);
    return this.getSession(id)!;
  }

  // --- how it is going ---

  /** Where the cards stand and how much you have studied lately. Nothing here is a score against you. */
  progress(classId: string, today: string, now = Date.now()): { cards: Progress; studiedThisWeek: number; studyDays: number } {
    const cards = progressOf(this.cards({ classId }), today);
    const since = now - WEEK;
    const week = (this.db.prepare('SELECT COUNT(*) AS n FROM school_reviews WHERE class_id = ? AND at >= ?').get(classId, since) as { n: number }).n;
    const days = (this.db
      .prepare(`SELECT COUNT(DISTINCT date(at / 1000, 'unixepoch')) AS n FROM school_reviews WHERE class_id = ? AND at >= ?`)
      .get(classId, since) as { n: number }).n;
    return { cards, studiedThisWeek: week, studyDays: days };
  }

  /** How many cards are due today across every class. */
  dueCount(today: string): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM school_cards WHERE due <= ?').get(today) as { n: number }).n;
  }
}

export function summarize(answers: { grade: Grade; front: string | null }[], ms: number): string {
  if (answers.length === 0) return 'No cards this time. That is fine, they will be here next time.';
  const solid = answers.filter((a) => a.grade === 'good' || a.grade === 'easy').length;
  const again = answers.filter((a) => a.grade === 'again');
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const parts = [`${answers.length} card${answers.length === 1 ? '' : 's'} in about ${minutes} minute${minutes === 1 ? '' : 's'}.`, `${solid} felt solid.`];
  if (again.length > 0) {
    const names = [...new Set(again.map((a) => a.front).filter((f): f is string => Boolean(f)))].slice(0, 3);
    parts.push(`${again.length} will come back sooner${names.length ? `: ${names.map((n) => `"${n.length > 50 ? `${n.slice(0, 49)}…` : n}"`).join(', ')}` : ''}.`);
  }
  return parts.join(' ');
}

export { ITEM_KINDS };
