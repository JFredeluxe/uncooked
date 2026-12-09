// Spaces: School, Work, Home and so on. Each can have its own tasks, project notes and
// instructions for Lyra. Nothing is ever lost by moving between them: "All" shows everything.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const MAX_SPACES = 20;
export const MAX_NAME = 40;
export const MAX_INSTRUCTIONS = 1500;

export interface Space {
  id: string;
  name: string;
  /** Written by the owner, for Lyra to follow while in this space. */
  instructions: string;
  template: string | null;
  position: number;
  /** When true, Lyra can use this space's tasks and notes while you are in another space. */
  shared: boolean;
  archivedAt: number | null;
  createdAt: number;
}

interface Row {
  id: string; name: string; instructions: string; template: string | null; position: number;
  shared: number; archived_at: number | null; created_at: number;
}

const toSpace = (r: Row): Space => ({
  id: r.id, name: r.name, instructions: r.instructions, template: r.template, position: r.position,
  shared: r.shared === 1, archivedAt: r.archived_at, createdAt: r.created_at,
});

export interface SpaceTemplate {
  id: string;
  name: string;
  blurb: string;
  instructions: string;
}

export const SPACE_TEMPLATES: readonly SpaceTemplate[] = [
  {
    id: 'school', name: 'School', blurb: 'Classes, assignments, exams',
    instructions:
      'This is for school. Help me understand and plan my work, and quiz me, rather than writing anything I would hand in. ' +
      'Break big assignments into small steps with dates, and remind me about exams early.',
  },
  {
    id: 'work', name: 'Work', blurb: 'Projects, meetings, deadlines',
    instructions: 'This is for work. Keep replies short and professional. Flag anything that blocks someone else first.',
  },
  {
    id: 'home', name: 'Home', blurb: 'Chores, bills, errands',
    instructions: 'This is for home life: chores, bills and errands. Group errands that can happen in one trip.',
  },
  {
    id: 'health', name: 'Health', blurb: 'Appointments, habits, routines',
    instructions: 'This is for health and habits. Be encouraging, never judgmental, and never give medical advice. Suggest asking a professional.',
  },
  {
    id: 'personal', name: 'Personal', blurb: 'Everything else that is yours',
    instructions: '',
  },
];

export class SpaceError extends Error {}

/**
 * Whether something in `itemSpace` is shown while `active` is selected (null means "All").
 * Things with no space show everywhere. Archived spaces stay out of sight everywhere.
 */
export function visibleIn(active: string | null, spaces: readonly Space[], itemSpace: string | null): boolean {
  if (itemSpace === null) return true;
  const space = spaces.find((s) => s.id === itemSpace);
  if (!space || space.archivedAt !== null) return false;
  if (active === null || active === itemSpace) return true;
  return space.shared;
}

const clean = (name: string): string => name.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME);

export class Spaces {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  list(options: { includeArchived?: boolean } = {}): Space[] {
    const rows = this.db
      .prepare(`SELECT * FROM spaces ${options.includeArchived ? '' : 'WHERE archived_at IS NULL'} ORDER BY position, created_at`)
      .all() as unknown as Row[];
    return rows.map(toSpace);
  }

  get(id: string): Space | null {
    const row = this.db.prepare('SELECT * FROM spaces WHERE id = ?').get(id) as Row | undefined;
    return row ? toSpace(row) : null;
  }

  byName(name: string): Space | null {
    const wanted = clean(name).toLowerCase();
    return this.list().find((s) => s.name.toLowerCase() === wanted) ?? null;
  }

  private assertName(name: string, exceptId?: string): string {
    const value = clean(name);
    if (!value) throw new SpaceError('Give the space a name.');
    const clash = this.list({ includeArchived: true }).find((s) => s.id !== exceptId && s.name.toLowerCase() === value.toLowerCase());
    if (clash) throw new SpaceError(`You already have a space called ${clash.name}.`);
    return value;
  }

  create(input: { name?: string; instructions?: string; template?: string; shared?: boolean }, now = Date.now()): Space {
    const template = SPACE_TEMPLATES.find((t) => t.id === input.template);
    if (input.template && !template) throw new SpaceError('That template does not exist.');
    if (this.list({ includeArchived: true }).length >= MAX_SPACES) throw new SpaceError(`That's ${MAX_SPACES} spaces, which is the limit. Delete one you don't use.`);
    const name = this.assertName(input.name ?? template?.name ?? '');
    const instructions = (input.instructions ?? template?.instructions ?? '').trim().slice(0, MAX_INSTRUCTIONS);
    const position = (this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM spaces').get() as { next: number }).next;
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO spaces (id, name, instructions, template, position, shared, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, name, instructions, template?.id ?? null, position, input.shared ? 1 : 0, now);
    return this.get(id)!;
  }

  update(id: string, patch: { name?: string; instructions?: string; shared?: boolean }): Space | null {
    const current = this.get(id);
    if (!current) return null;
    const name = patch.name === undefined ? current.name : this.assertName(patch.name, id);
    const instructions = patch.instructions === undefined ? current.instructions : patch.instructions.trim().slice(0, MAX_INSTRUCTIONS);
    this.db
      .prepare('UPDATE spaces SET name = ?, instructions = ?, shared = ? WHERE id = ?')
      .run(name, instructions, (patch.shared ?? current.shared) ? 1 : 0, id);
    return this.get(id);
  }

  /** The given order wins; any space left out keeps its place after them. */
  reorder(ids: string[]): void {
    const all = this.list({ includeArchived: true });
    const known = new Set(all.map((s) => s.id));
    const first = [...new Set(ids)].filter((id) => known.has(id));
    const rest = all.map((s) => s.id).filter((id) => !first.includes(id));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      [...first, ...rest].forEach((id, index) => this.db.prepare('UPDATE spaces SET position = ? WHERE id = ?').run(index, id));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** Archiving hides a space and its things everywhere. Nothing is deleted, and it can come back. */
  archive(id: string, on: boolean, now = Date.now()): Space | null {
    if (!this.get(id)) return null;
    this.db.prepare('UPDATE spaces SET archived_at = ? WHERE id = ?').run(on ? now : null, id);
    return this.get(id);
  }

  /**
   * Removes a space. Its tasks and notes either move out to "no space" (the default,
   * so nothing is lost by accident) or are deleted with it.
   */
  remove(id: string, items: 'move' | 'delete'): { tasks: number; memories: number } | null {
    if (!this.get(id)) return null;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let tasks: number;
      let memories: number;
      if (items === 'delete') {
        tasks = Number(this.db.prepare('DELETE FROM tasks WHERE space_id = ?').run(id).changes);
        memories = Number(this.db.prepare('DELETE FROM memories WHERE space_id = ?').run(id).changes);
      } else {
        tasks = Number(this.db.prepare('UPDATE tasks SET space_id = NULL WHERE space_id = ?').run(id).changes);
        memories = Number(this.db.prepare('UPDATE memories SET space_id = NULL WHERE space_id = ?').run(id).changes);
      }
      this.db.prepare('DELETE FROM spaces WHERE id = ?').run(id);
      this.db.exec('COMMIT');
      return { tasks, memories };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
