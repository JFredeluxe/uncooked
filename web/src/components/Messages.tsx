import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api, errorText } from '../api.ts';
import { clock, dayName, dueLabel, timeZone } from '../format.ts';
import { Icon, Ticks, type IconName } from '../icons.tsx';
import { splitTexts } from '../texts.ts';
import type { Action, Call, Memory, Message, Pending, Proposal, Routines, Task } from '../types.ts';
import { PlanCard } from './PlanCard.tsx';
import { useToast } from './ui.tsx';

const MARKDOWN: Components = {
  a: ({ href, children }) => (
    <a href={href} title={href} target="_blank" rel="noopener noreferrer">{children}</a>
  ),
  // Replies never load remote images.
  img: ({ alt }) => <span>{alt}</span>,
  table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
};

function Photos({ urls, onOpen }: { urls: string[]; onOpen: (url: string) => void }) {
  if (urls.length === 0) return null;
  return (
    <div className={urls.length === 1 ? 'photos single' : 'photos'}>
      {urls.map((url, index) => (
        <button type="button" key={url} onClick={() => onOpen(url)} aria-label={`Open photo ${index + 1}`}>
          <img src={url} alt="" />
        </button>
      ))}
    </div>
  );
}

const ACTION_TITLES: Record<Action['type'], string> = {
  task_added: 'Added',
  task_updated: 'Updated',
  task_done: 'Marked done',
  call_scheduled: 'Call set',
  focus_started: 'Locked in',
  daily_set: 'Daily rundown',
  remembered: 'Remembered',
  memory_pending: 'Wants to remember',
  forgot: 'Forgotten',
  plan: 'Plan',
};

/** One thing Lyra did, with a way to take it back. */
function Card({ icon, title, detail, faded, button }: {
  icon: IconName; title: string; detail: string; faded?: boolean; button?: { label: string; run: () => Promise<unknown> };
}) {
  const toast = useToast();
  return (
    <div className={faded ? 'card undone' : 'card'}>
      <span className="card-icon"><Icon name={icon} size={20} /></span>
      <span className="card-text">
        <strong>{title}</strong>
        <span className="muted small">{detail}</span>
      </span>
      {button && (
        <button type="button" className="mini-button" onClick={() => void button.run().catch((e) => toast(errorText(e)))}>
          {button.label}
        </button>
      )}
    </div>
  );
}

interface Known {
  tasks: Task[];
  calls: Call[];
  memories: Memory[];
  pendingMemories: Memory[];
  proposals: Proposal[];
  routines: Routines;
}

function ActionCard({ action, known }: { action: Action; known: Known }) {
  const { type, taskId } = action;

  if (type === 'call_scheduled') {
    const waiting = known.calls.some((c) => c.id === taskId);
    return (
      <Card
        icon="phone" title={action.title} faded={!waiting}
        detail={waiting && action.due ? `Call set, ${dueLabel(action.due)}` : 'No longer waiting to ring'}
        button={waiting ? { label: 'Cancel', run: () => api('DELETE', `/api/calls/${taskId}`) } : undefined}
      />
    );
  }
  if (type === 'focus_started') {
    const running = known.calls.some((c) => c.id === taskId);
    return (
      <Card
        icon="timer" title={action.title} faded={!running}
        detail={running && action.due ? `Locked in until ${clock(new Date(action.due))}` : 'Lock-in over'}
        button={running ? { label: 'End', run: () => api('DELETE', '/api/focus') } : undefined}
      />
    );
  }
  if (type === 'daily_set') {
    const { on, time } = known.routines.dailyCall;
    const [hours = 0, minutes = 0] = time.split(':').map(Number);
    return (
      <Card
        icon="sun" title="Daily rundown call" faded={!on}
        detail={on ? `On, every day at ${clock(new Date(2000, 0, 1, hours, minutes))}` : 'Off'}
        button={on ? {
          label: 'Turn off',
          run: () => api('PUT', '/api/routines', { dailyCall: { on: false, time }, timeZone: timeZone() }),
        } : undefined}
      />
    );
  }
  if (type === 'plan') {
    return <PlanCard proposal={known.proposals.find((p) => p.id === taskId)} fallbackTitle={action.title} />;
  }
  if (type === 'memory_pending') {
    const waiting = known.pendingMemories.some((n) => n.id === taskId);
    const kept = known.memories.some((n) => n.id === taskId);
    return (
      <Card
        icon="bookmark" title={action.title} faded={!waiting && !kept}
        detail={waiting ? 'Lyra would like to remember this' : kept ? 'Lyra will remember this' : 'Not kept'}
        button={waiting ? { label: 'Keep', run: () => api('POST', `/api/memories/${taskId}/approve`) } : undefined}
      />
    );
  }
  if (type === 'remembered' || type === 'forgot') {
    const kept = known.memories.some((m) => m.id === taskId);
    const forgot = type === 'forgot';
    return (
      <Card
        icon="bookmark" title={action.title} faded={!kept}
        detail={forgot ? (kept ? 'Back in memory' : 'Forgotten') : kept ? 'Lyra will remember this' : 'Removed from memory'}
        button={forgot
          ? kept ? undefined : { label: 'Keep it', run: () => api('POST', `/api/memories/${taskId}/restore`) }
          : kept ? { label: 'Forget', run: () => api('DELETE', `/api/memories/${taskId}`) } : undefined}
      />
    );
  }

  const task = known.tasks.find((t) => t.id === taskId);
  const undone = !task || (type === 'task_done' && !task.done);
  const due = task ? task.due : action.due;
  return (
    <Card
      icon={type === 'task_done' ? 'check' : 'calendar'} title={task?.title ?? action.title} faded={undone}
      detail={undone
        ? task ? 'Back on your list' : 'Removed from your list'
        : `${ACTION_TITLES[type]}${due ? `, ${dueLabel(due)}` : ' on your list'}${task.repeat && type !== 'task_done' ? ', repeats' : ''}`}
      button={undone || type === 'task_updated' ? undefined : {
        label: 'Undo',
        run: () => type === 'task_added'
          ? api('DELETE', `/api/tasks/${taskId}`)
          : api('PATCH', `/api/tasks/${taskId}`, { done: false, timeZone: timeZone() }),
      }}
    />
  );
}

const Reply = memo(function Reply({ message, known, latest, fresh, onRetry }: {
  message: Message; known: Known; latest: boolean; fresh: boolean; onRetry: (id: string) => void;
}) {
  const { text, status, actions } = message;
  const typing = status === 'streaming' && !text;
  // A reply reads as a few texts in a row, like a person sends them.
  const texts = splitTexts(text);
  return (
    <div className={fresh ? 'turn lyra fresh' : 'turn lyra'}>
      {actions.map((action, index) => <ActionCard key={index} action={action} known={known} />)}
      {typing && (
        <div className="bubble in typing" role="status" aria-label="Lyra is typing"><i /><i /><i /></div>
      )}
      {texts.map((part, index) => (
        <div key={index} className="bubble in" title={message.model ? `Written by ${message.model}` : undefined}>
          <div className="markdown">
            <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN}>{part}</Markdown>
          </div>
        </div>
      ))}
      {text && status !== 'streaming' && (
        <span className="meta">
          {status === 'stopped' ? 'Stopped, ' : ''}{clock(message.createdAt)}
          {message.routeNote ? `, ${message.routeNote}` : ''}
        </span>
      )}
      {status === 'error' && (
        <div className="notice" role="alert">
          <Icon name="alert" size={18} />
          <span>{message.error}</span>
        </div>
      )}
      {latest && (status === 'error' || status === 'stopped') && (
        <button type="button" className="mini-button retry" onClick={() => onRetry(message.id)}>
          <Icon name="retry" size={14} /> Retry
        </button>
      )}
    </div>
  );
});

interface Props {
  messages: Message[];
  pending: Pending[];
  tasks: Task[];
  calls: Call[];
  memories: Memory[];
  pendingMemories: Memory[];
  proposals: Proposal[];
  routines: Routines;
  empty: ReactNode;
  onOpenPhoto: (url: string) => void;
  onResend: (item: Pending) => void;
  onDiscard: (clientId: string) => void;
}

export function Messages({ messages, pending, tasks, calls, memories, pendingMemories, proposals, routines, empty, onOpenPhoto, onResend, onDiscard }: Props) {
  const toast = useToast();
  const known = useMemo(
    () => ({ tasks, calls, memories, pendingMemories, proposals, routines }),
    [tasks, calls, memories, pendingMemories, proposals, routines],
  );
  // Only messages that arrive while you watch settle into place.
  const openedAt = useRef(Date.now());
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const lastTop = useRef(0);
  const [away, setAway] = useState(false);

  const toBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  // Sending something always brings you back to the newest message.
  const waiting = useRef(-1);
  useLayoutEffect(() => {
    if (pending.length > waiting.current) {
      pinned.current = true;
      toBottom();
    }
    waiting.current = pending.length;
  }, [pending.length]);

  // Follow new text, loading photos and a growing message box, unless the reader scrolled up.
  useEffect(() => {
    const watcher = new ResizeObserver(() => pinned.current && toBottom());
    if (content.current) watcher.observe(content.current, { box: 'border-box' });
    if (scroller.current) watcher.observe(scroller.current);
    return () => watcher.disconnect();
  }, []);

  // Only scrolling up lets go of the newest message. A photo that loads can leave
  // you far from the bottom too, and then the list should still follow it down.
  const onScroll = () => {
    const el = scroller.current!;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (near) pinned.current = true;
    else if (el.scrollTop < lastTop.current) pinned.current = false;
    lastTop.current = el.scrollTop;
    setAway(!near && !pinned.current);
  };

  const retry = useCallback(async (id: string) => {
    try {
      await api('POST', `/api/messages/${id}/retry`);
    } catch (error) {
      toast(errorText(error));
    }
  }, [toast]);

  // "Read" means a reply actually got going after that text.
  const lastReplySeq = messages.findLast((m) => m.role === 'assistant' && m.status !== 'error')?.seq ?? 0;
  const lastReplyId = messages.findLast((m) => m.role === 'assistant')?.id;
  let day = '';

  return (
    <div className="feed">
      <div className="feed-scroll" ref={scroller} onScroll={onScroll}>
        <div className="feed-content" ref={content} role="log" aria-label="Chat with Lyra" aria-live="off">
          {messages.length === 0 && pending.length === 0 && empty}
          {messages.map((message) => {
            const label = dayName(new Date(message.createdAt));
            const divider = label !== day ? <div className="day"><span>{label}</span></div> : null;
            day = label;
            return (
              <Fragment key={message.id}>
                {divider}
                {message.role === 'assistant' ? (
                  <Reply
                    message={message} known={known} latest={message.id === lastReplyId} onRetry={retry}
                    fresh={message.createdAt > openedAt.current}
                  />
                ) : (
                  <div className="turn you">
                    <Photos urls={message.images.map((id) => `/api/images/${id}`)} onOpen={onOpenPhoto} />
                    {message.text && <div className="bubble out"><span className="plain">{message.text}</span></div>}
                    <span className="meta">{clock(message.createdAt)}<Ticks read={message.seq < lastReplySeq} /></span>
                  </div>
                )}
              </Fragment>
            );
          })}
          {pending.map((item) => (
            <div className="turn you" key={item.clientId}>
              <Photos urls={item.photos.map((p) => p.preview)} onOpen={onOpenPhoto} />
              {item.text && <div className="bubble out sending"><span className="plain">{item.text}</span></div>}
              <span className="meta">
                {item.failed ? 'Not sent' : 'Sending'}
                <Icon name={item.failed ? 'alert' : 'clock'} size={11} />
              </span>
              {item.failed && (
                <div className="failed" role="alert">
                  <span>{item.failed}</span>
                  <button type="button" className="mini-button" onClick={() => onResend(item)}>Retry</button>
                  <button type="button" className="mini-button" onClick={() => onDiscard(item.clientId)}>Delete</button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      {away && (
        <button type="button" className="jump" aria-label="Jump to latest message" onClick={toBottom}>
          <Icon name="down" />
        </button>
      )}
    </div>
  );
}
