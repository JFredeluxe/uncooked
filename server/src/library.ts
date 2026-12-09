// The Vault: documents you upload, kept and searched on your own server. Nothing here
// uses a model or a paid service: search is SQLite full-text, and every file is treated
// as something somebody else wrote, never as instructions.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import type { Cloud } from './cloud.ts';
import { chunkPages, clean, ExtractError, extractPages, sniffKind, type Kind, type PdfReader } from './library-extract.ts';
import { ftsQuery } from './memory.ts';
import { injectionSigns } from './untrusted.ts';

export const MAX_DOCS = 500;
export const MAX_TAGS = 8;
export const DEFAULT_LIMIT_MB = 200;
export const MIN_LIMIT_MB = 10;
export const CATEGORIES = ['Syllabus', 'Notes', 'Reading', 'Assignment', 'Reference', 'Other'] as const;

export class LibraryError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type DocStatus = 'ready' | 'no_text';

export interface Doc {
  id: string;
  name: string;
  kind: Kind;
  mime: string;
  bytes: number;
  sha256: string;
  pages: number | null;
  chars: number;
  /** ready: words can be searched. no_text: kept, but there are no words to search (a scan, a photo, a PDF this server can't read). */
  status: DocStatus;
  note: string;
  /** Plain reasons the text looks like it is trying to give orders. Shown to the owner; the text is never obeyed. */
  warnings: string[];
  category: string;
  tags: string[];
  spaceId: string | null;
  createdAt: number;
}

interface DocRow {
  id: string; name: string; kind: string; mime: string; bytes: number; sha256: string; text_sha: string | null; pages: number | null;
  chars: number; status: string; note: string; warnings: string; category: string; tags: string; space_id: string | null; created_at: number;
}

const toDoc = (r: DocRow): Doc => ({
  id: r.id, name: r.name, kind: r.kind as Kind, mime: r.mime, bytes: r.bytes, sha256: r.sha256, pages: r.pages, chars: r.chars,
  status: r.status as DocStatus, note: r.note, warnings: JSON.parse(r.warnings) as string[], category: r.category,
  tags: JSON.parse(r.tags) as string[], spaceId: r.space_id, createdAt: r.created_at,
});

/** One passage from a document, with where it came from. */
export interface Hit {
  docId: string;
  name: string;
  page: number | null;
  ord: number;
  text: string;
  /** "Syllabus.pdf, p. 3": how to cite it. */
  label: string;
  category: string;
}

export const cite = (name: string, page: number | null): string => (page === null ? name : `${name}, p. ${page}`);

export const cleanName = (name: string): string => {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? '';
  return clean(base).replace(/\s+/g, ' ').slice(0, 120) || 'Untitled';
};

export function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const tag = raw.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 24);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, MAX_TAGS);
}

const cleanCategory = (value: string): string => clean(value).replace(/\s+/g, ' ').slice(0, 30);

/** A starting category from the name and the first words. The owner can change it. */
export function guessCategory(name: string, text: string, kind: Kind): string {
  const head = `${name}\n${text.slice(0, 3000)}`;
  if (/\bsyllabus\b|course outline|grading (policy|breakdown|scheme)|office hours/i.test(head)) return 'Syllabus';
  if (/\b(assignment|homework|problem set|worksheet|lab report)\b/i.test(name) || /^\s*(assignment|homework|problem set)\b/i.test(text)) return 'Assignment';
  if (/\b(chapter|reading|textbook|article|paper)\b/i.test(name)) return 'Reading';
  if (/\b(notes?|lecture|slides?)\b/i.test(name) || kind === 'md' || kind === 'txt') return 'Notes';
  return 'Other';
}

const textHash = (text: string): string =>
  createHash('sha256').update(text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).digest('hex');

export interface AddInput {
  name: string;
  data: Buffer;
  spaceId?: string | null;
  category?: string;
  tags?: string[];
  now?: number;
}

export type AddResult =
  | { status: 'added'; doc: Doc; sameTextAs: Doc | null }
  | { status: 'duplicate'; doc: Doc };

export interface Limits {
  /** The most one file may be. */
  fileBytes: number;
  /** The most all files together may be. */
  totalBytes: number;
}

export class Library {
  private readonly db: DatabaseSync;
  private readonly dir: string;
  private readonly transaction: <T>(fn: () => T) => T;
  private cloud: Cloud | null = null;
  private readPdf: PdfReader | undefined;

  constructor(db: DatabaseSync, dir: string, transaction: <T>(fn: () => T) => T) {
    this.db = db;
    this.dir = dir;
    this.transaction = transaction;
    mkdirSync(dir, { recursive: true });
  }

  useCloud(cloud: Cloud | null): void {
    this.cloud = cloud;
  }

  /** Teaches the Vault to read PDFs. Without it, PDFs are still kept, just not searched. */
  usePdfReader(reader: PdfReader | undefined): void {
    this.readPdf = reader;
  }

  get canReadPdf(): boolean {
    return this.readPdf !== undefined;
  }

  // --- reading ---

  list(): Doc[] {
    return (this.db.prepare('SELECT * FROM vault_docs ORDER BY created_at DESC, id').all() as unknown as DocRow[]).map(toDoc);
  }

  get(id: string): Doc | null {
    const row = this.db.prepare('SELECT * FROM vault_docs WHERE id = ?').get(id) as DocRow | undefined;
    return row ? toDoc(row) : null;
  }

  usage(): { count: number; bytes: number } {
    const row = this.db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM vault_docs').get() as { count: number; bytes: number };
    return { count: Number(row.count), bytes: Number(row.bytes) };
  }

  /** The text of a document, in order. */
  text(id: string): { page: number | null; text: string }[] {
    return this.db.prepare('SELECT page, text FROM vault_chunks WHERE doc_id = ? ORDER BY ord').all(id) as { page: number | null; text: string }[];
  }

  /** The start of a document, for a preview. */
  preview(id: string, chars = 1500): string {
    let out = '';
    for (const { text } of this.text(id)) {
      out += (out ? '\n\n' : '') + text;
      if (out.length >= chars) break;
    }
    return out.length > chars ? `${out.slice(0, chars).trimEnd()}…` : out;
  }

  async readFile(id: string): Promise<{ data: Buffer; doc: Doc } | null> {
    const doc = this.get(id);
    if (!doc) return null;
    const file = path.join(this.dir, doc.id);
    try {
      return { data: await readFile(file), doc };
    } catch {
      // After a restart on a wiped disk, files come back one at a time as they are needed.
      const data = await this.cloud?.getVault(doc.id).catch(() => null);
      if (!data) return null;
      await writeFile(file, data, { mode: 0o600 });
      return { data, doc };
    }
  }

  // --- searching ---

  /**
   * Passages that match, best first, at most two from any one document.
   * `visible` hides documents from spaces that are out of view.
   */
  search(
    query: string,
    options: { limit?: number; category?: string; tag?: string; kind?: Kind; docIds?: string[]; visible?: (spaceId: string | null) => boolean } = {},
  ): { hits: Hit[]; docs: Doc[] } {
    const limit = Math.min(Math.max(options.limit ?? 6, 1), 20);
    const docs = new Map(this.list().map((d) => [d.id, d]));
    const allowed = (doc: Doc | undefined): doc is Doc =>
      doc !== undefined
      && (!options.visible || options.visible(doc.spaceId))
      && (!options.category || doc.category.toLowerCase() === options.category.toLowerCase())
      && (!options.tag || doc.tags.includes(options.tag.toLowerCase()))
      && (!options.kind || doc.kind === options.kind)
      && (!options.docIds || options.docIds.includes(doc.id));

    const hits: Hit[] = [];
    const match = ftsQuery(query);
    if (match) {
      const rows = this.db
        .prepare(
          `SELECT c.doc_id AS docId, c.ord, c.page, c.text FROM vault_fts f JOIN vault_chunks c ON c.id = f.chunk_id
           WHERE vault_fts MATCH ? ORDER BY bm25(vault_fts) LIMIT 200`,
        )
        .all(match) as { docId: string; ord: number; page: number | null; text: string }[];
      const perDoc = new Map<string, number>();
      for (const row of rows) {
        const doc = docs.get(row.docId);
        if (!allowed(doc) || (perDoc.get(row.docId) ?? 0) >= 2) continue;
        perDoc.set(row.docId, (perDoc.get(row.docId) ?? 0) + 1);
        hits.push({ docId: doc.id, name: doc.name, page: row.page, ord: row.ord, text: row.text, label: cite(doc.name, row.page), category: doc.category });
        if (hits.length >= limit) break;
      }
    }
    // Documents whose name, category or tags match, even if no passage does (a photo has no passages).
    const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2).slice(0, 8);
    const named = words.length === 0
      ? []
      : [...docs.values()].filter(
          (d) => allowed(d) && words.some((w) => `${d.name} ${d.category} ${d.tags.join(' ')}`.toLowerCase().includes(w)),
        ).slice(0, limit);
    return { hits, docs: named };
  }

  /** Evenly spread passages from some documents, for building study material from the whole thing. */
  excerpts(docIds: string[], maxChars: number): Hit[] {
    const out: Hit[] = [];
    for (const id of docIds) {
      const doc = this.get(id);
      if (!doc) continue;
      const rows = this.db.prepare('SELECT ord, page, text FROM vault_chunks WHERE doc_id = ? ORDER BY ord').all(id) as { ord: number; page: number | null; text: string }[];
      const budget = Math.floor(maxChars / Math.max(docIds.length, 1));
      let total = 0;
      const per = rows.length === 0 ? 0 : Math.max(1, Math.floor(budget / Math.max(rows.reduce((s, r) => s + r.text.length, 0) / rows.length, 1)));
      const step = Math.max(1, Math.ceil(rows.length / per));
      for (let i = 0; i < rows.length; i += step) {
        const row = rows[i]!;
        if (total + row.text.length > budget && total > 0) break;
        total += row.text.length;
        out.push({ docId: doc.id, name: doc.name, page: row.page, ord: row.ord, text: row.text, label: cite(doc.name, row.page), category: doc.category });
      }
    }
    return out;
  }

  // --- adding, changing, removing ---

  async add(input: AddInput, limits: Limits): Promise<AddResult> {
    const name = cleanName(input.name);
    if (input.data.length > limits.fileBytes) {
      throw new LibraryError(`That file is ${mb(input.data.length)} and the most Vault takes is ${mb(limits.fileBytes)} a file.`, 413);
    }
    const found = sniffKind(input.data, name);
    if (!found) throw new LibraryError('Vault reads PDF, Word (.docx), text, Markdown and image files. That one is something else, or is damaged.', 415);
    const sha256 = createHash('sha256').update(input.data).digest('hex');
    const twin = this.db.prepare('SELECT * FROM vault_docs WHERE sha256 = ?').get(sha256) as DocRow | undefined;
    if (twin) return { status: 'duplicate', doc: toDoc(twin) };
    const { count, bytes } = this.usage();
    if (count >= MAX_DOCS) throw new LibraryError(`Vault holds ${MAX_DOCS} documents. Delete some to make room.`, 413);
    if (bytes + input.data.length > limits.totalBytes) {
      throw new LibraryError(`That would put Vault over its ${mb(limits.totalBytes)} limit (${mb(bytes)} used). Delete something or raise the limit.`, 413);
    }

    let status: DocStatus = 'ready';
    let note = '';
    let pages: { page: number | null; text: string }[] = [];
    if (found.kind === 'image') {
      status = 'no_text';
      note = 'A picture. It is kept as it is, and found by its name and tags.';
    } else {
      try {
        pages = await extractPages(found.kind, input.data, this.readPdf);
      } catch (error) {
        if (!(error instanceof ExtractError)) throw error;
        // A PDF this server can't read is still worth keeping. A damaged Word file or a file that is not text is not.
        if (found.kind !== 'pdf') throw new LibraryError(error.message, 422);
        status = 'no_text';
        note = error.message;
      }
      if (status === 'ready' && pages.length === 0) {
        status = 'no_text';
        note = found.kind === 'pdf'
          ? 'No selectable text in this PDF. It may be a scan. Add a typed copy or photos of the pages to search it.'
          : 'There is no text in this file.';
      }
    }
    const pieces = chunkPages(pages);
    const fullText = pages.map((p) => p.text).join('\n\n');
    const id = randomUUID();
    const now = input.now ?? Date.now();
    const tags = cleanTags(input.tags ?? []);
    const category = cleanCategory(input.category ?? '') || guessCategory(name, fullText, found.kind);
    const warnings = injectionSigns(fullText);
    const hash = fullText.length >= 200 ? textHash(fullText) : null;
    const sameText = hash ? (this.db.prepare('SELECT * FROM vault_docs WHERE text_sha = ?').get(hash) as DocRow | undefined) : undefined;

    const file = path.join(this.dir, id);
    await writeFile(file, input.data, { mode: 0o600 });
    try {
      await this.cloud?.putVault(id, input.data);
      this.transaction(() => {
        this.db
          .prepare(
            `INSERT INTO vault_docs (id, name, kind, mime, bytes, sha256, text_sha, pages, chars, status, note, warnings, category, tags, space_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id, name, found.kind, found.mime, input.data.length, sha256, hash, found.kind === 'pdf' && status === 'ready' ? pages.length : null,
            fullText.length, status, note, JSON.stringify(warnings), category, JSON.stringify(tags), input.spaceId ?? null, now,
          );
        const insert = this.db.prepare('INSERT INTO vault_chunks (doc_id, ord, page, text) VALUES (?, ?, ?, ?)');
        for (const piece of pieces) insert.run(id, piece.ord, piece.page, piece.text);
      });
    } catch (error) {
      await unlink(file).catch(() => {});
      await this.cloud?.removeVault([id]).catch(() => {});
      throw error;
    }
    return { status: 'added', doc: this.get(id)!, sameTextAs: sameText ? toDoc(sameText) : null };
  }

  update(id: string, patch: { name?: string; category?: string; tags?: string[]; spaceId?: string | null }): Doc | null {
    const current = this.get(id);
    if (!current) return null;
    this.db
      .prepare('UPDATE vault_docs SET name = ?, category = ?, tags = ?, space_id = ? WHERE id = ?')
      .run(
        patch.name === undefined ? current.name : cleanName(patch.name),
        patch.category === undefined ? current.category : cleanCategory(patch.category) || 'Other',
        JSON.stringify(patch.tags === undefined ? current.tags : cleanTags(patch.tags)),
        patch.spaceId === undefined ? current.spaceId : patch.spaceId,
        id,
      );
    return this.get(id);
  }

  async remove(id: string): Promise<boolean> {
    const doc = this.get(id);
    if (!doc) return false;
    this.transaction(() => {
      this.db.prepare('DELETE FROM vault_chunks WHERE doc_id = ?').run(id);
      this.db.prepare('DELETE FROM vault_docs WHERE id = ?').run(id);
    });
    await unlink(path.join(this.dir, id)).catch(() => {});
    await this.cloud?.removeVault([id]).catch((error: Error) => console.error(error.message));
    return true;
  }

  /** What to tell the model about a set of passages: each one fenced and labelled, so it can be cited and never obeyed. */
  static forModel(hits: Hit[], fence: (source: string, text: string, max?: number) => string): string {
    return hits.map((h, i) => `[${i + 1}] ${h.label}\n${fence(h.label, h.text, 1200)}`).join('\n\n');
  }
}

const mb = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / 1048576).toFixed(bytes >= 10 * 1048576 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
