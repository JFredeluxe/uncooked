import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { api, errorText } from '../api.ts';
import { clock, dayName, dueLabel } from '../format.ts';
import { Icon, Ticks } from '../icons.tsx';
import type { Action, Call, Message, Pending, Task } from '../types.ts';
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
};

function CallCard({ action, waiting }: { action: Action; waiting: boolean }) {
  const toast = useToast();
  return (
    <div className={waiting ? 'card' : 'card undone'}>
      <span className="card-icon"><Icon name="phone" size={22} /></span>
      <span className="card-text">
        <strong>{action.title}</strong>
        <span className="muted small">
          {waiting && action.due ? `${ACTION_TITLES.call_scheduled}, ${dueLabel(action.due)}` : 'No longer waiting to ring'}
        </span>
      </span>
      {waiting && (
        <button type="button" className="pill" onClick={() => api('DELETE', `/api/calls/${action.taskId}`).catch((e) => toast(errorText(e)))}>
          Cancel
        </button>
      )}
    </div>
  );
}

function ActionCard({ action, task }: { action: Action; task: Task | undefined }) {
  const toast = useToast();
  const undone = !task || (action.type === 'task_done' && !task.done);
  const undo = async () => {
    try {
      if (action.type === 'task_added') await api('DELETE', `/api/tasks/${action.taskId}`);
      else await api('PATCH', `/api/tasks/${action.taskId}`, { done: false });
    } catch (error) {
      toast(errorText(error));
    }
  };
  const due = task ? task.due : action.due;
  return (
    <div className={undone ? 'card undone' : 'card'}>
      <span className="card-icon"><Icon name={action.type === 'task_done' ? 'check' : 'calendar'} size={22} /></span>
      <span className="card-text">
        <strong>{task?.title ?? action.title}</strong>
        <span className="muted small">
          {undone
            ? task ? 'Back on your list' : 'Removed from your list'
            : `${ACTION_TITLES[action.type]}${due ? `, ${dueLabel(due)}` : ' on your list'}`}
        </span>
      </span>
      {!undone && action.type !== 'task_updated' && (
        <button type="button" className="pill" onClick={undo}>Undo</button>
      )}
    </div>
  );
}

const Reply = memo(function Reply({ message, tasks, calls, latest, onRetry }: {
  message: Message; tasks: Task[]; calls: Call[]; latest: boolean; onRetry: (id: string) => void;
}) {
  const { text, status, actions } = message;
  const typing = status === 'streaming' && !text;
  return (
    <div className="turn lyra">
      {actions.map((action, index) =>
        action.type === 'call_scheduled' ? (
          <CallCard key={index} action={action} waiting={calls.some((c) => c.id === action.taskId)} />
        ) : (
          <ActionCard key={index} action={action} task={tasks.find((t) => t.id === action.taskId)} />
        ),
      )}
      {typing && (
        <div className="bubble in typing" role="status" aria-label="Lyra is typing"><i /><i /><i /></div>
      )}
      {text && (
        <div className="bubble in" title={message.model ? `Written by ${message.model}` : undefined}>
          <div className="markdown">
            <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN}>{text}</Markdown>
          </div>
          {status !== 'streaming' && (
            <span className="meta">{status === 'stopped' ? 'Stopped, ' : ''}{clock(message.createdAt)}</span>
          )}
        </div>
      )}
      {status === 'error' && (
        <div className="notice" role="alert">
          <Icon name="alert" size={18} />
          <span>{message.error}</span>
        </div>
      )}
      {latest && (status === 'error' || status === 'stopped') && (
        <button type="button" className="pill retry" onClick={() => onRetry(message.id)}>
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
  empty: ReactNode;
  onOpenPhoto: (url: string) => void;
  onResend: (item: Pending) => void;
  onDiscard: (clientId: string) => void;
}

export function Messages({ messages, pending, tasks, calls, empty, onOpenPhoto, onResend, onDiscard }: Props) {
  const toast = useToast();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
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

  // Follow new text and loading photos, unless the reader scrolled up.
  useEffect(() => {
    const watcher = new ResizeObserver(() => pinned.current && toBottom());
    if (content.current) watcher.observe(content.current);
    if (scroller.current) watcher.observe(scroller.current);
    return () => watcher.disconnect();
  }, []);

  const onScroll = () => {
    const el = scroller.current!;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    pinned.current = near;
    setAway(!near);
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
                  <Reply message={message} tasks={tasks} calls={calls} latest={message.id === lastReplyId} onRetry={retry} />
                ) : (
                  <div className="turn you">
                    <Photos urls={message.images.map((id) => `/api/images/${id}`)} onOpen={onOpenPhoto} />
                    <div className={message.text ? 'bubble out' : 'bubble out bare'}>
                      {message.text && <span className="plain">{message.text}</span>}
                      <span className="meta">{clock(message.createdAt)}<Ticks read={message.seq < lastReplySeq} /></span>
                    </div>
                  </div>
                )}
              </Fragment>
            );
          })}
          {pending.map((item) => (
            <div className="turn you" key={item.clientId}>
              <Photos urls={item.photos.map((p) => p.preview)} onOpen={onOpenPhoto} />
              <div className={item.text ? 'bubble out sending' : 'bubble out bare sending'}>
                {item.text && <span className="plain">{item.text}</span>}
                <span className="meta">
                  {item.failed ? 'Not sent' : 'Sending'}
                  <Icon name={item.failed ? 'alert' : 'clock'} size={11} />
                </span>
              </div>
              {item.failed && (
                <div className="failed" role="alert">
                  <span>{item.failed}</span>
                  <button type="button" className="pill" onClick={() => onResend(item)}>Retry</button>
                  <button type="button" className="pill" onClick={() => onDiscard(item.clientId)}>Delete</button>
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
