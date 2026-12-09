// The lock-in timer: picking how long, and the full-screen countdown.
import { Button, SegmentedControl } from '@onlymoein/liquidglass';
import { useState, type FormEvent } from 'react';
import { api, errorText } from '../api.ts';
import { unlockAudio } from '../call/audio.ts';
import { countdown, timeZone } from '../format.ts';
import { useNow } from '../hooks.ts';
import type { Call } from '../types.ts';
import { BottomSheet, ConfirmButton, Sky, useToast } from './ui.tsx';

export const focusLabel = (call: Call): string => call.reason.replace(/^your lock-in(?: on )?/, '');

export const focusProgress = (call: Call, now: number): number =>
  Math.min(1, Math.max(0, (now - call.createdAt) / Math.max(1, call.at - call.createdAt)));

const LENGTHS = ['15', '25', '45', '60'];

function LockInForm({ onClose, onStarted }: { onClose: () => void; onStarted: () => void }) {
  const toast = useToast();
  const [minutes, setMinutes] = useState('25');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);

  const start = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    // So the ring at the end is allowed to make noise.
    void unlockAudio();
    try {
      await api('POST', '/api/focus', { minutes: Number(minutes), label: label.trim(), timeZone: timeZone() });
      onStarted();
    } catch (error) {
      toast(errorText(error));
      setBusy(false);
    }
  };

  return (
    <form className="stack" onSubmit={start}>
      <h2>Lock in</h2>
      <p className="muted">Pick how long. Lyra rings you when it's up.</p>
      <SegmentedControl
        aria-label="Minutes" value={minutes} onValueChange={setMinutes}
        items={LENGTHS.map((length) => ({ value: length, label: `${length} min` }))}
      />
      <input
        className="field-input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80}
        placeholder="What are you working on?" aria-label="What are you working on?"
      />
      <Button type="submit" variant="filled" size="large" disabled={busy}>Start {minutes} minutes</Button>
      <button type="button" className="text-button" onClick={onClose}>Not now</button>
    </form>
  );
}

export function LockInSheet({ open, onClose, onStarted }: { open: boolean; onClose: () => void; onStarted: () => void }) {
  return (
    <BottomSheet open={open} onClose={onClose} label="Lock in">
      <LockInForm onClose={onClose} onStarted={onStarted} />
    </BottomSheet>
  );
}

const RADIUS = 104;
const AROUND = 2 * Math.PI * RADIUS;

export function FocusScreen({ call, heat, onHide }: { call: Call; heat: number; onHide: () => void }) {
  const toast = useToast();
  const now = useNow(250);
  const label = focusLabel(call);
  const end = () => api('DELETE', '/api/focus').then(onHide, (error) => toast(errorText(error)));
  return (
    <>
      <Sky heat={heat} />
      <div className="full-screen">
        <header>
          <h2>Locked in</h2>
          <span className="muted">{label || 'One thing at a time'}</span>
        </header>
        <div className="focus-ring">
          <svg viewBox="0 0 220 220" aria-hidden="true">
            <circle cx="110" cy="110" r={RADIUS} />
            <circle cx="110" cy="110" r={RADIUS} strokeDasharray={AROUND} strokeDashoffset={AROUND * focusProgress(call, now)} />
          </svg>
          <strong role="timer">{countdown(call.at - now)}</strong>
        </div>
        <p className="muted">Lyra rings you when time's up.</p>
        <div className="full-buttons">
          <Button size="large" onClick={onHide}>Hide timer</Button>
          <ConfirmButton className="text-button" confirm="Tap again to end" onConfirm={end}>End early</ConfirmButton>
        </div>
      </div>
    </>
  );
}
