// What the School screens ask for, put together from the pieces: classes and items
// (school.ts), the tasks they turn into, the Vault, and the study material generator.
import { z } from 'zod';
import { classGrade, needed, type Category, type ClassGrade, type NeededResult } from './grades.ts';
import { School, SchoolError, ItemInput, ItemPatch, type Card, type Item, type SchoolClass } from './school.ts';
import { adaptiveSet, examPlan, previews, type Grade, type Progress, type StudyBlock } from './srs.ts';
import { generateCards, generateGuide, type Completer, type Excerpt } from './study-gen.ts';
import type { Store } from './store.ts';
import { scanSyllabus, type ScanResult } from './syllabus.ts';
import { dateOf, wallIn } from './time.ts';
import type { Task } from './types.ts';

/** How much text from the documents one request may send to the model. */
const MAX_EXCERPT_CHARS = 14_000;
export const MAX_CARDS_AT_ONCE = 20;

export interface ItemView extends Item {
  /** True once the task is ticked off, or a score is in. */
  done: boolean;
}

export interface ClassView extends SchoolClass {
  grade: ClassGrade;
  cards: Progress;
  studiedThisWeek: number;
  studyDays: number;
  /** Not done yet, with a date, soonest first. */
  next: ItemView[];
  openItems: number;
}

export const ApplyScan = z.object({
  items: z.array(z.object({
    title: z.string().trim().min(1).max(200),
    kind: z.enum(['assignment', 'exam', 'quiz', 'project']),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    label: z.string().trim().max(200).default(''),
  })).max(80).default([]),
  /** Sets the grading list when given. */
  grading: z.array(z.object({ name: z.string().trim().min(1).max(40), weight: z.number().min(0).max(100) })).max(12).optional(),
});

export class SchoolService {
  constructor(private readonly store: Store, private readonly complete: () => Completer) {}

  get school(): School {
    return this.store.school;
  }

  today(now = Date.now()): string {
    return dateOf(wallIn(now, this.store.timeZone()));
  }

  /** New school tasks go to the School space when there is one. */
  private spaceId(): string | null {
    return this.store.spaces.list().find((s) => s.template === 'school')?.id ?? null;
  }

  private tasks(): Map<string, Task> {
    return new Map(this.store.listTasks().map((t) => [t.id, t]));
  }

  private view(item: Item, tasks: Map<string, Task>): ItemView {
    const task = item.taskId ? tasks.get(item.taskId) : undefined;
    return { ...item, done: item.earned !== null || Boolean(task?.done) };
  }

  items(classId?: string): ItemView[] {
    const tasks = this.tasks();
    return this.school.items(classId).map((i) => this.view(i, tasks));
  }

  classView(c: SchoolClass, items: ItemView[], now = Date.now()): ClassView {
    const mine = items.filter((i) => i.classId === c.id);
    const today = this.today(now);
    const progress = this.school.progress(c.id, today, now);
    const open = mine.filter((i) => !i.done);
    return {
      ...c,
      grade: classGrade(c.grading, mine),
      cards: progress.cards,
      studiedThisWeek: progress.studiedThisWeek,
      studyDays: progress.studyDays,
      next: open.filter((i) => i.due).slice(0, 3),
      openItems: open.length,
    };
  }

  /** Everything the School screen shows. */
  state(now = Date.now()): { today: string; classes: ClassView[]; items: ItemView[]; dueCards: number } {
    const items = this.items();
    return {
      today: this.today(now),
      classes: this.school.classes().map((c) => this.classView(c, items, now)),
      items,
      dueCards: this.school.dueCount(this.today(now)),
    };
  }

  // --- items and their tasks ---

  private taskTitle(c: SchoolClass, title: string): string {
    return title.toLowerCase().includes(c.name.toLowerCase()) ? title : `${c.name}: ${title}`;
  }

  /** An item with a date also becomes a task, so it gets reminders and shows up in Today. */
  addItem(input: z.infer<typeof ItemInput>, options: { source?: 'user' | 'syllabus'; now?: number } = {}): Item {
    const parsed = ItemInput.parse(input);
    const c = this.school.getClass(parsed.classId);
    if (!c) throw new SchoolError('That class does not exist.', 404);
    return this.store.transaction(() => {
      const task = parsed.due
        ? this.store.addTask({
            title: this.taskTitle(c, parsed.title), due: parsed.due, spaceId: this.spaceId(),
            source: options.source ?? 'user', sourceRef: parsed.sourceRef ?? null,
            note: parsed.kind === 'exam' || parsed.kind === 'quiz' ? 'Open School to plan studying for this.' : '',
          })
        : null;
      return this.school.addItem(parsed, task?.id ?? null, options.now);
    });
  }

  updateItem(id: string, patch: z.infer<typeof ItemPatch>): Item {
    const parsed = ItemPatch.parse(patch);
    // Not one transaction: updating a task has its own, and they can't be nested.
    const item = this.school.updateItem(id, parsed);
    const c = this.school.getClass(item.classId)!;
    if (item.taskId) {
      this.store.updateTask(item.taskId, { title: this.taskTitle(c, item.title), due: item.due });
    } else if (item.due) {
      const task = this.store.addTask({ title: this.taskTitle(c, item.title), due: item.due, spaceId: this.spaceId() });
      this.school.linkTask(item.id, task.id);
    }
    return this.school.getItem(id)!;
  }

  /** Removes the item, and its task if that is still open. A task already ticked off stays as a record. */
  removeItem(id: string): boolean {
    return this.store.transaction(() => {
      const item = this.school.removeItem(id);
      if (!item) return false;
      const task = item.taskId ? this.store.getTask(item.taskId) : null;
      if (task && !task.done) this.store.deleteTask(task.id);
      return true;
    });
  }

  // --- reading a syllabus ---

  /** Looks through a document for deadlines and grading weights. Saves nothing. */
  scan(classId: string, docId: string): ScanResult & { doc: { id: string; name: string }; already: string[]; hasGrading: boolean } {
    const c = this.school.getClass(classId);
    if (!c) throw new SchoolError('That class does not exist.', 404);
    const doc = this.store.library.get(docId);
    if (!doc) throw new SchoolError('That document is not in the Vault.', 404);
    if (doc.status !== 'ready') {
      throw new SchoolError(`${doc.name} has no readable text, so there is nothing to scan. ${doc.note}`.trim(), 422);
    }
    const result = scanSyllabus(this.store.library.text(docId), { docName: doc.name, today: this.today() });
    const already = result.candidates
      .filter((cand) => this.school.itemTwin(classId, cand.kind, cand.title, cand.date))
      .map((cand) => `${cand.kind}|${cand.title}|${cand.date}`);
    return { ...result, doc: { id: doc.id, name: doc.name }, already, hasGrading: c.grading.length > 0 };
  }

  /** Adds what the owner ticked in the review. Doing it twice does not double anything. */
  applyScan(classId: string, input: z.infer<typeof ApplyScan>): { added: Item[]; skipped: number; grading: Category[] } {
    const parsed = ApplyScan.parse(input);
    let c = this.school.getClass(classId);
    if (!c) throw new SchoolError('That class does not exist.', 404);
    // The grading list goes in first, so each item can be filed under its category.
    if (parsed.grading) c = this.school.updateClass(classId, { grading: parsed.grading });
    const added: Item[] = [];
    let skipped = 0;
    for (const entry of parsed.items) {
      if (this.school.itemTwin(classId, entry.kind, entry.title, entry.date)) { skipped++; continue; }
      try {
        added.push(this.addItem(
          { classId, kind: entry.kind, title: entry.title, due: entry.date, category: this.guessCategory(c, entry.kind, entry.title), sourceRef: entry.label || null },
          { source: 'syllabus' },
        ));
      } catch (error) {
        if (error instanceof SchoolError) { skipped++; continue; }
        throw error;
      }
    }
    return { added, skipped, grading: c.grading };
  }

  /** Puts an item in the grading category it most likely belongs to: a midterm in "Midterm", homework in "Homework". */
  private guessCategory(c: SchoolClass, kind: Item['kind'], title: string): string {
    const text = `${title} ${kind}`.toLowerCase();
    const direct = c.grading.find((g) => g.name.length >= 3 && text.includes(g.name.toLowerCase().replace(/\bs$/, '')));
    if (direct) return direct.name;
    const family: Record<Item['kind'], RegExp> = {
      exam: /exam|test|midterm|final/i, quiz: /quiz/i, project: /project|presentation|paper|portfolio/i, assignment: /homework|assignment|lab|problem|essay|reading|hw/i,
    };
    return c.grading.find((g) => family[kind].test(g.name))?.name ?? '';
  }

  // --- what is needed ---

  /** "What do I need on the final to finish on target?" */
  need(classId: string, target: number, next: { category: string; possible: number }): NeededResult {
    const c = this.school.getClass(classId);
    if (!c) throw new SchoolError('That class does not exist.', 404);
    return needed(c.grading, this.school.items(classId), target, next);
  }

  // --- flashcards and guides, made from the documents ---

  private excerptsFor(classId: string, options: { docIds?: string[]; topic?: string }): Excerpt[] {
    const c = this.school.getClass(classId);
    if (!c) throw new SchoolError('That class does not exist.', 404);
    const docIds = options.docIds?.length ? options.docIds : c.docIds;
    if (docIds.length === 0) throw new SchoolError('Add some of your Vault documents to this class first. Study material is made from them, and only from them.', 400);
    const docs = docIds.map((id) => this.store.library.get(id)).filter((d): d is NonNullable<typeof d> => d !== null && d.status === 'ready');
    if (docs.length === 0) throw new SchoolError('None of those documents have readable text, so there is nothing to study from. Add a typed or text-based copy.', 422);
    const ids = docs.map((d) => d.id);
    const hits = options.topic
      ? this.store.library.search(options.topic, { docIds: ids, limit: 10 }).hits
      : this.store.library.excerpts(ids, MAX_EXCERPT_CHARS);
    if (hits.length === 0) throw new SchoolError(`Nothing in those documents mentions "${options.topic}". Try a different word from the material.`, 404);
    let total = 0;
    const out: Excerpt[] = [];
    for (const h of hits) {
      if (total + h.text.length > MAX_EXCERPT_CHARS && out.length > 0) break;
      total += h.text.length;
      out.push({ label: h.label, text: h.text });
    }
    return out;
  }

  async makeCards(
    classId: string, options: { docIds?: string[]; topic?: string; count?: number },
  ): Promise<{ added: Card[]; skipped: number; dropped: number }> {
    const c = this.school.getClass(classId)!;
    const excerpts = this.excerptsFor(classId, options);
    const made = await generateCards(this.complete(), excerpts, { count: Math.min(Math.max(options.count ?? 10, 1), MAX_CARDS_AT_ONCE), className: c.name });
    if (made.cards.length === 0) {
      throw new SchoolError(
        made.dropped > 0
          ? `I couldn't make cards I could tie back to your documents (${made.dropped} didn't match the text), so I made none. Try again or pick a clearer document.`
          : 'I could not make any cards from that. Try a different topic or document.',
        422,
      );
    }
    const docByLabel = new Map(this.store.library.list().map((d) => [d.name, d.id]));
    const result = this.school.addCards(
      classId,
      made.cards.map((card) => ({ ...card, docId: docByLabel.get(card.source.replace(/, p\. \d+$/, '')) ?? null })),
      this.today(),
    );
    return { ...result, dropped: made.dropped };
  }

  async makeGuide(classId: string, options: { docIds?: string[]; topic?: string }) {
    const c = this.school.getClass(classId)!;
    const excerpts = this.excerptsFor(classId, options);
    const made = await generateGuide(this.complete(), excerpts, { className: c.name, topic: options.topic });
    if (made.points === 0) {
      throw new SchoolError("I couldn't write a guide I could tie back to your documents, so I made none. Try again or pick a clearer document.", 422);
    }
    const guide = this.school.addGuide(classId, made);
    return { guide, dropped: made.dropped };
  }

  // --- practising ---

  quiz(classId: string, count: number): { cards: (Card & { next: Record<Grade, number> })[]; due: number } {
    const today = this.today();
    const all = this.school.cards({ classId });
    return {
      cards: adaptiveSet(all, Math.min(Math.max(count, 1), 30), today).map((card) => ({ ...card, next: previews(card, today) })),
      due: all.filter((c) => c.due <= today).length,
    };
  }

  // --- planning ---

  /** A calm plan for each exam or quiz in the next month. */
  plan(options: { classId?: string; minutes?: number } = {}): { item: ItemView; blocks: StudyBlock[] }[] {
    const today = this.today();
    const limit = Date.parse(`${today}T00:00:00Z`) + 31 * 86_400_000;
    return this.items(options.classId)
      .filter((i) => (i.kind === 'exam' || i.kind === 'quiz') && i.due && !i.done && i.due > today && Date.parse(`${i.due}T00:00:00Z`) <= limit)
      .map((item) => ({ item, blocks: examPlan({ title: item.title, date: item.due! }, today, { minutes: options.minutes }) }))
      .filter((p) => p.blocks.length > 0);
  }

  /** Turns a plan into tasks, once. Rest days are left out. */
  applyPlan(itemId: string, minutes?: number): { added: number } {
    const item = this.school.getItem(itemId);
    if (!item?.due) throw new SchoolError('That item has no date to plan towards.', 404);
    const today = this.today();
    const c = this.school.getClass(item.classId)!;
    let added = 0;
    this.store.transaction(() => {
      for (const block of examPlan({ title: item.title, date: item.due! }, today, { minutes })) {
        if (block.kind === 'rest') continue;
        const title = `${c.name}: ${block.title} (${block.minutes} min)`;
        if (this.store.openTwin(title, block.date)) continue;
        this.store.addTask({ title, due: block.date, spaceId: this.spaceId(), sourceRef: `Study plan for ${item.title}` });
        added++;
      }
    });
    return { added };
  }
}
