// A class's assignments and exams, and reading a syllabus for them.
import { useState, type FormEvent } from 'react';
import { api, errorText } from '../../api.ts';
import { ConfirmButton, Pane, useToast } from '../../components/ui.tsx';
import { dueLabel } from '../../format.ts';
import type { Task } from '../../types.ts';
import { isDone, KIND_NAMES, type ClassDetail, type ItemView, type ScanReply } from './shared.ts';

const key = (c: { kind: string; title: string; date: string }) => `${c.kind}|${c.title}|${c.date}`;

function ItemRow({ item, tasks }: { item: ItemView; tasks: Task[] }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(item.title);
  const [due, setDue] = useState(item.due ?? '');
  const [kind, setKind] = useState(item.kind);
  const done = isDone(item, tasks);
  const fail = (error: unknown) => toast(errorText(error));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('PATCH', `/api/school/items/${item.id}`, { title, due: due || null, kind });
      setEditing(false);
    } catch (error) {
      fail(error);
    }
  };

  return (
    <li className="school-item">
      <div className="row">
        {item.taskId ? (
          <input
            type="checkbox" checked={done} aria-label={`${item.title}, done`}
            onChange={(e) => void api('PATCH', `/api/tasks/${item.taskId}`, { done: e.target.checked }).catch(fail)}
          />
        ) : (
          <span className="school-dot" aria-hidden="true" />
        )}
        <button type="button" className="space-name grow" aria-expanded={editing} onClick={() => setEditing(!editing)}>
          <strong className={done ? 'done-title' : undefined}>{item.title}</strong>
          <span className="small muted block">
            {KIND_NAMES[item.kind]}{item.due ? ` · ${dueLabel(item.due)}` : ''}{item.category ? ` · ${item.category}` : ''}
            {item.earned !== null && item.possible !== null ? ` · ${item.earned}/${item.possible}` : ''}
          </span>
          {item.sourceRef && <span className="small muted block">From {item.sourceRef}</span>}
        </button>
      </div>
      {editing && (
        <form className="space-editor" onSubmit={save}>
          <label className="field">
            Name
            <input className="field-input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} aria-label={`Name of ${item.title}`} />
          </label>
          <label className="field">
            Kind
            <select className="field-input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label={`Kind of ${item.title}`}>
              {Object.entries(KIND_NAMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="field">
            Due date
            <input className="field-input" type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label={`Due date of ${item.title}`} />
          </label>
          <div className="space-actions">
            <button className="pill">Save</button>
            <ConfirmButton
              className="pill danger" label={`Delete ${item.title}`} confirm="Tap again to delete"
              onConfirm={() => api('DELETE', `/api/school/items/${item.id}`).catch(fail)}
            >
              Delete
            </ConfirmButton>
          </div>
        </form>
      )}
    </li>
  );
}

function Scan({ detail, names: docNames, onDone }: { detail: ClassDetail; names: Record<string, string>; onDone: () => void }) {
  const toast = useToast();
  const [docId, setDocId] = useState(detail.class.docIds[0] ?? '');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<ScanReply | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [useWeights, setUseWeights] = useState(true);
  const [titles, setTitles] = useState<Record<string, string>>({});

  const scan = async () => {
    setBusy(true);
    try {
      const result = await api<ScanReply>('POST', `/api/school/classes/${detail.class.id}/scan`, { docId });
      setFound(result);
      setPicked(new Set(result.candidates.filter((c) => !c.past && !result.already.includes(key(c))).map(key)));
      setUseWeights(!result.hasGrading);
      setTitles({});
    } catch (error) {
      toast(errorText(error));
    }
    setBusy(false);
  };

  const add = async () => {
    if (!found) return;
    const items = found.candidates.filter((c) => picked.has(key(c))).map((c) => ({ title: titles[key(c)] ?? c.title, kind: c.kind, date: c.date, label: c.label }));
    const grading = useWeights && found.weights.length > 0 ? found.weights.map((w) => ({ name: w.name, weight: w.weight })) : undefined;
    try {
      const result = await api<{ added: unknown[]; skipped: number }>('POST', `/api/school/classes/${detail.class.id}/scan/apply`, { items, grading });
      toast(`Added ${result.added.length}${result.skipped ? `, ${result.skipped} were already there` : ''}`);
      setFound(null);
      onDone();
    } catch (error) {
      toast(errorText(error));
    }
  };

  if (detail.class.docIds.length === 0) {
    return <p className="small muted note">Attach a syllabus under Files, and Lyra can look through it for dates and grading weights.</p>;
  }
  const docs = detail.class.docIds;

  return (
    <>
      <div className="space-actions school-scan">
        {docs.length > 1 && (
          <select className="field-input" value={docId} onChange={(e) => setDocId(e.target.value)} aria-label="Document to read">
            {docs.map((id) => <option key={id} value={id}>{docNames[id] ?? 'A file'}</option>)}
          </select>
        )}
        <button type="button" className="pill" disabled={busy || !docId} onClick={() => void scan()}>{busy ? 'Reading…' : 'Find dates in my syllabus'}</button>
      </div>
      {found && (
        <Pane className="school-review">
          <h3 className="school-h">From {found.doc.name}</h3>
          <p className="small muted school-note">Nothing is added until you say so. Untick anything that is wrong.</p>
          {found.candidates.length === 0 && <p className="small muted school-note">No deadlines found. Dates in the form "Oct 14: Midterm" or "Quiz due 10/14" work best.</p>}
          <ul aria-label="Dates found">
            {found.candidates.map((c) => {
              const there = found.already.includes(key(c));
              return (
                <li key={key(c)} className="row school-found">
                  <label className="grow">
                    <input
                      type="checkbox" checked={picked.has(key(c))} disabled={there}
                      onChange={(e) => setPicked((was) => { const next = new Set(was); if (e.target.checked) next.add(key(c)); else next.delete(key(c)); return next; })}
                    />
                    <input
                      className="field-input school-title" value={titles[key(c)] ?? c.title} maxLength={200} aria-label={`Name for ${c.title}`}
                      onChange={(e) => setTitles((was) => ({ ...was, [key(c)]: e.target.value }))}
                    />
                    <span className="small muted block">
                      {KIND_NAMES[c.kind]} · {dueLabel(c.date)}{c.past ? ' · already passed' : ''}{there ? ' · already added' : ''}
                    </span>
                    <span className="small muted block school-quote">{c.label}: "{c.quote}"</span>
                  </label>
                </li>
              );
            })}
          </ul>
          {found.weights.length > 0 && (
            <div className="school-weights">
              <label className="small">
                <input type="checkbox" checked={useWeights} onChange={(e) => setUseWeights(e.target.checked)} />
                {detail.class.grading.length ? 'Replace the grading list with these weights' : 'Use these as the grading list'}
              </label>
              <ul>
                {found.weights.map((w) => <li key={w.name} className="small">{w.name}: {w.weight}%</li>)}
              </ul>
              {[...new Set(found.weights.map((w) => `${w.label}: "${w.quote}"`))].map((line) => <p key={line} className="small muted school-quote">{line}</p>)}
              {found.weightTotal !== null && found.weightTotal !== 100 && (
                <p className="small muted">These add up to {found.weightTotal}%, not 100. Check the syllabus before you use them.</p>
              )}
            </div>
          )}
          {(found.skipped > 0 || found.flagged > 0) && (
            <p className="small muted school-note">
              Left out: {found.skipped > 0 ? `${found.skipped} date${found.skipped === 1 ? '' : 's'} that did not look like coursework` : ''}
              {found.skipped > 0 && found.flagged > 0 ? ', and ' : ''}
              {found.flagged > 0 ? `${found.flagged} line${found.flagged === 1 ? '' : 's'} that tried to give Lyra orders` : ''}.
            </p>
          )}
          <div className="space-actions school-pad">
            <button type="button" className="pill" disabled={picked.size === 0 && !(useWeights && found.weights.length)} onClick={() => void add()}>
              {picked.size > 0 ? `Add ${picked.size} to my list` : 'Save weights'}
            </button>
            <button type="button" className="pill quiet" onClick={() => setFound(null)}>Cancel</button>
          </div>
        </Pane>
      )}
    </>
  );
}

function AddItem({ detail }: { detail: ClassDetail }) {
  const toast = useToast();
  const [kind, setKind] = useState<ItemView['kind']>('assignment');
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [category, setCategory] = useState('');

  const add = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('POST', '/api/school/items', { classId: detail.class.id, kind, title, due: due || null, category });
      setTitle('');
      setDue('');
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <form className="space-editor" onSubmit={add} aria-label="Add an assignment or exam">
      <label className="field">
        What is it?
        <input className="field-input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="Midterm, essay, lab report…" aria-label="Name of the new item" />
      </label>
      <div className="school-two">
        <label className="field">
          Kind
          <select className="field-input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Kind of the new item">
            {Object.entries(KIND_NAMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="field">
          Due
          <input className="field-input" type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due date of the new item" />
        </label>
      </div>
      {detail.class.grading.length > 0 && (
        <label className="field">
          Counts towards
          <select className="field-input" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Grading category of the new item">
            <option value="">Not sure yet</option>
            {detail.class.grading.map((g) => <option key={g.name} value={g.name}>{g.name}</option>)}
          </select>
        </label>
      )}
      <div className="space-actions"><button className="pill" disabled={!title.trim()}>Add</button></div>
    </form>
  );
}

export function Work({ detail, tasks, docNames, reload }: { detail: ClassDetail; tasks: Task[]; docNames: Record<string, string>; reload: () => void }) {
  const open = detail.items.filter((i) => !isDone(i, tasks));
  const dated = open.filter((i) => i.due);
  const undated = open.filter((i) => !i.due);
  const finished = detail.items.filter((i) => isDone(i, tasks));
  return (
    <>
      <section>
        <h3 className="school-h">Dates from your syllabus</h3>
        <Scan key={detail.class.docIds.join()} detail={detail} names={docNames} onDone={reload} />
      </section>
      <section>
        <h3 className="school-h">Coming up</h3>
        <Pane>
          <ul aria-label="Coming up">
            {dated.length === 0 && undated.length === 0 && <li className="row small muted">Nothing yet. Add something below, or read your syllabus above.</li>}
            {dated.map((i) => <ItemRow key={i.id} item={i} tasks={tasks} />)}
            {undated.map((i) => <ItemRow key={i.id} item={i} tasks={tasks} />)}
          </ul>
        </Pane>
      </section>
      <section>
        <h3 className="school-h">Add one yourself</h3>
        <Pane><AddItem detail={detail} /></Pane>
      </section>
      {finished.length > 0 && (
        <section>
          <h3 className="school-h">Done</h3>
          <Pane><ul aria-label="Done">{finished.map((i) => <ItemRow key={i.id} item={i} tasks={tasks} />)}</ul></Pane>
        </section>
      )}
    </>
  );
}
