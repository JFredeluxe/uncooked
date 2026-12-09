// How cooked you are, and the lock-in timer that helps with it.
import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { api, errorText } from '../api.ts';
import { unlockAudio } from '../call/audio.ts';
import { countdown, heat, timeZone } from '../format.ts';
import { Icon } from '../icons.tsx';
import type { Call, Task } from '../types.ts';
import { ConfirmButton, Modal, useToast } from './ui.tsx';

/** The current time, refreshed every `every` milliseconds. */
export function useNow(every: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), every);
    return () => window.clearInterval(timer);
  }, [every]);
  return now;
}

export const focusLabel = (call: Call): string => call.reason.replace(/^your lock-in(?: on )?/, '');

const progress = (call: Call, now: number) => Math.min(1, Math.max(0, (now - call.createdAt) / Math.max(1, call.at - call.createdAt)));

function FocusStrip({ call, onOpen }: { call: Call; onOpen: () => void }) {
  const now = useNow(1000);
  const label = focusLabel(call);
  return (
    <button type="button" className="heat focusing" onClick={onOpen} aria-label="Locked in. Show the timer">
      <span className="heat-main">
        <strong>Locked in</strong>
        <span>{label || 'Stay on it'}</span>
      </span>
      <span className="heat-time">{countdown(call.at - now)}</span>
      <span className="heat-track" aria-hidden="true"><i style={{ width: `${progress(call, now) * 100}%` }} /></span>
    </button>
  );
}

interface StripProps {
  tasks: Task[];
  focus: Call | undefined;
  onList: () => void;
  onLockIn: () => void;
  onShowFocus: () => void;
}

export function HeatStrip({ tasks, focus, onList, onLockIn, onShowFocus }: StripProps) {
  useNow(60_000); // things become overdue while the app sits open
  if (focus) return <FocusStrip call={focus} onOpen={onShowFocus} />;
  const { level, name, detail } = heat(tasks);
  return (
    <div className="heat" data-heat={level}>
      <button type="button" className="heat-main" onClick={onList} aria-label={`${name}. ${detail}. Open your list`}>
        <strong>{name}</strong>
        <span>{detail}</span>
      </button>
      <button type="button" className="pill" onClick={onLockIn}>
        <Icon name="timer" size={14} /> Lock in
      </button>
      <span className="heat-bar" aria-hidden="true">
        {[1, 2, 3, 4].map((step) => <i key={step} className={step <= level ? 'on' : undefined} />)}
      </span>
    </div>
  );
}

const LENGTHS = [15, 25, 45, 60];

export function LockInSheet({ open, onClose, onStarted }: { open: boolean; onClose: () => void; onStarted: () => void }) {
  const toast = useToast();
  const [minutes, setMinutes] = useState(25);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);

  const start = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    // So the ring at the end is allowed to make noise.
    void unlockAudio();
    try {
      await api('POST', '/api/focus', { minutes, label: label.trim(), timeZone: timeZone() });
      setLabel('');
      onStarted();
    } catch (error) {
      toast(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} label="Lock in" className="popup">
      <form className="lock-form" onSubmit={start}>
        <h2>Lock in</h2>
        <p className="muted">Pick how long. I'll ring you when it's up.</p>
        <div className="segments" role="radiogroup" aria-label="Minutes">
          {LENGTHS.map((length) => (
            <button
              type="button" key={length} role="radio" aria-checked={minutes === length} onClick={() => setMinutes(length)}
            >
              {length} min
            </button>
          ))}
        </div>
        <input
          value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80}
          placeholder="What are you working on?" aria-label="What are you working on?"
        />
        <button className="primary" disabled={busy}>Start {minutes} minutes</button>
        <button type="button" className="pill quiet" onClick={onClose}>Not now</button>
      </form>
    </Modal>
  );
}

const RADIUS = 104;
const AROUND = 2 * Math.PI * RADIUS;

export function FocusScreen({ call, onHide }: { call: Call; onHide: () => void }) {
  const toast = useToast();
  const now = useNow(250);
  const label = focusLabel(call);
  const end = () => api('DELETE', '/api/focus').then(onHide, (error) => toast(errorText(error)));
  return (
    <div className="call-screen">
      <header>
        <h2>Locked in</h2>
        <span className="muted">{label || 'One thing at a time'}</span>
      </header>
      <div className="focus-ring" style={{ '--done': progress(call, now) } as CSSProperties}>
        <svg viewBox="0 0 220 220" aria-hidden="true">
          <circle cx="110" cy="110" r={RADIUS} />
          <circle cx="110" cy="110" r={RADIUS} strokeDasharray={AROUND} strokeDashoffset={AROUND * progress(call, now)} />
        </svg>
        <strong role="timer">{countdown(call.at - now)}</strong>
      </div>
      <p className="call-phase">I'll ring you when time's up.</p>
      <div className="captions" />
      <div className="focus-buttons">
        <button type="button" className="soft" onClick={onHide}>Back to chat</button>
        <ConfirmButton className="soft" confirm="Tap again to end" onConfirm={end}>End early</ConfirmButton>
      </div>
    </div>
  );
}
