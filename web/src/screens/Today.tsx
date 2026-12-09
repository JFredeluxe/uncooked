// The home screen: how cooked you are, and the quickest ways to deal with it.
import { Button } from '@onlymoein/liquidglass';
import { api, errorText } from '../api.ts';
import { useState } from 'react';
import { countdown, dayName, dueLabel, sortTasks, timeZone, clock } from '../format.ts';
import { useNow } from '../hooks.ts';
import { Icon, type IconName } from '../icons.tsx';
import { focusLabel, focusProgress } from '../components/Focus.tsx';
import { SpaceBar } from '../components/SpaceBar.tsx';
import { LyraMark, Pane, useToast } from '../components/ui.tsx';
import { splitTexts } from '../texts.ts';
import type { Call, Meter, Message, Space, Task } from '../types.ts';

export interface Ask {
  icon: IconName;
  label: string;
  run: () => void;
}

function Running({ call, onOpen }: { call: Call; onOpen: () => void }) {
  const now = useNow(1000);
  return (
    <Pane className="running">
      <button type="button" className="row-button" onClick={onOpen} aria-label="Locked in. Show the timer">
        <Icon name="timer" size={22} />
        <span className="grow">
          <strong>Locked in</strong>
          <span className="small muted">{focusLabel(call) || 'Stay on it'}</span>
        </span>
        <span className="running-time">{countdown(call.at - now)}</span>
      </button>
      <span className="track" aria-hidden="true"><i style={{ width: `${focusProgress(call, now) * 100}%` }} /></span>
    </Pane>
  );
}

/** The newest thing Lyra said, one line of it, or null before she has said anything. */
function lastText(messages: Message[]): { text: string; at: number } | null {
  const message = messages.findLast((m) => m.role === 'assistant' && m.text.trim());
  if (!message) return null;
  const last = splitTexts(message.text).at(-1) ?? '';
  return { text: last.replace(/[*_`#>]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'), at: message.createdAt };
}

function Due({ task, late }: { task: Task; late: boolean }) {
  const toast = useToast();
  return (
    <li className="task">
      <button
        type="button" className="tick" role="checkbox" aria-checked={false} aria-label={task.title}
        onClick={() => api('PATCH', `/api/tasks/${task.id}`, { done: true, timeZone: timeZone() }).catch((e) => toast(errorText(e)))}
      />
      <span className="task-text">
        <span className="task-title">{task.title}</span>
        {task.due && <span className={late ? 'small late' : 'small muted'}>{dueLabel(task.due)}</span>}
      </span>
    </li>
  );
}

/** What adds up to the level, and the shortest way to bring it down. Works offline, costs nothing. */
function Uncook({ meter, onLockIn, hasFocus }: { meter: Meter; onLockIn: () => void; hasFocus: boolean }) {
  const [open, setOpen] = useState(false);
  if (meter.level === 0) return null;
  const first = meter.plan[0];
  return (
    <Pane className="uncook">
      <button
        type="button" className="row-button" aria-expanded={open} onClick={() => setOpen(!open)}
      >
        <Icon name="check" size={22} />
        <span className="grow">
          <strong>Uncook me</strong>
          <span className="small muted">
            {first ? `${meter.plan.length === 1 ? 'One thing' : `${meter.plan.length} things`} would bring it down` : 'See what adds up'}
          </span>
        </span>
      </button>
      {open && (
        <div className="uncook-body">
          {meter.plan.length > 0 && (
            <ol className="uncook-steps">
              {meter.plan.map((step) => (
                <li key={step.taskId}>
                  <strong>{step.title}</strong>
                  <span className="small muted block">{step.why}</span>
                  <span className="small block">Then you're {step.nameAfter.toLowerCase()}.</span>
                </li>
              ))}
            </ol>
          )}
          <p className="small muted">
            Adds up from: {meter.factors.map((f) => `${f.count} ${f.label}`).join(', ')}.
          </p>
          {!hasFocus && first && (
            <Button variant="filled" onClick={onLockIn}>Lock in on {first.title.length > 28 ? 'the first one' : first.title}</Button>
          )}
        </div>
      )}
    </Pane>
  );
}

interface Props {
  tasks: Task[];
  meter: Meter;
  messages: Message[];
  focus: Call | undefined;
  hasKey: boolean;
  typing: boolean;
  asks: Ask[];
  onLockIn: () => void;
  onShowFocus: () => void;
  onCall: () => void;
  onChat: () => void;
  onList: () => void;
  onKeys: () => void;
  /** How many plans from Lyra are waiting for a yes. */
  waiting?: number;
  spaces: Space[];
  activeSpace: string | null;
}

export function Today({
  tasks, meter, messages, focus, hasKey, typing, asks, onLockIn, onShowFocus, onCall, onChat, onList, onKeys, waiting = 0, spaces, activeSpace,
}: Props) {
  const now = useNow(60_000); // things become overdue while the app sits open
  const groups = sortTasks(tasks);
  const { level } = meter;
  // With the meter off the header is plain: today's date and what's due, with no score or colour.
  const name = meter.enabled ? meter.name : 'Today';
  const counts = [groups.overdue.length && `${groups.overdue.length} overdue`, groups.today.length && `${groups.today.length} due today`].filter(Boolean).join(', ');
  const next = meter.next;
  const detail = meter.enabled
    ? meter.detail || (next ? `Next: ${next.title}, ${dayName(new Date(next.at))}` : 'Nothing due')
    : counts || 'Nothing due';
  const upNext = [...groups.overdue, ...groups.today, ...groups.later, ...groups.someday].slice(0, 3);
  const said = lastText(messages);

  return (
    <div className="screen today">
      <header className="today-head" data-heat={level}>
        <p className="muted">{new Date(now).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</p>
        <h1>{name}.</h1>
        <p className="heat-detail">{detail}</p>
        {meter.enabled && <p className="heat-quip muted">{meter.quip}</p>}
        {meter.enabled && (
          <span className="heat-meter" role="img" aria-label={`Heat ${level} out of 4`}>
            {[1, 2, 3, 4].map((step) => <i key={step} className={step <= level ? 'on' : undefined} />)}
          </span>
        )}
      </header>

      <SpaceBar spaces={spaces} active={activeSpace} />

      {meter.enabled && <Uncook meter={meter} onLockIn={onLockIn} hasFocus={Boolean(focus)} />}

      {focus && <Running call={focus} onOpen={onShowFocus} />}

      {waiting > 0 && (
        <Pane>
          <button type="button" className="row-button" onClick={onChat}>
            <Icon name="check" size={22} />
            <span className="grow">
              <strong>{waiting === 1 ? 'Lyra needs your OK' : `Lyra needs your OK on ${waiting} things`}</strong>
              <span className="small muted">Nothing changes until you say yes</span>
            </span>
          </button>
        </Pane>
      )}

      <div className="today-actions">
        {!focus && (
          <Button variant="filled" size="large" icon={<Icon name="timer" />} onClick={onLockIn}>Lock in</Button>
        )}
        <Button size="large" icon={<Icon name="phone" />} onClick={onCall}>Call Lyra</Button>
      </div>

      {hasKey ? (
        <Pane>
          <button type="button" className="row-button from-lyra" onClick={onChat} aria-label="Open chat with Lyra">
            <LyraMark size={44} heat={level} />
            <span className="grow">
              <strong>Lyra</strong>
              <span className="preview">{typing ? 'typing…' : said?.text ?? 'say hi, she texts back'}</span>
            </span>
            {said && !typing && <span className="small muted">{clock(said.at)}</span>}
          </button>
        </Pane>
      ) : (
        <Pane className="wake">
          <h2>Wake Lyra up</h2>
          <p className="muted">Add your Mistral or OpenRouter key and she can start texting.</p>
          <Button variant="filled" onClick={onKeys}>Add a key</Button>
        </Pane>
      )}

      <section>
        <div className="section-head">
          <h2>Up next</h2>
          <button type="button" className="text-button" onClick={onList}>See all</button>
        </div>
        <Pane>
          {upNext.length ? (
            <ul>{upNext.map((task) => <Due key={task.id} task={task} late={groups.overdue.includes(task)} />)}</ul>
          ) : (
            <p className="empty muted">Nothing on your list. Text Lyra a deadline and it lands here.</p>
          )}
        </Pane>
      </section>

      {hasKey && (
        <section>
          <div className="section-head"><h2>Ask her to</h2></div>
          <Pane className="asks">
            {asks.map((ask) => (
              <button type="button" key={ask.label} onClick={ask.run}>
                <Icon name={ask.icon} size={22} />
                <span>{ask.label}</span>
              </button>
            ))}
          </Pane>
        </section>
      )}
    </div>
  );
}
