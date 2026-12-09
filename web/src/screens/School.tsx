// School: your classes, what is due in them, how they are going, and ways to study.
// Kept gentle on purpose. There are no streaks and nothing turns red because of what you haven't done.
import { Button, NavigationBar, SegmentedControl } from '@onlymoein/liquidglass';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, errorText } from '../api.ts';
import { ConfirmButton, Pane, useToast } from '../components/ui.tsx';
import { dueLabel } from '../format.ts';
import { Icon } from '../icons.tsx';
import type { Task } from '../types.ts';
import { Files, useVaultDocs } from './school/Files.tsx';
import { Grades } from './school/Grades.tsx';
import { isDone, KIND_NAMES, percent, type ClassDetail, type ClassView, type SchoolState } from './school/shared.ts';
import { Study } from './school/Study.tsx';
import { Work } from './school/Work.tsx';

const SECTIONS = [
  { value: 'work', label: 'Work' },
  { value: 'grades', label: 'Grades' },
  { value: 'study', label: 'Study' },
  { value: 'files', label: 'Files' },
];
type Section = 'work' | 'grades' | 'study' | 'files';

function AddClass({ onAdded }: { onAdded: (id: string) => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [teacher, setTeacher] = useState('');
  const [term, setTerm] = useState('');

  const add = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const { class: made } = await api<{ class: { id: string } }>('POST', '/api/school/classes', { name, teacher, term });
      setName('');
      setTeacher('');
      setTerm('');
      onAdded(made.id);
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <form className="space-editor" onSubmit={add} aria-label="Add a class">
      <label className="field">
        Class name
        <input className="field-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="Intro to Economics" aria-label="Class name" />
      </label>
      <div className="school-two">
        <label className="field">
          Teacher
          <input className="field-input" value={teacher} maxLength={60} onChange={(e) => setTeacher(e.target.value)} aria-label="Teacher" />
        </label>
        <label className="field">
          Term
          <input className="field-input" value={term} maxLength={40} onChange={(e) => setTerm(e.target.value)} placeholder="Fall 2026" aria-label="Term" />
        </label>
      </div>
      <div className="space-actions"><button className="pill" disabled={!name.trim()}>Add class</button></div>
    </form>
  );
}

function ClassRow({ c, onOpen }: { c: ClassView; onOpen: () => void }) {
  const next = c.next[0];
  return (
    <li>
      <button type="button" className="row-button school-class" onClick={onOpen} aria-label={`Open ${c.name}`}>
        <span className="grow">
          <strong>{c.name}</strong>
          <span className="small muted block">{[c.teacher, c.term].filter(Boolean).join(' · ') || 'No details yet'}</span>
          {next && <span className="small block">Next: {next.title}, {next.due ? dueLabel(next.due) : ''}</span>}
          {c.cards.due > 0 && <span className="small muted block">{c.cards.due} card{c.cards.due === 1 ? '' : 's'} to practise</span>}
        </span>
        <span className="school-pct" aria-label={`Grade: ${percent(c.grade.percent)}`}>{c.grade.percent === null ? '–' : `${c.grade.percent}%`}</span>
      </button>
    </li>
  );
}

function Detail({ id, tasks, vaultRevision, revision, onBack }: { id: string; tasks: Task[]; vaultRevision: number; revision: number; onBack: () => void }) {
  const toast = useToast();
  const [detail, setDetail] = useState<ClassDetail | null>(null);
  const [section, setSection] = useState<Section>('work');
  const [reviewing, setReviewing] = useState(false);
  const docs = useVaultDocs(vaultRevision);
  // Once this class is being deleted, there is nothing more to load for it.
  const deleting = useRef(false);

  const load = useCallback(() => {
    if (deleting.current) return;
    api<ClassDetail>('GET', `/api/school/classes/${id}`).then(setDetail, (error) => {
      // Deleted on another device: just go back to the list.
      if (!(error instanceof ApiError && error.status === 404)) toast(errorText(error));
      onBack();
    });
  }, [id, onBack, toast]);
  useEffect(load, [load, revision]);

  if (!detail) return <div className="screen"><NavigationBar title="School" /><div className="screen-body"><p className="small muted">Loading…</p></div></div>;
  const names = Object.fromEntries(docs.map((d) => [d.id, d.name]));
  const open = detail.items.filter((i) => !isDone(i, tasks)).length;

  return (
    <div className="screen">
      <NavigationBar
        title={detail.class.name} onBack={onBack} backLabel="Back to classes"
      />
      <div className="screen-body">
        <p className="small muted school-sub">
          {[detail.class.teacher, detail.class.term].filter(Boolean).join(' · ')}{detail.class.teacher || detail.class.term ? ' · ' : ''}
          {open} to do
        </p>
        <SegmentedControl aria-label="Class sections" items={SECTIONS} value={section} onValueChange={(next) => { setSection(next as Section); setReviewing(false); }} />
        {section === 'work' && <Work detail={detail} tasks={tasks} docNames={names} reload={load} />}
        {section === 'grades' && <Grades detail={detail} />}
        {section === 'study' && <Study detail={detail} reviewing={reviewing} onReview={setReviewing} />}
        {section === 'files' && <Files detail={detail} docs={docs} />}
        {section === 'files' && (
          <section>
            <h3 className="school-h">This class</h3>
            <Pane>
              <ClassEditor detail={detail} onDeleted={onBack} onDeleting={(now) => { deleting.current = now; }} />
            </Pane>
          </section>
        )}
      </div>
    </div>
  );
}

function ClassEditor({ detail, onDeleted, onDeleting }: { detail: ClassDetail; onDeleted: () => void; onDeleting: (now: boolean) => void }) {
  const toast = useToast();
  const [name, setName] = useState(detail.class.name);
  const [teacher, setTeacher] = useState(detail.class.teacher);
  const [term, setTerm] = useState(detail.class.term);
  return (
    <form
      className="space-editor" aria-label="Class details"
      onSubmit={(event) => {
        event.preventDefault();
        void api('PATCH', `/api/school/classes/${detail.class.id}`, { name, teacher, term }).then(() => toast('Saved'), (e) => toast(errorText(e)));
      }}
    >
      <label className="field">Name<input className="field-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Class name" /></label>
      <label className="field">Teacher<input className="field-input" value={teacher} maxLength={60} onChange={(e) => setTeacher(e.target.value)} aria-label="Teacher" /></label>
      <label className="field">Term<input className="field-input" value={term} maxLength={40} onChange={(e) => setTerm(e.target.value)} aria-label="Term" /></label>
      <div className="space-actions">
        <button className="pill" disabled={!name.trim()}>Save</button>
        <ConfirmButton
          className="pill danger" label={`Delete ${detail.class.name}`} confirm="Tap again to delete the class"
          onConfirm={() => {
            onDeleting(true);
            api('DELETE', `/api/school/classes/${detail.class.id}`).then(onDeleted, (e) => {
              onDeleting(false);
              toast(errorText(e));
            });
          }}
        >
          Delete class
        </ConfirmButton>
      </div>
      <p className="small muted">Deleting a class removes its flashcards, guides and scores. Your tasks stay on your list, and your files stay in the Vault.</p>
    </form>
  );
}

export function School({ revision, tasks, vaultRevision, openId, onOpen }: {
  revision: number; tasks: Task[]; vaultRevision: number; openId: string | null; onOpen: (id: string | null) => void;
}) {
  const [state, setState] = useState<SchoolState | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => {
    api<SchoolState>('GET', '/api/school').then(setState).catch(() => {});
  }, []);
  useEffect(load, [load, revision]);

  const back = useCallback(() => onOpen(null), [onOpen]);
  if (openId) return <Detail id={openId} tasks={tasks} vaultRevision={vaultRevision} revision={revision} onBack={back} />;

  const classes = state?.classes ?? [];
  const soon = (state?.items ?? [])
    .filter((i) => i.due && !isDone(i, tasks) && (i.kind === 'exam' || i.kind === 'quiz'))
    .slice(0, 3);

  return (
    <div className="screen">
      <NavigationBar
        title="School"
        trailing={<Button icon={<Icon name="plus" size={22} />} aria-label="Add class" onClick={() => setAdding(!adding)} />}
      />
      <div className="screen-body">
        {adding && <Pane><AddClass onAdded={(id) => { setAdding(false); onOpen(id); }} /></Pane>}
        {state && classes.length > 0 && (
          <Pane className="school-summary">
            <p className="school-answer">
              {state.dueCards > 0 ? `${state.dueCards} card${state.dueCards === 1 ? '' : 's'} ready to practise.` : 'Nothing to practise right now.'}
            </p>
            {soon.length > 0 && (
              <ul aria-label="Exams and quizzes coming up">
                {soon.map((i) => <li key={i.id} className="small">{KIND_NAMES[i.kind]}: {i.title}, {i.due ? dueLabel(i.due) : ''}</li>)}
              </ul>
            )}
          </Pane>
        )}
        <Pane>
          <ul aria-label="Your classes">
            {state && classes.length === 0 && (
              <li className="row small muted">No classes yet. Add one with the plus button, attach its syllabus from your Vault, and Lyra can find the dates and grading for you.</li>
            )}
            {classes.map((c) => <ClassRow key={c.id} c={c} onOpen={() => onOpen(c.id)} />)}
          </ul>
        </Pane>
        {classes.length > 0 && <p className="small muted note">Ask Lyra to "quiz me" any time, in chat or on a call. She asks one card at a time.</p>}
      </div>
    </div>
  );
}
