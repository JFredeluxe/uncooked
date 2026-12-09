// "When this happens, do that." Lives under You, then Lyra. Everything starts switched off.
import { Switch } from '@onlymoein/liquidglass';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { LEVEL_NAMES, type MeterTone } from '../../../server/src/cooked.ts';
import { api, errorText } from '../api.ts';
import { ConfirmButton, Pane, useToast } from '../components/ui.tsx';
import type { AutoAction, Automation, AutomationInput, AutomationRun, Condition, Quiet, Trigger } from '../types.ts';

interface State {
  automations: Automation[];
  quiet: Quiet;
  runs: AutomationRun[];
  templates: { id: string; blurb: string; input: AutomationInput }[];
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

const spokenClock = (hhmm: string): string => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
};

const daysLabel = (days: number[]): string => {
  const key = days.join(',');
  if (key === EVERY_DAY.join(',')) return 'every day';
  if (key === '1,2,3,4,5') return 'weekdays';
  if (key === '0,6') return 'weekends';
  return days.map((d) => DAYS[d]).join(', ');
};

export const describeTrigger = (t: Trigger, tone: MeterTone): string =>
  t.type === 'daily' ? `${spokenClock(t.time)}, ${daysLabel(t.days)}`
  : t.type === 'task_overdue' ? 'A task goes overdue'
  : `First time each day you hit ${LEVEL_NAMES[tone][t.level]}`;

export const describeCondition = (c: Condition, tone: MeterTone): string =>
  c.type === 'weekdays' ? `only ${daysLabel(c.days)}`
  : c.type === 'cooked_at_least' ? `only if the meter is at least ${LEVEL_NAMES[tone][c.level]}`
  : `only with ${c.count}+ open tasks`;

export const describeAction = (a: AutoAction): string =>
  a.type === 'message' ? `Text: ${a.text}`
  : a.type === 'notify' ? `Notify: ${a.title}`
  : a.type === 'summary' ? 'Text a summary of what is due'
  : `Add task: ${a.title}`;

const STATUS = { done: 'Ran', failed: 'Failed', skipped: 'Skipped', running: 'Running' } as const;
const stamp = (at: number) => new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });

function Runs({ runs }: { runs: AutomationRun[] }) {
  if (runs.length === 0) return <p className="small muted">Nothing has run yet.</p>;
  return (
    <ul className="auto-runs" aria-label="Recent runs">
      {runs.slice(0, 5).map((run) => (
        <li key={run.id} className="small">
          <strong>{STATUS[run.status]}</strong> <span className="muted">{stamp(run.at)}</span>
          {run.detail && <span className="muted block">{run.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

function Item({ automation, runs, tone }: { automation: Automation; runs: AutomationRun[]; tone: MeterTone }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const fail = (error: unknown) => toast(errorText(error));
  const last = runs[0];
  return (
    <li className="auto-item">
      <div className="row">
        <button type="button" className="space-name" aria-expanded={open} onClick={() => setOpen(!open)}>
          <strong>{automation.name}</strong>
          <span className="small muted block">{describeTrigger(automation.trigger, tone)}</span>
        </button>
        <Switch
          checked={automation.enabled} aria-label={`Turn ${automation.name} ${automation.enabled ? 'off' : 'on'}`}
          onCheckedChange={(enabled) => void api('PATCH', `/api/automations/${automation.id}`, { enabled }).catch(fail)}
        />
      </div>
      {!open && last && (
        <p className="small muted auto-last">{STATUS[last.status]} {stamp(last.at)}{last.detail ? `. ${last.detail}` : ''}</p>
      )}
      {open && (
        <div className="auto-detail">
          <p className="small">
            {automation.conditions.map((c) => describeCondition(c, tone)).join(', ') || 'No conditions.'}
          </p>
          <ul className="small">{automation.actions.map((a, i) => <li key={i}>{describeAction(a)}</li>)}</ul>
          <Runs runs={runs} />
          <div className="space-actions">
            <button
              type="button" className="pill"
              onClick={() => void api<{ status: string }>('POST', `/api/automations/${automation.id}/test`)
                .then(() => toast('Test sent'), fail)}
            >
              Test now
            </button>
            <ConfirmButton
              className="pill danger" label={`Delete ${automation.name}`} confirm="Tap again to delete it"
              onConfirm={() => api('DELETE', `/api/automations/${automation.id}`).catch(fail)}
            >
              Delete
            </ConfirmButton>
          </div>
        </div>
      )}
    </li>
  );
}

type TriggerKind = Trigger['type'];
type ActionKind = AutoAction['type'];

function Builder({ templates, tone }: { templates: State['templates']; tone: MeterTone }) {
  const toast = useToast();
  const [template, setTemplate] = useState('');
  const [custom, setCustom] = useState(false);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<TriggerKind>('daily');
  const [time, setTime] = useState('08:00');
  const [days, setDays] = useState<number[]>(EVERY_DAY);
  const [level, setLevel] = useState<1 | 2 | 3 | 4>(2);
  const [only, setOnly] = useState<'' | 'cooked' | 'tasks'>('');
  const [onlyLevel, setOnlyLevel] = useState<1 | 2 | 3 | 4>(2);
  const [onlyCount, setOnlyCount] = useState(3);
  const [action, setAction] = useState<ActionKind>('summary');
  const [text, setText] = useState('');
  const [body, setBody] = useState('');
  const fail = (error: unknown) => toast(errorText(error));

  const add = async (input: AutomationInput) => {
    try {
      await api('POST', '/api/automations', input);
      toast('Added, and switched off until you turn it on');
      setTemplate('');
      setCustom(false);
      setName('');
      setText('');
      setBody('');
    } catch (error) {
      fail(error);
    }
  };

  const fromTemplate = (event: FormEvent) => {
    event.preventDefault();
    const picked = templates.find((t) => t.id === template);
    if (picked) void add(picked.input);
  };

  const build = (event: FormEvent) => {
    event.preventDefault();
    const trigger: Trigger = kind === 'daily' ? { type: 'daily', time, days } : kind === 'cooked' ? { type: 'cooked', level } : { type: 'task_overdue' };
    const conditions: Condition[] =
      only === 'cooked' ? [{ type: 'cooked_at_least', level: onlyLevel }]
      : only === 'tasks' ? [{ type: 'open_tasks_at_least', count: onlyCount }] : [];
    const act: AutoAction =
      action === 'message' ? { type: 'message', text }
      : action === 'notify' ? { type: 'notify', title: text, body }
      : action === 'add_task' ? { type: 'add_task', title: text } : { type: 'summary' };
    void add({ name: name.trim() || 'My automation', trigger, conditions, actions: [act] });
  };

  const toggleDay = (day: number) => setDays((now) => (now.includes(day) ? now.filter((d) => d !== day) : [...now, day].sort()));
  const levels = [1, 2, 3, 4] as const;
  const needsText = action !== 'summary';

  return (
    <div className="auto-build">
      {!custom ? (
        <form className="space-create" onSubmit={fromTemplate}>
          <label className="small muted" htmlFor="auto-template">Ready-made</label>
          <select id="auto-template" className="field-input" value={template} onChange={(e) => setTemplate(e.target.value)}>
            <option value="">Pick one</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.blurb}</option>)}
          </select>
          <div className="pair">
            <button className="pill" disabled={!template}>Add it</button>
            <button type="button" className="pill" onClick={() => setCustom(true)}>Build my own</button>
          </div>
        </form>
      ) : (
        <form className="space-editor" onSubmit={build}>
          <label className="field">
            Name
            <input className="field-input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="My automation" />
          </label>
          <label className="field">
            When
            <select className="field-input" value={kind} onChange={(e) => setKind(e.target.value as TriggerKind)}>
              <option value="daily">At a time of day</option>
              <option value="task_overdue">A task goes overdue</option>
              <option value="cooked">The meter reaches a level</option>
            </select>
          </label>
          {kind === 'daily' && (
            <>
              <label className="field">
                Time
                <input className="field-input" type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
              </label>
              <div className="day-chips" role="group" aria-label="Days">
                {DAYS.map((label, day) => (
                  <button key={label} type="button" className="pill" aria-pressed={days.includes(day)} onClick={() => toggleDay(day)}>{label}</button>
                ))}
              </div>
            </>
          )}
          {kind === 'cooked' && (
            <label className="field">
              Level
              <select className="field-input" value={level} onChange={(e) => setLevel(Number(e.target.value) as 1 | 2 | 3 | 4)}>
                {levels.map((l) => <option key={l} value={l}>{LEVEL_NAMES[tone][l]} or more</option>)}
              </select>
            </label>
          )}
          <label className="field">
            Only if
            <select className="field-input" value={only} onChange={(e) => setOnly(e.target.value as typeof only)}>
              <option value="">Always</option>
              <option value="cooked">The meter is high enough</option>
              <option value="tasks">There are enough open tasks</option>
            </select>
          </label>
          {only === 'cooked' && (
            <select className="field-input" aria-label="Meter level needed" value={onlyLevel} onChange={(e) => setOnlyLevel(Number(e.target.value) as 1 | 2 | 3 | 4)}>
              {levels.map((l) => <option key={l} value={l}>{LEVEL_NAMES[tone][l]} or more</option>)}
            </select>
          )}
          {only === 'tasks' && (
            <input
              className="field-input" type="number" min={1} max={500} aria-label="Open tasks needed" value={onlyCount}
              onChange={(e) => setOnlyCount(Math.max(1, Number(e.target.value) || 1))}
            />
          )}
          <label className="field">
            Then
            <select className="field-input" value={action} onChange={(e) => setAction(e.target.value as ActionKind)}>
              <option value="summary">Text me what is due</option>
              <option value="message">Text me something</option>
              <option value="notify">Send a notification</option>
              <option value="add_task">Add a task</option>
            </select>
          </label>
          {needsText && (
            <input
              className="field-input" value={text} maxLength={action === 'notify' ? 80 : action === 'add_task' ? 200 : 500} required
              onChange={(e) => setText(e.target.value)} aria-label={action === 'notify' ? 'Notification title' : action === 'add_task' ? 'Task name' : 'Text to send'}
              placeholder={action === 'notify' ? 'Title' : action === 'add_task' ? 'Task name' : 'What should it say?'}
            />
          )}
          {action === 'notify' && (
            <input className="field-input" value={body} maxLength={200} required onChange={(e) => setBody(e.target.value)} aria-label="Notification text" placeholder="Text" />
          )}
          {kind === 'task_overdue' && needsText && <p className="small muted">Use {'{task}'} for the task's name.</p>}
          <div className="space-actions">
            <button className="pill" disabled={kind === 'daily' && days.length === 0}>Add it</button>
            <button type="button" className="pill quiet" onClick={() => setCustom(false)}>Back</button>
          </div>
        </form>
      )}
    </div>
  );
}

function QuietHours({ quiet }: { quiet: Quiet }) {
  const toast = useToast();
  const save = (next: Quiet) => void api('PUT', '/api/automations/quiet', next).catch((error) => toast(errorText(error)));
  return (
    <>
      <div className="row">
        <span className="grow">
          Quiet hours
          <span className="small muted block">Automations that text or notify wait until these end. The daily rundown skips the ring and goes to the chat.</span>
        </span>
        <Switch checked={quiet.on} aria-label="Quiet hours" onCheckedChange={(on) => save({ ...quiet, on })} />
      </div>
      {quiet.on && (
        <div className="row auto-quiet">
          <label className="small muted" htmlFor="quiet-from">From</label>
          <input id="quiet-from" className="field-input" type="time" value={quiet.from} onChange={(e) => e.target.value && save({ ...quiet, from: e.target.value })} />
          <label className="small muted" htmlFor="quiet-to">To</label>
          <input id="quiet-to" className="field-input" type="time" value={quiet.to} onChange={(e) => e.target.value && save({ ...quiet, to: e.target.value })} />
        </div>
      )}
    </>
  );
}

export function AutomationsManager({ revision, tone }: { revision: number; tone: MeterTone }) {
  const [state, setState] = useState<State | null>(null);
  const load = useCallback(() => {
    api<State>('GET', '/api/automations').then(setState).catch(() => {});
  }, []);
  useEffect(load, [load, revision]);

  if (!state) return <Pane><p className="row small muted">Loading…</p></Pane>;
  return (
    <>
      <Pane><ul>
        {state.automations.length === 0 && (
          <li className="row small muted">Nothing yet. Automations run on your server, cost nothing, and start switched off.</li>
        )}
        {state.automations.map((automation) => (
          <Item key={automation.id} automation={automation} runs={state.runs.filter((r) => r.automationId === automation.id)} tone={tone} />
        ))}
        <li className="row"><Builder templates={state.templates} tone={tone} /></li>
        <li className="auto-quiet-row"><QuietHours quiet={state.quiet} /></li>
      </ul></Pane>
      <p className="small muted note">They only act on things that happen after you turn them on. If the server was off, a missed one is skipped, not piled up.</p>
    </>
  );
}
