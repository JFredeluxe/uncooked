// Everything on your plate.
import { Button, NavigationBar, SearchField, SegmentedControl } from '@onlymoein/liquidglass';
import { useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { api, errorText } from '../api.ts';
import { SpaceBar } from '../components/SpaceBar.tsx';
import { BottomSheet, ConfirmButton, Pane, useToast } from '../components/ui.tsx';
import { doneToday, dueLabel, REPEAT_NAMES, sortTasks, timeZone, toDue, uuid } from '../format.ts';
import { haptic } from '../haptics.ts';
import { useNow } from '../hooks.ts';
import { Icon } from '../icons.tsx';
import type { Repeat, Space, Task } from '../types.ts';

/** A small burst from the tick you just tapped. */
function celebrate(from: HTMLElement): void {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = from.getBoundingClientRect();
  const burst = document.createElement('span');
  burst.className = 'burst';
  burst.setAttribute('aria-hidden', 'true');
  burst.style.left = `${box.left + box.width / 2}px`;
  burst.style.top = `${box.top + box.height / 2}px`;
  for (let i = 0; i < 10; i++) {
    const spark = document.createElement('i');
    spark.style.setProperty('--turn', `${i * 36}deg`);
    burst.append(spark);
  }
  document.body.append(burst);
  window.setTimeout(() => burst.remove(), 700);
}

function Row({ task, late, spaces }: { task: Task; late?: boolean; spaces: Space[] }) {
  const toast = useToast();
  const run = (promise: Promise<unknown>) => promise.catch((error) => toast(errorText(error)));
  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    if (!task.done) {
      celebrate(event.currentTarget);
      haptic('done');
    }
    void run(api('PATCH', `/api/tasks/${task.id}`, { done: !task.done, timeZone: timeZone() }));
  };
  return (
    <li className={task.done ? 'task done' : 'task'}>
      <button
        type="button" className="tick" role="checkbox" aria-checked={task.done} aria-label={task.title}
        onClick={toggle}
      >
        {task.done && <Icon name="check" size={14} />}
      </button>
      <span className="task-text">
        <span className="task-title">{task.title}</span>
        {task.due && (
          <span className={late ? 'small late' : 'small muted'}>
            {dueLabel(task.due)}
            {task.repeat && <span className="repeats"><Icon name="repeat" size={11} /> {REPEAT_NAMES[task.repeat]}</span>}
          </span>
        )}
        {task.note && <span className="small muted">{task.note}</span>}
        {spaces.length > 0 && (
          <select
            className="space-chip" value={task.spaceId ?? ''} aria-label={`Space for ${task.title}`}
            onChange={(e) => void run(api('PATCH', `/api/tasks/${task.id}`, { spaceId: e.target.value || null }))}
          >
            <option value="">No space</option>
            {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
      </span>
      <ConfirmButton
        className="quiet-button" label={`Delete ${task.title}`} confirm="Delete?"
        onConfirm={() => run(api('DELETE', `/api/tasks/${task.id}`))}
      >
        <Icon name="trash" size={16} />
      </ConfirmButton>
    </li>
  );
}

function AddForm({ onAdded, spaces, active }: { onAdded: () => void; spaces: Space[]; active: string | null }) {
  const toast = useToast();
  const [spaceId, setSpaceId] = useState(active ?? '');
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [repeat, setRepeat] = useState<Repeat>('');
  // One id per task being typed, so a retry after a bad connection can't save it twice.
  const attempt = useRef(uuid());

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('POST', '/api/tasks', {
        title: title.trim(), due: toDue(date, time), repeat: date ? repeat : '', timeZone: timeZone(),
        clientId: attempt.current, ...(spaces.length ? { spaceId: spaceId || null } : {}),
      });
      attempt.current = uuid();
      onAdded();
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <form className="stack" onSubmit={submit}>
      <h2>New task</h2>
      <input
        className="field-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What needs doing?"
        aria-label="New task" maxLength={200} required
      />
      <div className="pair">
        <label className="field">
          Day
          <input className="field-input" type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Due date" />
        </label>
        <label className="field">
          Time
          <input className="field-input" type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Due time" disabled={!date} />
        </label>
      </div>
      <label className="field">
        Repeats
        <select className="field-input" value={date ? repeat : ''} onChange={(e) => setRepeat(e.target.value as Repeat)} aria-label="Repeat" disabled={!date}>
          {Object.entries(REPEAT_NAMES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>
      {spaces.length > 0 && (
        <label className="field">
          Space
          <select className="field-input" value={spaceId} onChange={(e) => setSpaceId(e.target.value)} aria-label="Space">
            <option value="">No space</option>
            {spaces.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      )}
      <Button type="submit" variant="filled" size="large" disabled={!title.trim()}>Add task</Button>
    </form>
  );
}

function Group({ title, tasks, late, spaces }: { title: string; tasks: Task[]; late?: boolean; spaces: Space[] }) {
  if (tasks.length === 0) return null;
  return (
    <section>
      <div className="section-head"><h2>{title}</h2></div>
      <Pane><ul>{tasks.map((task) => <Row key={task.id} task={task} late={late} spaces={spaces} />)}</ul></Pane>
    </section>
  );
}

export function List({ tasks, spaces, active }: { tasks: Task[]; spaces: Space[]; active: string | null }) {
  const open = spaces.filter((s) => s.archivedAt === null);
  useNow(60_000);
  const [view, setView] = useState('open');
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const wins = doneToday(tasks);

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matching = tasks.filter((t) => words.every((w) => `${t.title} ${t.note}`.toLowerCase().includes(w)));
  const groups = sortTasks(matching);
  const empty = view === 'open' ? matching.every((t) => t.done) : groups.done.length === 0;

  return (
    <div className="screen">
      <NavigationBar
        title="List"
        trailing={<Button icon={<Icon name="plus" size={22} />} aria-label="Add task" onClick={() => setAdding(true)} />}
      />
      <div className="screen-body">
        <SpaceBar spaces={spaces} active={active} />
        <SearchField value={query} onValueChange={setQuery} aria-label="Search your list" variant="fill" />
        <SegmentedControl
          aria-label="Show" value={view} onValueChange={setView}
          items={[{ value: 'open', label: 'To do' }, { value: 'done', label: 'Done' }]}
        />
        {wins > 0 && <p className="wins">{wins} done today</p>}
        {view === 'open' ? (
          <>
            <Group title="Overdue" tasks={groups.overdue} late spaces={open} />
            <Group title="Today" tasks={groups.today} spaces={open} />
            <Group title="Upcoming" tasks={groups.later} spaces={open} />
            <Group title="No date" tasks={groups.someday} spaces={open} />
          </>
        ) : (
          groups.done.length > 0 && (
            <Pane><ul>{groups.done.slice(0, 50).map((task) => <Row key={task.id} task={task} spaces={open} />)}</ul></Pane>
          )
        )}
        {empty && (
          <p className="empty muted">
            {words.length ? `Nothing matches “${query.trim()}”.`
              : view === 'open' ? 'Nothing to do. Add something, or text Lyra a photo of your syllabus.'
              : 'Finished things show up here.'}
          </p>
        )}
      </div>
      <BottomSheet open={adding} onClose={() => setAdding(false)} label="New task" tall>
        <AddForm key={String(adding)} onAdded={() => setAdding(false)} spaces={open} active={active} />
      </BottomSheet>
    </div>
  );
}
