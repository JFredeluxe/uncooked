// Numbered, one-way upgrades for the database.
//
// Rules for adding one:
// - Only add. Never drop, rename or tighten a column, so an older version of the
//   server can still open a database that a newer one has upgraded (rollback).
// - Each step runs in a transaction together with the note that it happened, so a
//   step either fully lands or leaves the database exactly as it was.
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

export interface Migration {
  version: number;
  name: string;
  up: (db: DatabaseSync) => void;
}

export interface MigrationResult {
  from: number;
  to: number;
  applied: string[];
  /** Where the copy made just before upgrading was saved, if there was data to copy. */
  copy: string | null;
}

export function addColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const present = db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column);
  if (!present) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

/** Everything 1.0 and 2.0 had, written so it is also safe on a database that already has it. */
const TABLES_2_0 = `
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
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY, text TEXT NOT NULL, created_at INTEGER NOT NULL, forgotten_at INTEGER
);
CREATE TABLE IF NOT EXISTS nudges (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL);
`;

const COLUMNS_2_0: [table: string, column: string, definition: string][] = [
  ['tasks', 'repeat', "TEXT NOT NULL DEFAULT ''"],
  ['tasks', 'repeat_day', 'INTEGER'],
  ['tasks', 'spawned_from', 'TEXT'],
  ['tasks', 'reminded', 'TEXT'],
  ['tasks', 'done_at', 'INTEGER'],
  ['calls', 'kind', "TEXT NOT NULL DEFAULT ''"],
];

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'the tables Uncooked 2.0 had',
    up(db) {
      db.exec(TABLES_2_0);
      for (const [table, column, definition] of COLUMNS_2_0) addColumn(db, table, column, definition);
    },
  },
  {
    version: 2,
    name: 'usage ledger and where a task came from',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS usage (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          kind TEXT NOT NULL,
          route TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          input_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          usd REAL NOT NULL DEFAULT 0,
          ms INTEGER NOT NULL DEFAULT 0,
          ok INTEGER NOT NULL DEFAULT 1,
          estimated INTEGER NOT NULL DEFAULT 0,
          source TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS usage_at ON usage(at);
      `);
      addColumn(db, 'tasks', 'client_id', 'TEXT');
      addColumn(db, 'tasks', 'source', "TEXT NOT NULL DEFAULT 'user'");
      addColumn(db, 'tasks', 'source_ref', 'TEXT');
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS tasks_client_id ON tasks(client_id) WHERE client_id IS NOT NULL');
    },
  },
  {
    version: 3,
    name: 'memory 2.0: kinds, categories, sources, search',
    up(db) {
      addColumn(db, 'memories', 'kind', "TEXT NOT NULL DEFAULT 'long'");
      addColumn(db, 'memories', 'category', "TEXT NOT NULL DEFAULT ''");
      addColumn(db, 'memories', 'source', "TEXT NOT NULL DEFAULT 'user'");
      addColumn(db, 'memories', 'source_ref', 'TEXT');
      addColumn(db, 'memories', 'updated_at', 'INTEGER');
      addColumn(db, 'memories', 'expires_at', 'INTEGER');
      addColumn(db, 'memories', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
      // Waiting for the person to say yes, when automatic memory is set to "ask first".
      addColumn(db, 'memories', 'pending', 'INTEGER NOT NULL DEFAULT 0');
      // Keyed by our own id, not the table's rowid: VACUUM (used for every backup) may renumber rowids.
      db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(id UNINDEXED, text, category, tokenize = 'porter unicode61');
        INSERT INTO memories_fts (id, text, category) SELECT id, text, category FROM memories;
        CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
          INSERT INTO memories_fts (id, text, category) VALUES (new.id, new.text, new.category);
        END;
        CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
          DELETE FROM memories_fts WHERE id = old.id;
        END;
        CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF text, category ON memories BEGIN
          DELETE FROM memories_fts WHERE id = old.id;
          INSERT INTO memories_fts (id, text, category) VALUES (new.id, new.text, new.category);
        END;
      `);
    },
  },
  {
    version: 4,
    name: 'plans that wait for approval, with an undo log',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS proposals (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          reason TEXT NOT NULL DEFAULT '',
          steps TEXT NOT NULL,
          needs_approval INTEGER NOT NULL,
          status TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'lyra',
          message_id TEXT,
          error TEXT,
          created_at INTEGER NOT NULL,
          decided_at INTEGER,
          finished_at INTEGER,
          expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS proposals_status ON proposals(status, created_at);
      `);
    },
  },
  {
    version: 5,
    name: 'say why the auto router picked a model',
    up(db) {
      db.exec('ALTER TABLE messages ADD COLUMN route_note TEXT');
    },
  },
  {
    version: 6,
    name: 'spaces: school, work and the rest, each with its own tasks and instructions',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS spaces (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          instructions TEXT NOT NULL DEFAULT '',
          template TEXT,
          position INTEGER NOT NULL,
          shared INTEGER NOT NULL DEFAULT 0,
          archived_at INTEGER,
          created_at INTEGER NOT NULL
        );
        ALTER TABLE tasks ADD COLUMN space_id TEXT;
        ALTER TABLE memories ADD COLUMN space_id TEXT;
        CREATE INDEX IF NOT EXISTS tasks_space ON tasks(space_id);
      `);
    },
  },
  {
    version: 7,
    name: 'automations with a run history that stops anything firing twice',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS automations (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 0,
          enabled_at INTEGER,
          trigger TEXT NOT NULL,
          conditions TEXT NOT NULL DEFAULT '[]',
          actions TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_run_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS automation_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          automation_id TEXT NOT NULL,
          key TEXT NOT NULL,
          at INTEGER NOT NULL,
          status TEXT NOT NULL,
          detail TEXT NOT NULL DEFAULT '',
          UNIQUE (automation_id, key)
        );
        CREATE INDEX IF NOT EXISTS automation_runs_at ON automation_runs(at);
      `);
    },
  },
  {
    version: 8,
    name: 'vault: uploaded documents, their text in pieces, and full-text search over them',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS vault_docs (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL,
          mime TEXT NOT NULL,
          bytes INTEGER NOT NULL,
          sha256 TEXT NOT NULL,
          text_sha TEXT,
          pages INTEGER,
          chars INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          warnings TEXT NOT NULL DEFAULT '[]',
          category TEXT NOT NULL DEFAULT '',
          tags TEXT NOT NULL DEFAULT '[]',
          space_id TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS vault_docs_sha ON vault_docs(sha256);
        CREATE INDEX IF NOT EXISTS vault_docs_space ON vault_docs(space_id);
        CREATE TABLE IF NOT EXISTS vault_chunks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          doc_id TEXT NOT NULL,
          ord INTEGER NOT NULL,
          page INTEGER,
          text TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS vault_chunks_doc ON vault_chunks(doc_id, ord);
        CREATE VIRTUAL TABLE IF NOT EXISTS vault_fts USING fts5(chunk_id UNINDEXED, text, tokenize = 'porter unicode61');
        CREATE TRIGGER IF NOT EXISTS vault_chunks_ai AFTER INSERT ON vault_chunks BEGIN
          INSERT INTO vault_fts (chunk_id, text) VALUES (new.id, new.text);
        END;
        CREATE TRIGGER IF NOT EXISTS vault_chunks_ad AFTER DELETE ON vault_chunks BEGIN
          DELETE FROM vault_fts WHERE chunk_id = old.id;
        END;
      `);
    },
  },
  {
    version: 9,
    name: 'school: classes, graded items, flashcards with spaced repetition, study guides and sessions',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS school_classes (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          teacher TEXT NOT NULL DEFAULT '',
          term TEXT NOT NULL DEFAULT '',
          grading TEXT NOT NULL DEFAULT '[]',
          notes TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS school_items (
          id TEXT PRIMARY KEY,
          class_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          due TEXT,
          category TEXT NOT NULL DEFAULT '',
          earned REAL,
          possible REAL,
          task_id TEXT,
          source_ref TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS school_items_class ON school_items(class_id, due);
        CREATE TRIGGER IF NOT EXISTS school_items_task_gone AFTER DELETE ON tasks BEGIN
          UPDATE school_items SET task_id = NULL WHERE task_id = old.id;
        END;
        CREATE TABLE IF NOT EXISTS school_docs (
          class_id TEXT NOT NULL,
          doc_id TEXT NOT NULL,
          PRIMARY KEY (class_id, doc_id)
        );
        CREATE TABLE IF NOT EXISTS school_cards (
          id TEXT PRIMARY KEY,
          class_id TEXT NOT NULL,
          front TEXT NOT NULL,
          back TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT '',
          quote TEXT NOT NULL DEFAULT '',
          doc_id TEXT,
          ease REAL NOT NULL DEFAULT 2.5,
          interval INTEGER NOT NULL DEFAULT 0,
          reps INTEGER NOT NULL DEFAULT 0,
          lapses INTEGER NOT NULL DEFAULT 0,
          due TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS school_cards_class ON school_cards(class_id, due);
        CREATE TRIGGER IF NOT EXISTS school_docs_doc_gone AFTER DELETE ON vault_docs BEGIN
          DELETE FROM school_docs WHERE doc_id = old.id;
          UPDATE school_cards SET doc_id = NULL WHERE doc_id = old.id;
        END;
        CREATE TABLE IF NOT EXISTS school_guides (
          id TEXT PRIMARY KEY,
          class_id TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          sources TEXT NOT NULL DEFAULT '[]',
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS school_sessions (
          id TEXT PRIMARY KEY,
          class_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          ended_at INTEGER,
          summary TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS school_reviews (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          class_id TEXT NOT NULL,
          card_id TEXT NOT NULL,
          grade TEXT NOT NULL,
          session_id TEXT
        );
        CREATE INDEX IF NOT EXISTS school_reviews_at ON school_reviews(class_id, at);
      `);
    },
  },
  {
    version: 10,
    name: 'call history: when a call was picked up and ended, who made it, a note and a summary',
    up(db) {
      for (const [column, definition] of [
        ['started_at', 'INTEGER'],
        ['ended_at', 'INTEGER'],
        ['outgoing', 'INTEGER NOT NULL DEFAULT 0'],
        ['note', "TEXT NOT NULL DEFAULT ''"],
        ['summary', "TEXT NOT NULL DEFAULT ''"],
      ] as const) addColumn(db, 'calls', column, definition);
      db.exec('CREATE INDEX IF NOT EXISTS calls_status_at ON calls(status, at)');
    },
  },
  {
    version: 11,
    name: 'calendar feeds: sources (links kept sealed) and the events read from them',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS calendar_sources (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL,
          ciphertext BLOB,
          iv BLOB,
          tag BLOB,
          host TEXT NOT NULL DEFAULT '',
          digest TEXT NOT NULL DEFAULT '',
          last_sync INTEGER,
          last_error TEXT NOT NULL DEFAULT '',
          event_count INTEGER NOT NULL DEFAULT 0,
          skipped INTEGER NOT NULL DEFAULT 0,
          partial INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS calendar_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          source_id TEXT NOT NULL,
          uid TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL,
          start INTEGER NOT NULL,
          end INTEGER,
          all_day INTEGER NOT NULL DEFAULT 0,
          location TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS calendar_events_start ON calendar_events(start);
        CREATE INDEX IF NOT EXISTS calendar_events_source ON calendar_events(source_id);
        CREATE TRIGGER IF NOT EXISTS calendar_source_gone AFTER DELETE ON calendar_sources BEGIN
          DELETE FROM calendar_events WHERE source_id = old.id;
        END;
      `);
    },
  },
];

export const LATEST_VERSION = MIGRATIONS.at(-1)!.version;

export function schemaVersion(db: DatabaseSync): number {
  const table = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'`).get();
  if (!table) return 0;
  const row = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number | null };
  return row.version ?? 0;
}

const hasData = (db: DatabaseSync): boolean =>
  Boolean(
    db
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' LIMIT 1`)
      .get(),
  );

const KEEP_COPIES = 3;

/** Saves the database as it is now, next to itself, and forgets the oldest copies. */
function copyBeforeUpgrade(db: DatabaseSync, file: string, target: number): string {
  const copy = `${file}.before-v${target}`;
  rmSync(copy, { force: true });
  db.prepare('VACUUM INTO ?').run(copy);
  const dir = path.dirname(file);
  const stem = `${path.basename(file)}.before-v`;
  const copies = readdirSync(dir)
    .filter((name) => name.startsWith(stem))
    .map((name) => ({ name, version: Number(name.slice(stem.length)) }))
    .filter((c) => Number.isInteger(c.version))
    .sort((a, b) => b.version - a.version);
  for (const old of copies.slice(KEEP_COPIES)) rmSync(path.join(dir, old.name), { force: true });
  return copy;
}

export function migrate(
  db: DatabaseSync,
  options: { file?: string; migrations?: Migration[]; now?: number } = {},
): MigrationResult {
  const migrations = options.migrations ?? MIGRATIONS;
  const latest = migrations.at(-1)?.version ?? 0;
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)');
  const from = schemaVersion(db);
  if (from > latest) {
    throw new Error(
      `This data was saved by a newer Uncooked (database version ${from}; this one understands up to ${latest}). ` +
        'Update the app, or restore a backup from before the upgrade.',
    );
  }
  const pending = migrations.filter((m) => m.version > from).sort((a, b) => a.version - b.version);
  if (pending.length === 0) return { from, to: from, applied: [], copy: null };

  // Pass `file` for a real database, so the copy can be saved next to it.
  const copy = options.file && hasData(db) ? copyBeforeUpgrade(db, options.file, latest) : null;
  const applied: string[] = [];
  for (const step of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      step.up(db);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        step.version, step.name, options.now ?? Date.now(),
      );
      db.exec('COMMIT');
      applied.push(step.name);
    } catch (error) {
      db.exec('ROLLBACK');
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Upgrading the database failed at step ${step.version} (${step.name}): ${reason}. ` +
          `Nothing from that step was kept.${copy ? ` A copy from before the upgrade is at ${copy}.` : ''}`,
        { cause: error },
      );
    }
  }
  return { from, to: latest, applied, copy };
}
