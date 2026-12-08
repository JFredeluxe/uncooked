import { useState, type FormEvent } from 'react';
import { api, errorText } from '../api.ts';
import { dueLabel, sortTasks, toDue } from '../format.ts';
import { Icon } from '../icons.tsx';
import type { Task } from '../types.ts';
import { ConfirmButton, Modal, useToast } from './ui.tsx';

function Row({ task, late }: { task: Task; late?: boolean }) {
  const toast = useToast();
  const run = (promise: Promise<unknown>) => promise.catch((error) => toast(errorText(error)));
  return (
    <li className={task.done ? 'task done' : 'task'}>
      <button
        type="button" className="tick" role="checkbox" aria-checked={task.done} aria-label={task.title}
        onClick={() => run(api('PATCH', `/api/tasks/${task.id}`, { done: !task.done }))}
      >
        {task.done && <Icon name="check" size={14} />}
      </button>
      <span className="task-text">
        <span className="task-title">{task.title}</span>
        {task.due && <span className={late ? 'small late' : 'small muted'}>{dueLabel(task.due)}</span>}
        {task.note && <span className="small muted">{task.note}</span>}
      </span>
      <ConfirmButton
        className="icon-button quiet" label={`Delete ${task.title}`} confirm="Delete?"
        onConfirm={() => run(api('DELETE', `/api/tasks/${task.id}`))}
      >
        <Icon name="trash" size={16} />
      </ConfirmButton>
    </li>
  );
}

function AddTask() {
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('POST', '/api/tasks', { title: title.trim(), due: toDue(date, time) });
      setTitle('');
      setDate('');
      setTime('');
    } catch (error) {
      toast(errorText(error));
    }
  };

  return (
    <form className="add-task panel" onSubmit={submit}>
      <input
        value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add something to do"
        aria-label="New task" maxLength={200} required
      />
      <div className="when">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Due date" />
        <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Due time" disabled={!date} />
        <button className="pill" disabled={!title.trim()}>Add</button>
      </div>
    </form>
  );
}

function Section({ title, tasks, late }: { title: string; tasks: Task[]; late?: boolean }) {
  if (tasks.length === 0) return null;
  return (
    <section>
      <h3 className="section-title">{title}</h3>
      <ul className="panel">{tasks.map((task) => <Row key={task.id} task={task} late={late} />)}</ul>
    </section>
  );
}

export function TasksSheet({ open, tasks, onClose }: { open: boolean; tasks: Task[]; onClose: () => void }) {
  const groups = sortTasks(tasks);
  const nothing = tasks.every((t) => t.done);
  return (
    <Modal open={open} onClose={onClose} label="Your list" className="sheet">
      <header className="sheet-head">
        <button type="button" className="icon-button" aria-label="Back to chat" onClick={onClose}><Icon name="back" /></button>
        <h2>Your list</h2>
      </header>
      <div className="sheet-body">
        <AddTask />
        {nothing && <p className="muted center">Nothing to do. Text Lyra a deadline or a photo of your syllabus.</p>}
        <Section title="Overdue" tasks={groups.overdue} late />
        <Section title="Today" tasks={groups.today} />
        <Section title="Upcoming" tasks={groups.later} />
        <Section title="No date" tasks={groups.someday} />
        {groups.done.length > 0 && (
          <details>
            <summary className="section-title">Done ({groups.done.length})</summary>
            <ul className="panel">{groups.done.slice(0, 30).map((task) => <Row key={task.id} task={task} />)}</ul>
          </details>
        )}
      </div>
    </Modal>
  );
}
