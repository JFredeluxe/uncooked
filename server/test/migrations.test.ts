import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkDatabase } from '../src/cloud.ts';
import { Vault } from '../src/crypto.ts';
import { LATEST_VERSION, MIGRATIONS, migrate, schemaVersion, type Migration } from '../src/migrations.ts';
import { Store } from '../src/store.ts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'uncooked-migrate-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const open = () => new DatabaseSync(path.join(dir, 'lyra.db'));

/** What Uncooked 2.0 left on disk: its tables, and no record of any version. */
const databaseFrom2 = (): DatabaseSync => {
  const db = open();
  migrate(db, { migrations: [MIGRATIONS[0]!] });
  db.exec('DROP TABLE schema_migrations');
  db.prepare('INSERT INTO tasks (id, title, note, due, done, created_at, repeat) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    't1', 'Econ quiz', 'ch 4', '2027-01-05T11:00:00-05:00', 0, 1000, 'weekly',
  );
  db.prepare('INSERT INTO memories (id, text, created_at) VALUES (?, ?, ?)').run('m1', 'likes mornings off', 2000);
  db.prepare("INSERT INTO messages (id, role, text, status, created_at) VALUES ('x', 'user', 'hey lyra', 'ok', 3000)").run();
  db.prepare("INSERT INTO spend (month, usd) VALUES ('2026-12', 1.25)").run();
  return db;
};

describe('database upgrades', () => {
  it('builds a fresh database at the latest version, and a second start changes nothing', () => {
    const db = open();
    const first = migrate(db, { file: path.join(dir, 'lyra.db') });
    expect(first).toMatchObject({ from: 0, to: LATEST_VERSION, copy: null });
    expect(first.applied).toHaveLength(MIGRATIONS.length);
    const second = migrate(db, { file: path.join(dir, 'lyra.db') });
    expect(second).toMatchObject({ from: LATEST_VERSION, to: LATEST_VERSION, applied: [], copy: null });
    expect(schemaVersion(db)).toBe(LATEST_VERSION);
    db.close();
  });

  it('upgrades an Uncooked 2.0 database without losing anything, after saving a copy', () => {
    const old = databaseFrom2();
    const result = migrate(old, { file: path.join(dir, 'lyra.db') });
    expect(result.from).toBe(0);
    expect(result.to).toBe(LATEST_VERSION);
    expect(old.prepare('SELECT title, note, repeat, source FROM tasks').get()).toMatchObject({
      title: 'Econ quiz', note: 'ch 4', repeat: 'weekly', source: 'user',
    });
    expect(old.prepare('SELECT text FROM memories').get()).toMatchObject({ text: 'likes mornings off' });
    expect(old.prepare('SELECT text FROM messages').get()).toMatchObject({ text: 'hey lyra' });
    expect(old.prepare('SELECT usd FROM spend').get()).toMatchObject({ usd: 1.25 });
    old.close();

    // The copy is a whole, healthy database in the shape it had before.
    expect(result.copy).toMatch(/lyra\.db\.before-v\d+/);
    expect(existsSync(result.copy!)).toBe(true);
    expect(checkDatabase(result.copy!).tables).toBeGreaterThan(5);
    const before = new DatabaseSync(result.copy!, { readOnly: true });
    expect(before.prepare('SELECT COUNT(*) AS n FROM pragma_table_info(?) WHERE name = ?').get('tasks', 'source')).toMatchObject({ n: 0 });
    expect(before.prepare('SELECT title FROM tasks').get()).toMatchObject({ title: 'Econ quiz' });
    before.close();
  });

  it('upgrades the oldest shape too: tasks and calls from before repeats and call kinds', () => {
    const db = open();
    db.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', due TEXT,
        done INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE TABLE calls (id TEXT PRIMARY KEY, reason TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO tasks (id, title, created_at) VALUES ('a', 'Rent', 1);
      INSERT INTO calls (id, reason, at, status, created_at) VALUES ('c', 'dentist', 5, 'scheduled', 1);
    `);
    migrate(db);
    expect(db.prepare('SELECT title, repeat, source FROM tasks').get()).toMatchObject({ title: 'Rent', repeat: '', source: 'user' });
    expect(db.prepare('SELECT reason, kind FROM calls').get()).toMatchObject({ reason: 'dentist', kind: '' });
    db.close();
  });

  it('keeps only the newest few pre-upgrade copies', () => {
    const db = open();
    migrate(db);
    db.prepare('INSERT INTO tasks (id, title, created_at) VALUES (?, ?, ?)').run('t', 'x', 1);
    const stepsUpTo = (last: number): Migration[] => [
      ...MIGRATIONS,
      ...Array.from({ length: last - LATEST_VERSION }, (_, i) => ({
        version: LATEST_VERSION + 1 + i, name: `step ${LATEST_VERSION + 1 + i}`, up: () => {},
      })),
    ];
    for (let last = LATEST_VERSION + 1; last <= LATEST_VERSION + 5; last++) {
      migrate(db, { file: path.join(dir, 'lyra.db'), migrations: stepsUpTo(last) });
    }
    db.close();
    // Numeric order: as text, "v10" would sort before "v9" once versions reach two digits.
    const copies = readdirSync(dir)
      .filter((name) => name.includes('.before-v'))
      .sort((a, b) => Number(a.split('.before-v')[1]) - Number(b.split('.before-v')[1]));
    expect(copies).toEqual([LATEST_VERSION + 3, LATEST_VERSION + 4, LATEST_VERSION + 5].map((v) => `lyra.db.before-v${v}`));
  });

  it('rolls a failing step back completely and says what went wrong', () => {
    const old = databaseFrom2();
    const steps: Migration[] = [
      ...MIGRATIONS,
      {
        version: LATEST_VERSION + 1,
        name: 'a step that breaks half way',
        up(db) {
          db.exec('CREATE TABLE half_done (id TEXT)');
          db.exec('INSERT INTO nothing_here VALUES (1)');
        },
      },
    ];
    expect(() => migrate(old, { file: path.join(dir, 'lyra.db'), migrations: steps })).toThrow(
      /failed at step \d+ \(a step that breaks half way\).*Nothing from that step was kept.*before-v/s,
    );
    expect(old.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'half_done'").get()).toMatchObject({ n: 0 });
    // The steps before it stayed, and the broken one can be tried again after a fix.
    expect(schemaVersion(old)).toBe(LATEST_VERSION);
    expect(old.prepare('SELECT title FROM tasks').get()).toMatchObject({ title: 'Econ quiz' });
    old.close();
  });

  it('refuses a database saved by a newer Uncooked instead of guessing', () => {
    const db = open();
    migrate(db);
    db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(LATEST_VERSION + 5, 'from the future', 1);
    expect(() => migrate(db)).toThrow(/saved by a newer Uncooked/);
    db.close();
  });

  it('only ever adds: no step drops or renames, so going back to 2.0 still works', () => {
    // A rollback to 2.0 runs old code on the new database. That is safe only if
    // nothing it relies on was taken away, so steps may add and nothing else.
    for (const step of MIGRATIONS.slice(1)) {
      // Triggers have to delete from their search table when a note goes; that is not taking anything away.
      const source = step.up.toString().replace(/CREATE TRIGGER[\s\S]*?END;/gi, '');
      expect(source, step.name).not.toMatch(/DROP\s+(TABLE|COLUMN|INDEX)|RENAME\s+(TO|COLUMN)|DELETE\s+FROM/i);
    }
  });

  it('is what the Store runs, so a server started on a 2.0 database just works', () => {
    const old = databaseFrom2();
    old.close();
    const store = new Store(dir, new Vault(dir, 'a-secret'));
    expect(store.upgrade.to).toBe(LATEST_VERSION);
    expect(store.listTasks()[0]).toMatchObject({ title: 'Econ quiz', repeat: 'weekly', source: 'user', sourceRef: null });
    expect(store.listMemories()[0]).toMatchObject({ text: 'likes mornings off' });
    expect(store.spent('2026-12')).toBe(1.25);
    store.db.close();
    // Starting it again is a no-op.
    const again = new Store(dir, new Vault(dir, 'a-secret'));
    expect(again.upgrade.applied).toEqual([]);
    again.db.close();
  });
});
