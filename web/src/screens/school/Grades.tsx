// Grades, worked out the way the syllabus describes them: categories with weights.
// Nothing here is red or alarming. A low number is just where things stand today.
import { useState, type FormEvent } from 'react';
import { api, errorText } from '../../api.ts';
import { Pane, useToast } from '../../components/ui.tsx';
import { KIND_NAMES, neededText, percent, type ClassDetail, type ItemView, type NeededResult } from './shared.ts';

function Score({ item, categories }: { item: ItemView; categories: string[] }) {
  const toast = useToast();
  const [earned, setEarned] = useState(item.earned === null ? '' : String(item.earned));
  const [possible, setPossible] = useState(item.possible === null ? '' : String(item.possible));
  const [category, setCategory] = useState(item.category);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('PATCH', `/api/school/items/${item.id}`, {
        earned: earned === '' ? null : Number(earned),
        possible: possible === '' ? null : Number(possible),
        category,
      });
      toast('Saved');
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <li className="school-item">
      <form className="school-score" onSubmit={save}>
        <span className="grow">
          <strong>{item.title}</strong>
          <span className="small muted block">{KIND_NAMES[item.kind]}</span>
        </span>
        <input
          className="field-input school-num" inputMode="decimal" value={earned} placeholder="Score" aria-label={`Score for ${item.title}`}
          onChange={(e) => setEarned(e.target.value)}
        />
        <span className="muted" aria-hidden="true">/</span>
        <input
          className="field-input school-num" inputMode="decimal" value={possible} placeholder="Out of" aria-label={`Points possible for ${item.title}`}
          onChange={(e) => setPossible(e.target.value)}
        />
        {categories.length > 0 && (
          <select className="field-input school-cat" value={category} onChange={(e) => setCategory(e.target.value)} aria-label={`Category for ${item.title}`}>
            <option value="">No category</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
        <button className="pill">Save</button>
      </form>
    </li>
  );
}

function Weights({ detail }: { detail: ClassDetail }) {
  const toast = useToast();
  const [rows, setRows] = useState(detail.class.grading.map((g) => ({ name: g.name, weight: String(g.weight) })));
  const total = rows.reduce((sum, r) => sum + (Number(r.weight) || 0), 0);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('PATCH', `/api/school/classes/${detail.class.id}`, {
        grading: rows.filter((r) => r.name.trim()).map((r) => ({ name: r.name.trim(), weight: Number(r.weight) || 0 })),
      });
      toast('Saved');
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <form className="space-editor" onSubmit={save} aria-label="Grading list">
      {rows.length === 0 && <p className="small muted">Add the parts of your grade, like Homework 30 and Final 40. Your syllabus usually lists them.</p>}
      {rows.map((row, i) => (
        <div key={i} className="school-two">
          <input
            className="field-input" value={row.name} maxLength={40} placeholder="Homework" aria-label={`Grading part ${i + 1} name`}
            onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)))}
          />
          <span className="school-weight">
            <input
              className="field-input school-num" inputMode="decimal" value={row.weight} aria-label={`Grading part ${i + 1} percent`}
              onChange={(e) => setRows(rows.map((r, j) => (j === i ? { ...r, weight: e.target.value } : r)))}
            />
            <span className="muted">%</span>
            <button type="button" className="pill quiet" aria-label={`Remove ${row.name || `part ${i + 1}`}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</button>
          </span>
        </div>
      ))}
      {rows.length > 0 && total !== 100 && <p className="small muted">These add up to {Math.round(total * 10) / 10}%. That's fine if your syllabus says so; otherwise check it.</p>}
      <div className="space-actions">
        <button type="button" className="pill" onClick={() => setRows([...rows, { name: '', weight: '' }])} disabled={rows.length >= 12}>Add a part</button>
        <button className="pill">Save grading</button>
      </div>
    </form>
  );
}

function Need({ detail }: { detail: ClassDetail }) {
  const toast = useToast();
  const names = detail.class.grading.map((g) => g.name);
  const [target, setTarget] = useState('90');
  const [category, setCategory] = useState(names.at(-1) ?? '');
  const [possible, setPossible] = useState('100');
  const [answer, setAnswer] = useState<string | null>(null);

  if (names.length === 0) return <p className="small muted school-note">Set the grading list above to work out what you need on something still to come.</p>;

  const ask = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const params = new URLSearchParams({ target, category: category || names[0]!, possible });
      const result = await api<NeededResult>('GET', `/api/school/classes/${detail.class.id}/need?${params}`);
      setAnswer(neededText(result, Number(target)));
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <form className="space-editor" onSubmit={ask} aria-label="What do I need">
      <div className="school-two">
        <label className="field">
          I want to finish with
          <input className="field-input" inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Target percent" />
        </label>
        <label className="field">
          By doing well on
          <select className="field-input" value={category || names[0]} onChange={(e) => setCategory(e.target.value)} aria-label="Part of the grade to work out">
            {names.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
      <label className="field">
        It is out of
        <input className="field-input" inputMode="decimal" value={possible} onChange={(e) => setPossible(e.target.value)} aria-label="Points it is out of" />
      </label>
      <div className="space-actions"><button className="pill">Work it out</button></div>
      {answer && <p role="status" className="school-answer">{answer}</p>}
    </form>
  );
}

export function Grades({ detail }: { detail: ClassDetail }) {
  const { grade } = detail.class;
  return (
    <>
      <section>
        <Pane>
          <div className="school-grade">
            <strong className="school-big" aria-label={`Current grade: ${percent(grade.percent)}`}>{grade.percent === null ? '–' : `${grade.percent}%`}</strong>
            <span className="small muted block">
              {grade.percent === null ? 'Add scores below and your grade shows up here.' : `Based on ${grade.covered}% of the grade so far.`}
              {grade.unmatched > 0 ? ` ${grade.unmatched} scored item${grade.unmatched === 1 ? ' has' : 's have'} a category that is not in the list, so ${grade.unmatched === 1 ? 'it was' : 'they were'} left out.` : ''}
            </span>
          </div>
          {grade.categories.length > 0 && (
            <ul aria-label="Grade by part">
              {grade.categories.map((c) => (
                <li key={c.name} className="row">
                  <span className="grow">{c.name}<span className="small muted block">{c.weight}% of the grade</span></span>
                  <strong>{c.percent === null ? '–' : `${c.percent}%`}</strong>
                </li>
              ))}
            </ul>
          )}
        </Pane>
      </section>
      <section>
        <h3 className="school-h">How it is graded</h3>
        <Pane><Weights key={JSON.stringify(detail.class.grading)} detail={detail} /></Pane>
      </section>
      <section>
        <h3 className="school-h">Scores</h3>
        <Pane>
          <ul aria-label="Scores">
            {detail.items.length === 0 && <li className="row small muted">Add assignments and exams under Work, then enter scores here.</li>}
            {detail.items.map((i) => <Score key={`${i.id}${i.earned}${i.possible}${i.category}`} item={i} categories={detail.class.grading.map((g) => g.name)} />)}
          </ul>
        </Pane>
      </section>
      <section>
        <h3 className="school-h">What do I need?</h3>
        <Pane><Need detail={detail} /></Pane>
      </section>
    </>
  );
}
